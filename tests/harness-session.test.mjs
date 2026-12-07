import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createToolHost } from '../server/tools/host.mjs';
import { toolWorkspace } from './helpers/tool-workspace.mjs';

const sdk = await import('../server/harness/deepseek.mjs').catch(() => null);
async function setup(t, config = {}, observeProcess = () => {}, prepareRoot) {
  assert.ok(sdk, 'persistent adapter must exist');
  const parent = resolve('data/qa/session-tests');
  await mkdir(parent, { recursive: true });
  const dataRoot = await mkdtemp(join(parent, 'case-'));
  await prepareRoot?.(dataRoot);
  const adapter = sdk.createDeepSeekAdapter({ config, dataRoot, toolHost: { invoke() { throw Error('not used by wire fixture'); }, pending() { return []; } } }, {
    spawnProcess(_file, _args, options) { const child = spawn(process.execPath, [resolve('tests/fixtures/session-transport.mjs'), ...(config.fixtureArgs ?? [])], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); observeProcess(child, options); return child; },
  });
  t.after(async () => { await adapter.close(); await rm(dataRoot, { recursive: true, force: true }); });
  return adapter;
}
const collect = async (iterable) => { const out = []; for await (const item of iterable) out.push(item); return out; };

test('two_inputs_reuse_native_session', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  const first = await collect(adapter.sendInput({ session, requestId: 'r1', input: 'first' }));
  const second = await collect(adapter.sendInput({ session, requestId: 'r2', input: 'second' }));
  assert.equal(first.at(-1).data.text, session.nativeSessionId + ':1');
  assert.equal(second.at(-1).data.text, session.nativeSessionId + ':2');
  assert.equal(first.at(-1).sessionId, second.at(-1).sessionId);
  assert.deepEqual(await adapter.checkpoint(session), session);
});

test('cancel_is_read_while_run_is_blocked', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  const input = collect(adapter.sendInput({ session, requestId: 'blocked', input: 'block' })).then(() => null, (error) => error.code);
  // next() starts the generator; allow the scheduled admission to run.
  await new Promise((done) => setImmediate(done));
  const stopped = await adapter.cancel({ session, requestId: 'blocked' });
  assert.equal(stopped.state, 'interrupted');
  assert.equal(await input, 'INTERRUPTED');
});

test('resume_missing_session_fails', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await adapter.closeSession(session);
  await assert.rejects(adapter.resume(session), { code: 'SESSION_MISSING' });
});

test('bridge_exit_settles_pending_once', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'exits', input: 'exit' })), { code: 'BRIDGE_CLOSED' });
  await adapter.closeSession(session);
});

test('activation_identity_cannot_be_reused_to_read_other_scope_history', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await assert.rejects(adapter.openSession({ agentId: 'worker-2', activationId: 'act-1', scopeId: 'scope-2' }), { code: 'SESSION_REFERENCE_MISMATCH' });
  await assert.rejects(collect(adapter.sendInput({ session: { ...session, scopeId: 'scope-2' }, requestId: 'wrong', input: 'read history' })), { code: 'SESSION_REFERENCE_MISMATCH' });
  await adapter.closeSession(session);
  await assert.rejects(adapter.resume({ ...session, scopeId: 'scope-2' }), { code: 'SESSION_REFERENCE_MISMATCH' });
});

test('abandoning_activity_iterator_interrupts_owned_work', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  for await (const activity of adapter.sendInput({ session, requestId: 'abandoned', input: 'block' })) {
    assert.equal(activity.kind, 'model.started');
    break;
  }
  assert.equal((await adapter.cancel({ session, requestId: 'abandoned' })).state, 'already_idle');
});

test('timed_out_input_quiesces_bridge_before_returning_to_scheduler', async (t) => {
  let child;
  const adapter = await setup(t, { turnTimeoutMs: 30 }, (value) => { child = value; });
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'times-out', input: 'block' })), { code: 'NATIVE_TIMEOUT' });
  assert.notEqual(child.exitCode, null, 'native bridge must not keep running after timeout is reported');
});

test('concurrent_cancellation_shares_one_terminal_receipt', async (t) => {
  const adapter = await setup(t);
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  const work = collect(adapter.sendInput({ session, requestId: 'twice', input: 'block' })).catch((error) => error.code);
  await new Promise((done) => setImmediate(done));
  const [first, duplicate] = await Promise.all([adapter.cancel({ session, requestId: 'twice' }), adapter.cancel({ session, requestId: 'twice' })]);
  assert.equal(first.state, 'interrupted');
  assert.deepEqual(first, duplicate);
  assert.equal(await work, 'INTERRUPTED');
});

test('concurrent_open_is_single_flight_and_waits_for_native_identity', async (t) => {
  let starts = 0;
  const adapter = await setup(t, { fixtureArgs: ['--slow-open'] }, () => { starts++; });
  const identity = { agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' };
  const [one, two, three] = await Promise.all([adapter.openSession(identity), adapter.openSession(identity), adapter.openSession(identity)]);
  assert.equal(starts, 1);
  assert.equal(one.sdkVersion, 'test-only');
  assert.deepEqual(one, two);
  assert.deepEqual(one, three);
});

test('caller_mutating_returned_reference_cannot_relabel_private_history', async (t) => {
  const adapter = await setup(t);
  const returned = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  const correct = structuredClone(returned);
  returned.scopeId = 'scope-other';
  await assert.rejects(collect(adapter.sendInput({ session: returned, requestId: 'bad-scope', input: 'read private history' })), { code: 'SESSION_REFERENCE_MISMATCH' });
  assert.equal((await collect(adapter.sendInput({ session: correct, requestId: 'right-scope', input: 'allowed' }))).at(-1).data.text, correct.nativeSessionId + ':1');
});

test('duplicate_input_ids_cannot_execute_again_even_after_reopen', async (t) => {
  const adapter = await setup(t, { fixtureArgs: ['--resume-ok'] });
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await collect(adapter.sendInput({ session, requestId: 'once', input: 'original' }));
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'once', input: 'original' })), { code: 'DUPLICATE_INPUT' });
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'once', input: 'changed' })), { code: 'INPUT_ID_CONFLICT' });
  await adapter.checkpoint(session);
  await adapter.resume(session);
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'once', input: 'original' })), { code: 'DUPLICATE_INPUT' });
});

test('native_handshake_must_match_identity_profile_and_saved_versions', async (t) => {
  const identity = { agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' };
  const wrongId = await setup(t, { fixtureArgs: ['--wrong-id'] });
  await assert.rejects(wrongId.openSession(identity), { code: 'SESSION_ID_MISMATCH' });
  const wrongProfile = await setup(t, { fixtureArgs: ['--wrong-profile'] });
  await assert.rejects(wrongProfile.openSession(identity), { code: 'SESSION_COMPATIBILITY_CHANGED' });
  const changedVersion = await setup(t, { fixtureArgs: ['--resume-ok', '--changed-resume-version'] });
  const session = await changedVersion.openSession(identity);
  await changedVersion.checkpoint(session);
  await assert.rejects(changedVersion.resume(session), { code: 'SESSION_COMPATIBILITY_CHANGED' });
});

test('closing_request_blocks_new_input_and_wrong_target_cancel', async (t) => {
  const adapter = await setup(t, { fixtureArgs: ['--slow-cancel'] });
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  const work = collect(adapter.sendInput({ session, requestId: 'old', input: 'block' })).catch((error) => error.code);
  await new Promise((done) => setImmediate(done));
  const stopping = adapter.cancel({ session, requestId: 'old' });
  await new Promise((done) => setTimeout(done, 20));
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'new', input: 'must wait' })), { code: 'SESSION_CLOSING' });
  await assert.rejects(adapter.cancel({ session, requestId: 'new' }), { code: 'INVALID_REQUEST' });
  assert.equal((await stopping).state, 'interrupted');
  assert.equal(await work, 'INTERRUPTED');
});

test('dead_bridge_resume_reconnects_instead_of_returning_stale_entry', async (t) => {
  let starts = 0;
  const adapter = await setup(t, { fixtureArgs: ['--resume-ok'] }, () => { starts++; });
  const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
  await assert.rejects(collect(adapter.sendInput({ session, requestId: 'crash', input: 'exit' })), { code: 'BRIDGE_CLOSED' });
  await adapter.resume(session);
  const events = await collect(adapter.sendInput({ session, requestId: 'after-crash', input: 'new work' }));
  assert.equal(starts, 2);
  assert.equal(events.at(-1).data.text, session.nativeSessionId + ':1');
});

test('bridge_crash_stops_inflight_mcp_tool_and_retains_unknown_effect', async (t) => {
  const { root, grant } = await toolWorkspace(t);
  grant.activationId = 'act-1';
  grant.verifiers.block = { executable: process.execPath, args: [resolve('tests/fixtures/tool-workspace/block.cjs')] };
  const receipts = new Map();
  const host = createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts, commands: {} });
  let child, folder;
  const adapter = sdk.createDeepSeekAdapter({ config: {}, dataRoot: join(root, 'sessions'), toolHost: host }, { spawnProcess(_file, _args, options) { folder = options.cwd; child = spawn(process.execPath, [resolve('tests/fixtures/session-transport.mjs'), '--resume-ok'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); return child; } });
  try {
    const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
    let inputReady;
    const ready = new Promise((done) => { inputReady = done; });
    const work = (async () => { for await (const event of adapter.sendInput({ session, requestId: 'crashing', input: 'block' })) inputReady(); })().catch((error) => error);
    await ready;
    const rows = JSON.parse(await readFile(join(folder, 'scoped.patch.json'), 'utf8'));
    const config = rows.find((row) => row.insert)?.insert[0].config;
    const tool = fetch(config.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: config.headers.Authorization }, body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'test_run', arguments: { verifierId: 'block', candidateRef: 'candidate-1', operationId: 'crash-tool' } } }) }).catch(() => null);
    let started;
    for (let n = 0; n < 200 && !started; n++) { started = await readFile(join(grant.writeRoot, 'started.json'), 'utf8').then(JSON.parse).catch(() => null); if (!started) await new Promise((done) => setTimeout(done, 10)); }
    assert.ok(started);
    child.kill();
    const failure = await work;
    assert.equal(failure.code, 'BRIDGE_CLOSED');
    assert.throws(() => process.kill(started.pid, 0), { code: 'ESRCH' });
    const stopped = await adapter.cancel({ session, requestId: 'crashing' });
    assert.equal(stopped.state, 'unknown');
    assert.ok(stopped.pendingEffects.includes('crash-tool'));
    assert.ok([...receipts.values()].some((receipt) => receipt.callId === 'crash-tool' && receipt.state === 'unknown'));
    await tool;
    await assert.rejects(fetch(config.url, { method: 'POST' }));
    await adapter.resume(session);
    assert.equal((await collect(adapter.sendInput({ session, requestId: 'recovered', input: 'new scoped work' }))).at(-1).data.text, session.nativeSessionId + ':1');
  } finally { await adapter.close(); }
});

test('initialization_write_failure_releases_created_endpoint', async (t) => {
  await new Promise((done) => setImmediate(done));
  const baseline = process.getActiveResourcesInfo().filter((name) => name === 'TCPServerWrap').length;
  const adapter = await setup(t, {}, () => {}, (root) => mkdir(join(root, 'act-1', 'scoped.patch.json'), { recursive: true }));
  await assert.rejects(adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' }));
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(process.getActiveResourcesInfo().filter((name) => name === 'TCPServerWrap').length, baseline);
});

test('malformed_and_partial_native_packets_settle_then_allow_explicit_recovery', async (t) => {
  for (const input of ['partial', 'malformed']) {
    const adapter = await setup(t, { fixtureArgs: ['--resume-ok'] });
    const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'act-1', scopeId: 'scope-1' });
    await assert.rejects(collect(adapter.sendInput({ session, requestId: 'bad-wire', input })), { code: 'INVALID_ENVELOPE' });
    await adapter.resume(session);
    assert.equal((await collect(adapter.sendInput({ session, requestId: 'after-recovery', input: 'new input' }))).at(-1).data.text, session.nativeSessionId + ':1');
  }
});


test('default_native_activity_is_not_cut_off_by_the_file_transfer_deadline',async t=>{
 const adapter=await setup(t,{fileIOTimeoutMs:1});const session=await adapter.openSession({agentId:'worker-1',activationId:'act-long',scopeId:'scope-1'});
 t.mock.timers.enable({apis:['setTimeout']});
 const iterator=adapter.sendInput({session,requestId:'long-native-activity',input:'block'});
 assert.equal((await iterator.next()).value.kind,'model.started');
 const rest=collect(iterator).then(()=>null,error=>error.code);t.mock.timers.tick(120002);
 await new Promise(resolve=>setImmediate(resolve));
 await adapter.cancel({session,requestId:'long-native-activity'});
 assert.equal(await rest,'INTERRUPTED','An application cancellation, not the unrelated file timeout, must end a default native input');
 t.mock.timers.reset();
});

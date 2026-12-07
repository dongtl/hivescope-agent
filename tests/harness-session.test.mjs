import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createToolHost } from '../server/tools/host.mjs';
import { toolWorkspace } from './helpers/tool-workspace.mjs';

const sdk = await import('../server/harness/deepseek.mjs').catch(() => null);
async function setup(t, config = {}, observeProcess = () => {}, prepareRoot, permissionHost) {
  assert.ok(sdk, 'persistent adapter must exist');
  const parent = resolve('data/qa/session-tests');
  await mkdir(parent, { recursive: true });
  const dataRoot = await mkdtemp(join(parent, 'case-'));
  await prepareRoot?.(dataRoot);
  const adapter = sdk.createDeepSeekAdapter({ config, dataRoot, permissionHost, toolHost: { invoke() { throw Error('not used by wire fixture'); }, pending() { return []; } } }, {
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
  await collect(adapter.sendInput({session,requestId:'persisted-before-missing-check',input:'persist this session'}));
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
  await collect(changedVersion.sendInput({session,requestId:'persisted-before-version-check',input:'persist this session'}));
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


function barrier(){let entered,release;const ready=new Promise(r=>entered=r),wait=new Promise(r=>release=r);return {ready,release,enter:()=>{entered();return wait;}};}
async function permissionSession(t,{stage,context,applied,flags=[]}={}){
 const gate=barrier(),wire=[],contexts=[];let held=false;
 const config={permissions:true,fixtureArgs:['--permissions','--resume-ok',...flags]};
 const adapter=await setup(t,config,child=>{
   config.fixtureArgs=['--permissions','--resume-ok'];
   const write=child.stdin.write.bind(child.stdin);child.stdin.write=(packet,...args)=>{const p=JSON.parse(String(packet)).payload;wire.push(p);if(stage==='permissions'&&p.op==='permissions'&&!held){held=true;void gate.enter().then(()=>{if(!child.stdin.destroyed)write(packet,...args);});return true;}return write(packet,...args);};
 },undefined,{context:async value=>{contexts.push(value);if(stage==='context'&&!held){held=true;await gate.enter();}return context?context(value):{preset:'workspace-write',revision:0};},applied:async(...args)=>{if(stage==='applied'&&!held){held=true;await gate.enter();}await applied?.(...args);}});
 const session=await adapter.openSession({agentId:'worker-1',activationId:'permission-admission',scopeId:'scope-1'});return {adapter,session,gate,wire,contexts};
}
for(const stage of ['context','permissions','applied'])test('permission_preparation_reserves_the_input_during_'+stage,async t=>{
 const f=await permissionSession(t,{stage}),a=collect(f.adapter.sendInput({session:f.session,requestId:'owner-a',input:'first'}));await f.gate.ready;
 try{await assert.rejects(collect(f.adapter.sendInput({session:f.session,requestId:'racing-b',input:'second'})),{code:'SESSION_BUSY'});await assert.rejects(f.adapter.configurePermissions({session:f.session,preset:'read-only'}),{code:'SESSION_BUSY'});assert.equal((await f.adapter.inspectSession(f.session,{requestId:'owner-a'})).inputState,null,'Preparing is not an issued input');}
 finally{f.gate.release();}
 const events=await a;assert.ok(events.length);assert.ok(events.every(e=>e.requestId==='owner-a'));assert.deepEqual(f.wire.filter(p=>p.op==='input').map(p=>p.requestId),['owner-a']);assert.ok(f.contexts.every(c=>c.requestId==='owner-a'));
 await collect(f.adapter.sendInput({session:f.session,requestId:'after-c',input:'third'}));assert.deepEqual(f.wire.filter(p=>p.op==='input').map(p=>p.requestId),['owner-a','after-c']);
});
for(const stage of ['context','permissions','applied'])for(const action of ['cancel','abort','close'])test('preparing_'+stage+'_is_not_dispatched_after_'+action,async t=>{
 const f=await permissionSession(t,{stage}),signal=new AbortController(),a=collect(f.adapter.sendInput({session:f.session,requestId:'cancel-preparation',input:'must not dispatch',signal:signal.signal})).then(()=>null,e=>e);await f.gate.ready;
 await assert.rejects(f.adapter.cancel({session:f.session,requestId:'foreign-input'}),{code:'INVALID_REQUEST'});
 if(action==='abort')signal.abort();else if(action==='cancel')await f.adapter.cancel({session:f.session,requestId:'cancel-preparation'});else await f.adapter.closeSession(f.session);
 const result=await Promise.race([a,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Preparation did not stop')),3000);timer.unref();})]);assert.equal(result?.code,'INTERRUPTED');
 f.gate.release();await new Promise(r=>setImmediate(r));assert.equal(f.wire.filter(p=>p.op==='input').length,0);assert.notEqual((await f.adapter.inspectSession(f.session,{requestId:'cancel-preparation'})).inputState,'issued');
 await collect(f.adapter.sendInput({session:f.session,requestId:'new-owner',input:'allowed new input'}));assert.deepEqual(f.wire.filter(p=>p.op==='input').map(p=>p.requestId),['new-owner']);
});
for(const failure of ['context','invalid-context','permission-rpc','permission-receipt','applied'])test('failed_permission_preparation_releases_owner_'+failure,async t=>{
 let once=true;const f=await permissionSession(t,{flags:failure==='permission-rpc'?['--reject-permissions-once']:failure==='permission-receipt'?['--unverified-permissions-once']:[],context:()=>{if(once&&['context','invalid-context'].includes(failure)){once=false;if(failure==='context')throw Object.assign(Error('context fixture failure'),{code:'CONTEXT_FAILED'});return {preset:'not-advertised',revision:0};}return {preset:'workspace-write',revision:0};},applied:()=>{if(once&&failure==='applied'){once=false;throw Object.assign(Error('applied fixture failure'),{code:'APPLIED_FAILED'});}}});
 await assert.rejects(collect(f.adapter.sendInput({session:f.session,requestId:'failed-owner',input:'no input'})));assert.equal(f.wire.filter(p=>p.op==='input').length,0);assert.notEqual((await f.adapter.inspectSession(f.session,{requestId:'failed-owner'})).inputState,'issued');
 await collect(f.adapter.sendInput({session:f.session,requestId:'replacement-owner',input:'next'}));assert.deepEqual(f.wire.filter(p=>p.op==='input').map(p=>p.requestId),['replacement-owner']);
});
test('public_permission_configuration_owns_admission_until_its_native_receipt',async t=>{
 const f=await permissionSession(t,{stage:'permissions'}),change=f.adapter.configurePermissions({session:f.session,preset:'read-only'});await f.gate.ready;
 try{await assert.rejects(collect(f.adapter.sendInput({session:f.session,requestId:'racing-input',input:'no'})),{code:'SESSION_BUSY'});await assert.rejects(f.adapter.configurePermissions({session:f.session,preset:'workspace-write'}),{code:'SESSION_BUSY'});}finally{f.gate.release();}
 assert.equal((await change).preset,'read-only');await collect(f.adapter.sendInput({session:f.session,requestId:'later-input',input:'yes'}));assert.deepEqual(f.wire.filter(p=>p.op==='input').map(p=>p.requestId),['later-input']);
});


test('open_cannot_overwrite_durable_admitted_proof_when_reference_and_input_journal_are_lost',async t=>{
 let root;const adapter=await setup(t,{},()=>{},path=>{root=path;}),identity={agentId:'worker-1',activationId:'lost-metadata',scopeId:'scope-1'},session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'original-admitted',input:'first'}));await adapter.closeSession(session);await rm(join(root,identity.activationId,'session-ref.json'));await rm(join(root,identity.activationId,'input-receipts.json'));await assert.rejects(adapter.openSession(identity),{code:'SESSION_CORRUPT'});const admission=JSON.parse(await readFile(join(root,identity.activationId,'activation-admission.json'),'utf8'));assert.equal(admission.state,'input_admitted');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { attachExecutor } from '../server/core/executor.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
async function until(fn) { for (let i = 0; i < 500; i++) { if (fn()) return; await sleep(10); } throw Error('executor did not converge'); }
function adapterFor(run, close = async () => {}) {
  return { async openSession(identity) { return { ...identity, adapter: 'test' }; }, async resume(session) { return session; }, sendInput: run, async checkpoint(session) { await close(session); return session; }, async closeSession(session) { await close(session); }, async cancel() { return { state: 'interrupted', pendingEffects: [] }; }, async close() {} };
}
test('single_slot_parent_wait_does_not_deadlock while v1 and v2 share model limit', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 2 });
  const legacy = await models.acquire('legacy-v1', { runId: 'old-run' });
  const seen = [];
  const adapter = adapterFor(async function* ({ session }) {
    seen.push(session.agentId);
    assert.equal(models.counts().active, 1);
    if (seen.length === 1) await f.command('task.delegate', work(f.executionId, f.queen.teamId), f.actor(f.runtime.snapshot(f.executionId).agents.find(a => a.id === session.agentId)));
    yield { kind: 'message.completed', data: { text: '已提交结构化提案' } };
  });
  const executor = attachExecutor(f.runtime, { adapter, models, toolGate: gates.tools, processGate: gates.processes, pollMs: 5 });
  try {
    await executor.start(); await sleep(40); assert.equal(seen.length, 0);
    assert.equal(f.runtime.snapshot(f.executionId).tasks[0].startedAt, undefined);
    legacy.release();
    await until(() => seen.length >= 2 && models.counts().active === 0 && gates.processes.counts().active === 0);
    assert.equal(seen[0], seen[1], 'eligible idle member should be reused after closing the native process');
  } finally { await executor.close(); gates.close(); models.close(); }
});
test('queue_time_is_not_execution_timeout', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models });
  const held = await models.acquire('interactive-held'), starts = [];
  const adapter = adapterFor(async function* ({ signal }) { starts.push(Date.now()); await sleep(15, undefined, { signal }); yield { kind: 'message.completed', data: { text: 'finished' } }; });
  const executor = attachExecutor(f.runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, turnTimeoutMs: 100, pollMs: 5 });
  try {
    await executor.start(); await sleep(150); assert.equal(starts.length, 0); held.release();
    await until(() => starts.length === 1 && models.counts().active === 0);
    const task = f.runtime.snapshot(f.executionId).tasks[0];
    assert.equal(task.status, 'awaiting_submission'); assert.ok(task.queueMs >= 100); assert.ok(task.runMs < 100);
  } finally { held.release(); await executor.close(); gates.close(); models.close(); }
});
test('unconfirmed native close quarantines process admission rather than claiming idle', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  const adapter = adapterFor(async function* () { throw Error('bridge crashed'); }, async () => { throw Object.assign(Error('unknown native process'), { code: 'RECONCILE_REQUIRED' }); });
  const executor = attachExecutor(f.runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, pollMs: 5 });
  await executor.start();
  try {
    await until(() => f.runtime.snapshot(f.executionId).tasks[0].status === 'unknown');
    assert.equal(models.counts().active, 1); assert.equal(gates.processes.counts().active, 1);
    await assert.rejects(executor.close(), { code: 'RECONCILE_REQUIRED' });
  } finally { await executor.close().catch(() => {}); gates.close(); models.close(); }
});
test('uncertain startup also retains process admission', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  const adapter = adapterFor(async function* () {});
  adapter.openSession = async () => { throw Object.assign(Error('native startup cleanup unconfirmed'), { code: 'RECONCILE_REQUIRED' }); };
  const executor = attachExecutor(f.runtime, { adapter, models, toolGate: gates.tools, processGate: gates.processes, pollMs: 5 });
  await executor.start();
  try { await until(() => f.runtime.snapshot(f.executionId).tasks[0].status === 'unknown'); assert.equal(gates.processes.counts().active, 1); }
  finally { await executor.close().catch(() => {}); gates.close(); models.close(); }
});

test('identical local task IDs in separate executions use independent admissions', async t => {
  const f = await startFixture(t), models = new ModelGate(2), gates = createResourceGates({ models, processLimit: 2 });
  const other = (await f.command('execution.start', { conversationId: f.conversationId, goal: 'second execution', inputs: [], acceptance: { description: 'deliver' } })).result.executionId;
  for (const id of [f.executionId, other]) {
    f.runtime.update(id, { kind: 'fixture.planned' }, s => { s.tasks[0].status = 'done'; });
    await f.command('task.delegate', work(id, f.runtime.read(id).teams[0].id, { taskId: 'build' }));
  }
  const seen = new Set(); let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const adapter = adapterFor(async function* ({ session }) { seen.add(session.scopeId); await barrier; yield { kind: 'message.completed', data: { text: 'finished native turn' } }; });
  const executor = attachExecutor(f.runtime, { adapter, models, toolGate: gates.tools, processGate: gates.processes, pollMs: 5 });
  try {
    await executor.start();
    for (let i = 0; i < 100 && seen.size < 2; i++) await sleep(10);
    assert.equal(seen.size, 2);
    assert.equal(executor.active.size, 2);
  } finally { release(); await executor.close(); gates.close(); models.close(); }
});

test('actual adapter startup with unconfirmed native cleanup retains both admissions', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore', cwd: f.dataDir }); await once(helper, 'spawn');
  const adapter = createDeepSeekAdapter({ dataRoot: join(f.dataDir, 'sessions'), toolHost: { async describe() { return []; }, pending() { return []; } } }, {
    spawnProcess(_file, _args, options) { return spawn(process.execPath, [resolve('tests/fixtures/session-transport.mjs'), '--wrong-profile', '--native-pid=' + helper.pid], { ...options, windowsHide: true }); },
  });
  const executor = attachExecutor(f.runtime, { adapter, models, toolGate: gates.tools, processGate: gates.processes, pollMs: 5 });
  let closeFailure;
  try {
    await executor.start();
    await until(() => !['ready', 'queued', 'running'].includes(f.runtime.read(f.executionId).tasks[0].status));
    assert.equal(f.runtime.read(f.executionId).tasks[0].status, 'unknown');
    assert.equal(models.counts().active, 1); assert.equal(gates.processes.counts().active, 1);
  } finally {
    helper.kill(); await once(helper, 'close');
    const ref = { adapter: 'deepseek', agentId: f.queen.id, activationId: f.queen.activationId, scopeId: f.queen.scopeId, nativeSessionId: 'hive-' + f.queen.activationId, homeRef: f.queen.activationId + '/native' };
    assert.equal((await adapter.inspectSession(ref)).state, 'stopped');
    executor.releaseQuarantined(f.executionId, f.runtime.read(f.executionId).tasks[0].id);
    await executor.close().catch(error => { closeFailure = error; }); gates.close(); models.close();
  }
  assert.ifError(closeFailure);
});


test('owned_long_native_work_keeps_its_fence_live_without_changing_official_execution',async t=>{
 let now=1000,release;const f=await startFixture(t,{clock:()=>now}),models=new ModelGate(1),gates=createResourceGates({models});const held=new Promise(resolve=>release=resolve);
 const adapter=adapterFor(async function*(){await held;yield {kind:'message.completed',data:{text:'long native work ended'}};});
 const executor=attachExecutor(f.runtime,{adapter,models,processGate:gates.processes,toolGate:gates.tools,clock:()=>now,pollMs:5});
 try{await executor.start();await until(()=>f.runtime.read(f.executionId).tasks[0].status==='running');const fence=[...executor.active.values()][0].fence;now=500000;await sleep(40);assert.ok(f.runtime.read(f.executionId).tasks[0].leaseExpiresAt>now,'A still-owned native operation must not become stale because the app used a short turn lease');f.runtime.assertFence(f.runtime.read(f.executionId),fence);}
 finally{release();await executor.close();gates.close();models.close();}
});

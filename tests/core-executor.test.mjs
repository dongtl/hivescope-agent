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
  let now=0;
  const f = await startFixture(t,{clock:()=>now}), models = new ModelGate(1), gates = createResourceGates({ models });
  const held = await models.acquire('interactive-held'), starts = [];
  const adapter = adapterFor(async function* ({ signal }) { starts.push(Date.now()); await sleep(15, undefined, { signal });now+=15; yield { kind: 'message.completed', data: { text: 'finished' } }; });
  const executor = attachExecutor(f.runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, turnTimeoutMs: 100, pollMs: 5,clock:()=>now });
  try {
    await executor.start(); await sleep(150); assert.equal(starts.length, 0);now+=150; held.release();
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

for(const independentBranch of [false,true])test('published_delivery_survives_checkpoint_failure_'+independentBranch,async t=>{
 const f=await startFixture(t),models=new ModelGate(1),gates=createResourceGates({models,processLimit:1});
 const {attachArtifacts}=await import('../server/artifacts/verify.mjs'),{VerifierRegistry}=await import('../server/verifiers/registry.mjs');
 const {planDispatch}=await import('../server/core/scheduler.mjs');
 const verifiers=new VerifierRegistry().register({id:'durable-answer',version:'1',supports:()=>true,async verify({readFile}){return {passed:(await readFile('answer.txt')).toString()==='42'};}});
 attachArtifacts(f.runtime,{dataDir:f.dataDir,verifiers});
 const rootId=f.runtime.read(f.executionId).tasks[0].id;
 f.runtime.update(f.executionId,{kind:'fixture.contract'},s=>{s.tasks[0].acceptance={verifierId:'durable-answer'};});
 const sibling=independentBranch?(await f.command('task.delegate',work(f.executionId,f.queen.teamId))).result.taskId:null;
 let failClose=true,published;
 const adapter=adapterFor(async function*(){
  const task=f.runtime.read(f.executionId).tasks.find(t=>t.id===rootId);
  const fence={executionId:f.executionId,taskId:task.id,...Object.fromEntries(['taskVersion','inputDigest','attemptId','ownerId','leaseId'].map(k=>[k,task[k]]))};
  const candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'answer.txt',content:'42'}]});
  const verificationRef=await f.runtime.verifyCandidate({candidateRef,acceptance:task.acceptance});
  await f.runtime.submitCandidate({commandId:'durable-publish',fence,candidateRef,verificationRef});
  published=structuredClone(f.runtime.read(f.executionId).artifacts);
  yield {kind:'message.completed',data:{text:'verified publication returned'}};
 },async()=>{if(failClose)throw Object.assign(Error('native close not confirmed'),{code:'RECONCILE_REQUIRED'});});
 adapter.inspectSession=async()=>({state:'stopped'});
 const executor=attachExecutor(f.runtime,{adapter,models,processGate:gates.processes,toolGate:gates.tools,pollMs:5});
 try{
  await executor.start();await until(()=>executor.quarantined.size===1&&executor.active.size===0);
  const before=f.runtime.read(f.executionId),task=before.tasks.find(t=>t.id===rootId);
  assert.equal(task.status,'done','native cleanup must not erase committed delivery');
  assert.equal(task.outputVerified,true);assert.equal(task.cleanupState,'unknown');assert.equal(task.nativeStopConfirmed,false);
  assert.equal(before.execution.status,'needs_attention');assert.deepEqual(before.artifacts,published);
  assert.equal(gates.processes.counts().active,1);
  await assert.rejects(executor.close(),{code:'RECONCILE_REQUIRED'});
  failClose=false;
  await f.runtime.reconcileExecution(f.executionId,{adapter});
  const after=f.runtime.read(f.executionId),delivered=after.tasks.find(t=>t.id===rootId);
  assert.equal(delivered.status,'done');assert.equal(delivered.cleanupState,'settled');assert.equal(delivered.nativeStopConfirmed,true);
  assert.deepEqual(after.artifacts,published);assert.equal(gates.processes.counts().active,0);
  assert.equal(after.execution.status,independentBranch?'running':'completed');
  const decisions=planDispatch(after,executor.observations(),Date.now()+3000).filter(d=>d.resultingChange.dispatch);
  assert.ok(decisions.every(d=>d.resultingChange.taskId!==rootId));
  if(sibling)assert.ok(decisions.some(d=>d.resultingChange.taskId===sibling));
 }finally{
  failClose=false;executor.releaseQuarantined(f.executionId,rootId);await executor.close().catch(()=>{});
  gates.close();models.close();
 }
});


test('published_delivery_keeps_unknown_effects_after_confirmed_checkpoint',async t=>{
 const f=await startFixture(t),models=new ModelGate(1),gates=createResourceGates({models,processLimit:1});
 const {attachArtifacts}=await import('../server/artifacts/verify.mjs'),{VerifierRegistry}=await import('../server/verifiers/registry.mjs'),{CoreToolReceipts}=await import('../server/tools/core-receipts.mjs');
 attachArtifacts(f.runtime,{dataDir:f.dataDir,verifiers:new VerifierRegistry().register({id:'effect-check',version:'1',supports:()=>true,verify:async()=>({passed:true})})});
 const taskId=f.runtime.read(f.executionId).tasks[0].id;
 f.runtime.update(f.executionId,{kind:'fixture.contract'},s=>{s.tasks[0].acceptance={verifierId:'effect-check'};});
 const adapter=adapterFor(async function*(){
  const task=f.runtime.read(f.executionId).tasks[0],fence={executionId:f.executionId,taskId,...Object.fromEntries(['taskVersion','inputDigest','attemptId','ownerId','leaseId'].map(k=>[k,task[k]]))};
  const candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'answer.txt',content:'42'}]});
  await f.runtime.submitCandidate({commandId:'effect-publish',fence,candidateRef,verificationRef:await f.runtime.verifyCandidate({candidateRef,acceptance:task.acceptance})});
  await new CoreToolReceipts(f.runtime).set(JSON.stringify([task.scopeId,f.queen.activationId,'after-publish']),{scopeId:task.scopeId,activationId:f.queen.activationId,callId:'after-publish',requestId:task.attemptId,tool:'file.write',state:'unknown',digest:'effect'});
  yield {kind:'message.completed',data:{text:'published'}};
 });
 const executor=attachExecutor(f.runtime,{adapter,models,processGate:gates.processes,toolGate:gates.tools,pollMs:5});
 try{await executor.start();await until(()=>f.runtime.read(f.executionId).tasks[0].nativeStopConfirmed===true&&executor.active.size===0);
  const s=f.runtime.read(f.executionId);assert.equal(s.tasks[0].status,'done');assert.equal(s.tasks[0].cleanupState,'unknown');assert.deepEqual(s.tasks[0].pendingEffects,['after-publish']);assert.equal(s.execution.status,'needs_attention');assert.equal(s.artifacts.length,1);
 }finally{await executor.close();gates.close();models.close();}
});


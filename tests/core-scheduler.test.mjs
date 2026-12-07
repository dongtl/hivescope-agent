import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { planDispatch } from '../server/core/scheduler.mjs';
const resources = { models: { active: 0, queued: 0, limit: 1 }, processes: { active: 0, queued: 0, limit: 2 } };

test('dependency output without a shared grant stays visibly blocked before admission', async t => {
  const f = await startFixture(t), upstream = f.runtime.read(f.executionId).tasks[0];
  const team = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'peer', inputs: [] })).result;
  const taskId = (await f.command('task.delegate', work(f.executionId, team.teamId, { dependencyIds: [upstream.id] }))).result.taskId;
  const ref = { kind: 'artifact', id: 'private-output', version: 1, digest: 'a'.repeat(64) };
  const s = f.runtime.snapshot(f.executionId);
  Object.assign(s.tasks[0], { status: 'done', artifactRefs: [ref], outputVerified: true });
  const decision = planDispatch(s, resources, 5000).find(d => d.workIds.includes(taskId));
  assert.equal(decision.resultingChange.dispatch, false);
  assert.match(decision.reason, /material.*grant/i);
  s.scopes.find(g => g.id === team.scopeId).readRefs.push(ref);
  assert.equal(planDispatch(s, resources, 5000).find(d => d.workIds.includes(taskId)).resultingChange.dispatch, true);
});
test('reuses_eligible_idle_worker_before_creating_one', async t => {
  const f = await startFixture(t), s = f.runtime.snapshot(f.executionId);
  const decisions = planDispatch(s, resources, 5000);
  assert.equal(decisions[0].resultingChange.agentId, f.queen.id);
  assert.equal(decisions[0].resultingChange.createAgent, false);
  assert.equal(decisions[0].policyVersion, 'ready-v1');
});
test('blocked_work_does_not_spawn_more_agents and invalid tools do not dispatch', async t => {
  const f = await startFixture(t);
  const parent = f.runtime.snapshot(f.executionId).tasks[0];
  await f.command('task.delegate', work(f.executionId, f.queen.teamId, { dependencyIds: [parent.id] }));
  const s = f.runtime.snapshot(f.executionId); s.tasks[0].status = 'waiting_human';
  assert.equal(planDispatch(s, resources, 5000).filter(d => d.resultingChange?.dispatch).length, 0);
  s.tasks[1].dependencyIds = []; s.tasks[1].capabilities = ['unknown.tool'];
  assert.equal(planDispatch(s, resources, 5000).filter(d => d.resultingChange?.dispatch).length, 0);
});
test('stale leases cannot be attached to a second owner', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id, now: 100 });
  assert.equal(fence.taskVersion, 1); assert.equal(fence.ownerId, f.queen.id);
  assert.throws(() => f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id, now: 101 }), { code: 'TASK_NOT_READY' });
});
test('one dispatch cycle cannot bypass organization cooldown by creating several workers', async t => {
  const f = await startFixture(t);
  for (let i = 0; i < 3; i++) await f.command('task.delegate', work(f.executionId, f.queen.teamId));
  const s = f.runtime.snapshot(f.executionId); s.agents[0].status = 'working'; s.tasks[0].status = 'running';
  const decisions = planDispatch(s, { ...resources, processes: { active: 0, queued: 0, limit: 8 } }, 5000);
  assert.equal(decisions.filter(d => d.resultingChange.createAgent).length, 1);
});

test('work assigned to a specific leader waits instead of spawning a worker with different authority', async t => {
  const f = await startFixture(t), s = f.runtime.snapshot(f.executionId);
  s.agents[0].status = 'working';
  const decision = planDispatch(s, resources, 5000)[0];
  assert.equal(decision.resultingChange.dispatch, false);
  assert.match(decision.reason, /assigned member/i);
});

test('unknown_delivery_cleanup_blocks_dependencies_and_consumed_artifact_lineage',async t=>{
 const {dependencyReady,inputLineageReady}=await import('../server/core/scheduler.mjs'),{draftDependenciesReady}=await import('../server/core/provisional.mjs');
 const f=await startFixture(t),upstream=f.runtime.read(f.executionId).tasks[0],child=(await f.command('task.delegate',work(f.executionId,f.queen.teamId,{dependencyIds:[upstream.id]}))).result.taskId,s=f.runtime.snapshot(f.executionId);
 const producer=s.tasks[0],consumer=s.tasks.find(t=>t.id===child),ref={kind:'artifact',id:'accepted-output',version:1,digest:'a'.repeat(64)};
 Object.assign(producer,{status:'done',outputVerified:true,cleanupState:'unknown',artifactRefs:[ref]});s.artifactVersions.push({artifactId:ref.id,artifactVersion:1,digest:ref.digest,taskId:producer.id,inputDigest:producer.inputDigest});
 s.scopes.find(g=>g.id===consumer.scopeId).readRefs.push(ref);consumer.inputs=[ref];
 assert.equal(dependencyReady(consumer,s.tasks),false);
 assert.equal(draftDependenciesReady(s,consumer),false);
 assert.equal(inputLineageReady(s,consumer),false);
 assert.equal(planDispatch(s,resources,5000).find(d=>d.workIds.includes(child)).resultingChange.dispatch,false);
 producer.cleanupState='settled';assert.equal(dependencyReady(consumer,s.tasks),true);assert.equal(inputLineageReady(s,consumer),true);
 assert.equal(planDispatch(s,resources,5000).find(d=>d.workIds.includes(child)).resultingChange.dispatch,true);
});


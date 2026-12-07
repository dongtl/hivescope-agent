import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { attachExecutor } from '../server/core/executor.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
async function until(fn) { for (let n = 0; n < 500; n++) { if (fn()) return; await sleep(10); } throw Error('control settlement timeout'); }
test('pause_one_branch_keeps_other_branch_running and registers without a free model slot', async t => {
  const f = await startFixture(t), models = new ModelGate(2), gates = createResourceGates({ models, processLimit: 2 });
  f.runtime.update(f.executionId, { kind: 'fixture.planned' }, s => { s.tasks[0].status = 'done'; });
  const teams = [];
  for (const name of ['甲分支', '乙分支']) teams.push((await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name, inputs: [] })).result);
  const tasks = [];
  for (const team of teams) tasks.push((await f.command('task.delegate', work(f.executionId, team.teamId))).result.taskId);
  let releaseStop, releaseOther;
  const stopped = new Promise(resolve => { releaseStop = resolve; }), otherReady = new Promise(resolve => { releaseOther = resolve; });
  const adapter = { async openSession(s) { return s; }, async resume(s) { return s; }, async *sendInput({ session, signal }) {
    const agent = f.runtime.snapshot(f.executionId).agents.find(a => a.id === session.agentId);
    if (agent.teamId === teams[0].teamId) await sleep(10000, null, { signal });
    else { await otherReady; yield { kind: 'message.completed', data: { text: 'other branch progressed' } }; }
  }, async checkpoint(s) { if (f.runtime.snapshot(f.executionId).agents.find(a => a.id === s.agentId).teamId === teams[0].teamId) await stopped; return s; }, async cancel() { await stopped; return { state: 'interrupted', pendingEffects: [] }; }, async close() {} };
  const executor = attachExecutor(f.runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, pollMs: 5 });
  try {
    await executor.start(); await until(() => models.counts().active === 2);
    const receipt = await f.command('control.pause', { executionId: f.executionId, target: { kind: 'team', id: teams[0].teamId } });
    assert.ok(['requested', 'quiescing'].includes(receipt.result.state));
    assert.equal(models.counts().active, 2, 'registration does not wait for model admission or native stop');
    assert.equal(f.runtime.read(f.executionId).execution.status,'running','An independently active branch keeps the work running');
    releaseStop(); releaseOther();
    await until(() => f.runtime.snapshot(f.executionId).controls[0].state === 'settled');
    await until(() => f.runtime.snapshot(f.executionId).tasks.find(t => t.id === tasks[1]).status === 'awaiting_submission');
    const s = f.runtime.snapshot(f.executionId);
    assert.equal(s.tasks.find(t => t.id === tasks[0]).status, 'paused'); assert.equal(s.execution.status, 'needs_attention','The other branch has now stopped without submitting a delivery');
    assert.equal(s.teams.find(t => t.id === teams[1].teamId).status, 'active');
    assert.ok(!s.tasks.find(t => t.id === tasks[1]).held);
  } finally { releaseStop(); releaseOther(); await executor.close(); gates.close(); models.close(); }
});
test('late_response_after_pause_is_fenced before asynchronous stop confirmation', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  await f.command('control.pause', { executionId: f.executionId, target: { kind: 'task', id: task.id } });
  assert.throws(() => f.runtime.assertFence(f.runtime.snapshot(f.executionId), fence), { code: 'STALE_COMMIT' });
});
test('repeated control command returns its original acknowledgement', async t => {
  const f = await startFixture(t), payload = { executionId: f.executionId, target: { kind: 'execution', id: f.executionId } };
  const first = await f.command('control.pause', payload, f.human, 'repeat-pause');
  assert.deepEqual(await f.command('control.pause', payload, f.human, 'repeat-pause'), first);
});
test('runtime rejects a fence naming a different execution', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  assert.throws(() => f.runtime.assertFence(f.runtime.snapshot(f.executionId), { ...fence, executionId: 'other-execution' }), { code: 'STALE_COMMIT' });
});
test('revise_only_invalidates_affected_transitive_consumers', async t => {
  const f = await startFixture(t);
  const a = (await f.command('task.delegate', work(f.executionId, f.queen.teamId))).result.taskId;
  const b = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { dependencyIds: [a] }))).result.taskId;
  const other = (await f.command('task.delegate', work(f.executionId, f.queen.teamId))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.delivered' }, s => { for (const task of s.tasks) { task.status = 'done'; task.outputVerified = true; } });
  const before = f.runtime.snapshot(f.executionId).tasks.find(t => t.id === other);
  await f.command('execution.revise', { executionId: f.executionId, taskIds: [a], goal: '按新口径计算' });
  const s = f.runtime.snapshot(f.executionId);
  assert.equal(s.tasks.find(t => t.id === a).taskVersion, 2); assert.equal(s.tasks.find(t => t.id === b).taskVersion, 2);
  assert.deepEqual(s.tasks.find(t => t.id === other), before);
});
test('repeated_counterproposals_stop_without_new_evidence', async t => {
  const f = await startFixture(t);
  const other = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '协作方', inputs: [] })).result;
  const requestId = (await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: other.teamId, requestKind: 'replan', message: '请调整', evidenceRefs: [] })).result.requestId;
  for (let i = 0; i < 3; i++) {
    const request = f.runtime.snapshot(f.executionId).requests[0];
    await f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: request.version, outcome: 'counter', message: '重复说法' });
  }
  assert.equal(f.runtime.snapshot(f.executionId).requests[0].status, 'blocked');
  const last = f.runtime.snapshot(f.executionId).requests[0];
  await assert.rejects(f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: last.version, outcome: 'counter', message: '再来一遍' }), { code: 'REQUEST_SETTLED' });
});
test('mutually blocking cross-team requests stop as a visible cycle', async t => {
  const f = await startFixture(t);
  const other = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '另一组', inputs: [] })).result;
  const common = { executionId: f.executionId, requestKind: 'help', message: '必须等待对方才继续', evidenceRefs: [], blocking: true };
  await f.command('collaboration.request', { ...common, fromTeamId: f.queen.teamId, toTeamId: other.teamId });
  const second = await f.command('collaboration.request', { ...common, fromTeamId: other.teamId, toTeamId: f.queen.teamId });
  assert.equal(f.runtime.snapshot(f.executionId).requests.find(r => r.id === second.result.requestId).status, 'blocked');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFixture } from './helpers/core-runtime.mjs';
import { CoreToolReceipts } from '../server/tools/core-receipts.mjs';
import { attachExecutor } from '../server/core/executor.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

test('revision cannot bypass unresolved effects or an unconfirmed native stop', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const receipts = new CoreToolReceipts(f.runtime);
  await receipts.set(JSON.stringify([f.queen.scopeId, f.queen.activationId, 'pending-write']), { callId: 'pending-write', scopeId: f.queen.scopeId, activationId: f.queen.activationId, requestId: fence.attemptId, tool: 'file.write', state: 'started', digest: 'effect' });
  await f.runtime.reconcileExecution(f.executionId, { adapter: { async inspectSession() { return { state: 'stopped' }; } } });
  const before = f.runtime.snapshot(f.executionId).tasks[0];
  await assert.rejects(f.command('execution.revise', { executionId: f.executionId, taskIds: [task.id], goal: 'different requirements' }), { code: 'RECONCILE_REQUIRED' });
  assert.deepEqual(f.runtime.snapshot(f.executionId).tasks[0], before);
  await f.command('control.cancel', { executionId: f.executionId, target: { kind: 'task', id: task.id } });
  await Promise.all(f.runtime.pendingControls || []);
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'unknown');
  assert.deepEqual(f.runtime.snapshot(f.executionId).tasks[0].pendingEffects, ['pending-write']);
});
test('unknown_tool_effect_requires_reconciliation instead of blind replay', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const receipts = new CoreToolReceipts(f.runtime), key = JSON.stringify([f.queen.scopeId, f.queen.activationId, 'write-1']);
  await receipts.set(key, { callId: 'write-1', scopeId: f.queen.scopeId, activationId: f.queen.activationId, requestId: fence.attemptId, tool: 'file.write', state: 'started', digest: 'effect', startedAt: 1 });
  const adapter = { async inspectSession() { return { state: 'stopped', inputState: 'interrupted' }; } };
  await f.runtime.reconcileExecution(f.executionId, { adapter });
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'unknown');
  await assert.rejects(f.command('control.resume', { executionId: f.executionId, target: { kind: 'task', id: task.id } }), { code: 'RECONCILE_REQUIRED' });
  await f.command('human.answer', { executionId: f.executionId, taskId: task.id, effects: [{ callId: 'write-1', resolution: 'succeeded', evidence: '已核对目标文件与任务候选，确认写入完成' }] });
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'ready');
  assert.equal((await receipts.get(key)).state, 'succeeded');
  assert.equal((await receipts.get(key)).resultSummary.reconciled, true);
});
test('positive stop inspection reclaims quarantined admissions before restoring the session', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  let confirmed = false;
  const adapter = { async openSession(s) { return s; }, async resume(s) { return s; }, async *sendInput() { throw Error('wire failed'); }, async checkpoint(s) { if (!confirmed) throw Object.assign(Error('unconfirmed'), { code: 'RECONCILE_REQUIRED' }); return s; }, async inspectSession() { return { state: confirmed ? 'stopped' : 'running' }; }, async close() {} };
  const executor = attachExecutor(f.runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, pollMs: 10 });
  let recovery;
  try {
    await executor.start();
    for (let i = 0; i < 100 && !executor.quarantined.size; i++) await sleep(10);
    assert.equal(executor.quarantined.size, 1); assert.equal(gates.processes.counts().active, 1);
    await executor.close().catch(() => {});
    confirmed = true;
    recovery = f.runtime.reconcileExecution(f.executionId, { adapter }).catch(error => ({ error }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(executor.quarantined.size, 0, 'positive inspection must reclaim original admission before trying to acquire a restore slot');
    const report = await recovery;
    assert.equal(report.restored.length, 1); assert.equal(executor.quarantined.size, 0);
    assert.equal(models.counts().active, 0); assert.equal(gates.processes.counts().active, 0);
  } finally { confirmed = true; gates.close(); await recovery; await executor.close().catch(() => {}); models.close(); }
});
test('leader_loss_preserves_team_and_delivered_artifacts while replacing only missing native session', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  f.runtime.update(f.executionId, { kind: 'fixture.session' }, s => { s.agents[0].sessionRef = { nativeSessionId: 'old-session', agentId: f.queen.id, activationId: f.queen.activationId, scopeId: f.queen.scopeId }; s.artifacts.push({ id: 'kept', path: 'prior.txt', digest: 'a'.repeat(64), verified: true }); s.tasks.push({ ...s.tasks[0], id: 'pending-leader-work', status: 'ready', ownerId: null, attemptId: null, nativeStopConfirmed: true }); });
  const adapter = { async inspectSession() { return { state: 'stopped', inputState: 'completed' }; }, async resume() { throw Object.assign(Error('session missing'), { code: 'SESSION_MISSING' }); } };
  const report = await f.runtime.reconcileExecution(f.executionId, { adapter });
  const s = f.runtime.snapshot(f.executionId), team = s.teams.find(t => t.id === f.queen.teamId);
  assert.notEqual(team.leadId, f.queen.id); assert.equal(s.teams.length, 1); assert.equal(s.artifacts[0].id, 'kept');
  assert.equal(s.agents.find(a => a.id === team.leadId).scopeId, f.queen.scopeId);
  assert.equal(report.replaced.length, 1); assert.equal(s.tasks[0].status, 'ready');
  assert.equal(s.tasks.find(t => t.id === 'pending-leader-work').preferredAgentId, team.leadId);
});
test('recoverable native session keeps logical identity and records native_restore', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const ref = { nativeSessionId: 'same-native', agentId: f.queen.id, activationId: f.queen.activationId, scopeId: f.queen.scopeId };
  f.runtime.update(f.executionId, { kind: 'fixture.session' }, s => { s.agents[0].sessionRef = ref; });
  const adapter = { async inspectSession() { return { state: 'stopped', inputState: 'completed' }; }, async resume(s) { return s; }, async checkpoint(s) { return s; } };
  const report = await f.runtime.reconcileExecution(f.executionId, { adapter });
  assert.equal(report.restored.length, 1); assert.equal(f.runtime.snapshot(f.executionId).agents.length, 1);
  assert.equal(f.runtime.snapshot(f.executionId).agents[0].sessionRef.nativeSessionId, 'same-native');
  assert.ok(f.repository.listEvents({ streamId: 'execution:' + f.executionId }).some(e => e.kind === 'session.native_restored'));
});
test('persisted quiescing control settles after restart before allowing resume', async t => {
  const f = await startFixture(t), task = f.runtime.snapshot(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  f.runtime.update(f.executionId, { kind: 'fixture.pause_before_crash' }, s => {
    s.agents[0].sessionRef = { nativeSessionId: 'preserved-native', agentId: f.queen.id, activationId: f.queen.activationId, scopeId: f.queen.scopeId };
    Object.assign(s.tasks[0], { status: 'quiescing', held: true, holds: ['pending-control'], leaseId: null });
    s.controls.push({ id: 'pending-control', action: 'pause', target: { kind: 'task', id: task.id }, state: 'quiescing', taskIds: [task.id], runningTaskIds: [task.id] });
  });
  const adapter = { async inspectSession() { return { state: 'stopped' }; }, async resume(s) { return s; }, async checkpoint(s) { return s; } };
  await f.runtime.reconcileExecution(f.executionId, { adapter });
  assert.equal(f.runtime.snapshot(f.executionId).controls[0].state, 'settled');
  await f.command('control.resume', { executionId: f.executionId, target: { kind: 'task', id: task.id } });
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'ready');
});

test('a failed restore quarantine is reclaimed on later positive stop evidence with one process slot', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  const task = f.runtime.read(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  let phase = 0, recovering;
  const adapter = { async inspectSession() { return { state: phase === 1 ? 'running' : 'stopped' }; }, async resume(ref) { if (!phase) { phase = 1; throw Object.assign(Error('temporary failure'), { code: 'NATIVE_ERROR' }); } return ref; }, async checkpoint(ref) { return ref; } };
  try {
    await f.runtime.reconcileExecution(f.executionId, { adapter, processGate: gates.processes });
    assert.equal(gates.processes.counts().active, 1);
    phase = 2;
    recovering = f.runtime.reconcileExecution(f.executionId, { adapter, processGate: gates.processes });
    const result = await Promise.race([recovering, sleep(250).then(() => 'stuck')]);
    assert.notEqual(result, 'stuck');
    assert.equal(result.restored.length, 1);
    assert.equal(gates.processes.counts().active, 0);
  } finally { gates.close(); await recovering; models.close(); }
});

test('runtime close waits for an already running recovery operation', async t => {
  const f = await startFixture(t), task = f.runtime.read(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  let entered, release, closed = false;
  const started = new Promise(resolve => { entered = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  const adapter = { async inspectSession() { return { state: 'stopped' }; }, async resume(ref) { entered(); await barrier; return ref; }, async checkpoint(ref) { return ref; } };
  const recovering = f.runtime.reconcileExecution(f.executionId, { adapter }); await started;
  const closing = Promise.resolve(f.runtime.close()).then(() => { closed = true; });
  try { await new Promise(resolve => setImmediate(resolve)); assert.equal(closed, false); }
  finally { release(); await recovering; await closing; }
});

test('queued work with no native attempt recovers without fabricating a missing session', async t => {
  const f = await startFixture(t), task = f.runtime.read(f.executionId).tasks[0]; let inspections = 0;
  f.runtime.update(f.executionId, { kind: 'fixture.queued' }, s => { Object.assign(s.tasks[0], { status: 'queued', queuedAgentId: f.queen.id }); Object.assign(s.agents[0], { status: 'queued', taskId: task.id }); });
  const report = await f.runtime.reconcileExecution(f.executionId, { adapter: { async inspectSession() { inspections++; return { state: 'unknown' }; } } });
  assert.equal(f.runtime.read(f.executionId).tasks[0].status, 'ready');
  assert.equal(f.runtime.read(f.executionId).agents[0].status, 'idle');
  assert.equal(inspections, 0); assert.equal(report.unknown.length, 0);
});

test('published work recovers native cleanup without rerunning or losing its delivery', async t => {
  const f = await startFixture(t), task = f.runtime.read(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  f.runtime.update(f.executionId, { kind: 'fixture.published_before_cleanup' }, s => { s.tasks[0].status = 'done'; s.tasks[0].outputVerified = true; s.execution.status = 'completed'; s.artifacts.push({ id: 'published', path: 'kept.txt', digest: 'a'.repeat(64), status: 'published', verified: true }); });
  const before = f.runtime.snapshot(f.executionId).artifacts;
  await f.runtime.reconcileExecution(f.executionId, { adapter: { async inspectSession() { return { state: 'stopped' }; } } });
  assert.equal(f.runtime.read(f.executionId).agents[0].status, 'idle');
  assert.equal(f.runtime.read(f.executionId).tasks[0].status, 'done');
  assert.equal(f.runtime.read(f.executionId).tasks[0].nativeStopConfirmed, true);
  assert.deepEqual(f.runtime.snapshot(f.executionId).artifacts, before);
});

test('closing cancels recovery admission instead of waiting forever for an occupied process slot', async t => {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 1 });
  const task = f.runtime.read(f.executionId).tasks[0]; f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const occupied = await gates.processes.acquire('occupied'); let resumed = false;
  const recovering = f.runtime.reconcileExecution(f.executionId, { processGate: gates.processes, adapter: { async inspectSession() { return { state: 'stopped' }; }, async resume(ref) { resumed = true; return ref; }, async checkpoint(ref) { return ref; } } });
  await new Promise(resolve => setImmediate(resolve));
  let closing;
  try {
    closing = Promise.resolve(f.runtime.close());
    const result = await Promise.race([closing.then(() => 'closed'), sleep(250).then(() => 'stuck')]);
    assert.equal(result, 'closed'); assert.equal(resumed, false);
  } finally { occupied.release(); gates.close(); await recovering; await closing; models.close(); }
});

test('human reconciliation of post-publication effects preserves the completed delivery', async t => {
  const f = await startFixture(t), task = f.runtime.read(f.executionId).tasks[0];
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  f.runtime.update(f.executionId, { kind: 'fixture.delivery' }, s => { s.tasks[0].status = 'done'; s.tasks[0].outputVerified = true; s.execution.status = 'completed'; s.artifacts.push({ id: 'kept', path: 'kept.txt', digest: 'a'.repeat(64), verified: true }); });
  const receipts = new CoreToolReceipts(f.runtime);
  await receipts.set(JSON.stringify([f.queen.scopeId, f.queen.activationId, 'publish-effect']), { callId: 'publish-effect', requestId: fence.attemptId, scopeId: f.queen.scopeId, activationId: f.queen.activationId, tool: 'hive.submitCandidate', state: 'started', digest: 'effect' });
  await f.runtime.reconcileExecution(f.executionId, { adapter: { async inspectSession() { return { state: 'stopped' }; } } });
  await f.command('human.answer', { executionId: f.executionId, taskId: task.id, effects: [{ callId: 'publish-effect', resolution: 'succeeded', evidence: 'formal publication receipt and hash were checked' }] });
  const s = f.runtime.read(f.executionId);
  assert.equal(s.tasks[0].status, 'done'); assert.equal(s.tasks[0].outputVerified, true); assert.equal(s.artifacts.length, 1); assert.equal(s.execution.status, 'completed');
});

test('restart uncertainty blocks new dispatch until the old native process is accounted for', async t => {
  const f = await startFixture(t), task = f.runtime.read(f.executionId).tasks[0], models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 2 });
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  await f.runtime.reconcileExecution(f.executionId, { adapter: { async inspectSession() { return { state: 'running' }; } } });
  const other = (await f.command('execution.start', { conversationId: f.conversationId, goal: 'new work', inputs: [], acceptance: { description: 'result' } })).result.executionId;
  let calls = 0;
  const executor = attachExecutor(f.runtime, { models, processGate: gates.processes, toolGate: gates.tools, pollMs: 5, adapter: { async openSession(ref) { return ref; }, async *sendInput() { calls++; }, async checkpoint(ref) { return ref; }, async close() {} } });
  try { await executor.start(); await sleep(60); assert.equal(calls, 0); assert.equal(f.runtime.read(other).tasks[0].status, 'ready'); }
  finally { f.runtime.unaccountedNative?.clear(); await executor.close(); gates.close(); models.close(); }
});

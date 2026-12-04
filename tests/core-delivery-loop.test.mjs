import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { attachArtifacts } from '../server/artifacts/verify.mjs';
import { VerifierRegistry } from '../server/verifiers/registry.mjs';
async function setup(t) {
  const f = await startFixture(t);
  const verifiers = new VerifierRegistry().register({ id: 'exact-answer', version: '1', supports: () => true, async verify({ readFile }) { return { passed: (await readFile('answer.txt')).toString() === '42', expected: '42' }; } });
  attachArtifacts(f.runtime, { dataDir: f.dataDir, verifiers }); return f;
}
test('independent rejection returns evidence and permits bounded rework in the current native turn', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.acceptance' }, s => { s.tasks[0].acceptance = { verifierId: 'exact-answer' }; });
  const task = f.runtime.snapshot(f.executionId).tasks[0], fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const stage = content => f.runtime.stageCandidate({ fence, files: [{ path: 'answer.txt', content }], baseVersions: {} });
  const candidateRef = await stage('41'), verificationRef = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'exact-answer' } });
  const result = await f.runtime.submitCandidate({ commandId: 'wrong', fence, candidateRef, verificationRef });
  assert.equal(result.result.status, 'rejected'); assert.equal(result.result.verification.expected, '42');
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'running');
  const fixed = await stage('42'), checked = await f.runtime.verifyCandidate({ candidateRef: fixed, acceptance: { verifierId: 'exact-answer' } });
  await f.runtime.submitCandidate({ commandId: 'fixed', fence, candidateRef: fixed, verificationRef: checked });
  assert.equal(f.runtime.snapshot(f.executionId).execution.status, 'completed');
});
test('contracted child outputs return to parent scope and are pinned on the next parent attempt', async t => {
  const f = await setup(t), parent = f.runtime.snapshot(f.executionId).tasks[0];
  await f.command('control.pause', { executionId: f.executionId, target: { kind: 'task', id: parent.id } });
  const team = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '子组', inputs: [] })).result;
  const taskId = (await f.command('task.delegate', work(f.executionId, team.teamId, { parentTaskId: parent.id, acceptance: { verifierId: 'exact-answer' } }))).result.taskId;
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: team.leadId });
  const candidateRef = await f.runtime.stageCandidate({ fence, baseVersions: {}, files: [{ path: 'answer.txt', content: '42' }] });
  const verificationRef = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'exact-answer' } });
  const published = await f.runtime.submitCandidate({ commandId: 'child-output', fence, candidateRef, verificationRef });
  const ref = published.result.artifactRefs[0];
  assert.ok(f.runtime.contextFor(f.actor(f.queen), f.executionId).materials.some(r => r.id === ref.id));
  await f.command('control.resume', { executionId: f.executionId, target: { kind: 'task', id: parent.id } });
  f.runtime.leaseTask({ executionId: f.executionId, taskId: parent.id, agentId: f.queen.id });
  assert.deepEqual(f.runtime.snapshot(f.executionId).tasks.find(t => t.id === parent.id).inputs, [ref]);
});
test('human can review a stopped unverified candidate after its worker lease expires', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.acceptance' }, s => { s.tasks[0].acceptance = { verifierId: 'human' }; });
  const task = f.runtime.snapshot(f.executionId).tasks[0], fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const candidateRef = await f.runtime.stageCandidate({ fence, files: [{ path: 'answer.txt', content: '42' }], baseVersions: {} });
  const unchecked = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'human' } });
  await f.runtime.submitCandidate({ commandId: 'await-review', fence, candidateRef, verificationRef: unchecked });
  f.runtime.update(f.executionId, { kind: 'fixture.native_stopped' }, s => { s.tasks[0].nativeStopConfirmed = true; s.tasks[0].leaseExpiresAt = 1; s.agents[0].status = 'idle'; });
  const verificationRef = await f.runtime.artifacts.approveCandidate({ commandId: 'review-later', actor: f.human, candidateRef, accepted: true, reason: '确认内容符合要求' });
  await f.runtime.submitCandidate({ commandId: 'human-publish', fence, candidateRef, verificationRef });
  assert.equal(f.runtime.snapshot(f.executionId).artifacts.length, 1);
});
test('nested draft values are emitted as committed plain JSON', async t => {
  const f = await setup(t), seen = [];
  f.runtime.on('event', event => seen.push(event));
  f.runtime.update(f.executionId, { kind: 'agent.created' }, (s, emit) => {
    const agent = { ...s.agents[0], id: 'new-worker', capabilities: s.scopes[0].toolIds };
    s.agents.push(agent); emit('agent.created', agent);
  });
  assert.equal(seen.length, 1);
  assert.ok(seen[0].data.capabilities.includes('file.read'));
  seen[0].data.capabilities.length = 0;
  assert.ok(f.runtime.snapshot(f.executionId).agents.find(a => a.id === 'new-worker').capabilities.includes('file.read'));
});
test('command receipts expose plain committed JSON identical to a retry', async t => {
  const f = await setup(t), options = { kind: 'fixture.receipt', commandId: 'nested-receipt' };
  const first = f.runtime.update(f.executionId, options, s => ({ acceptance: s.tasks[0].acceptance }));
  assert.doesNotThrow(() => structuredClone(first));
  assert.deepEqual(f.runtime.update(f.executionId, options, () => { throw Error('must not execute twice'); }), first);
});
test('a parent attempt cannot publish before pinning newly returned dependency versions', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.acceptance' }, s => { s.tasks[0].acceptance = { verifierId: 'exact-answer' }; });
  const parent = f.runtime.snapshot(f.executionId).tasks[0], oldFence = f.runtime.leaseTask({ executionId: f.executionId, taskId: parent.id, agentId: f.queen.id });
  const team = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'child team', inputs: [] })).result;
  const taskId = (await f.command('task.delegate', work(f.executionId, team.teamId, { parentTaskId: parent.id, acceptance: { verifierId: 'exact-answer' } }))).result.taskId;
  const child = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: team.leadId });
  const stage = (fence, baseVersions) => f.runtime.stageCandidate({ fence, baseVersions, files: [{ path: 'answer.txt', content: '42' }] });
  const candidateRef = await stage(child, {}), verificationRef = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'exact-answer' } });
  await f.runtime.submitCandidate({ commandId: 'dependency', fence: child, candidateRef, verificationRef });
  const stale = await stage(oldFence, { 'answer.txt': 1 }), checked = await f.runtime.verifyCandidate({ candidateRef: stale, acceptance: { verifierId: 'exact-answer' } });
  await assert.rejects(f.runtime.submitCandidate({ commandId: 'unpinned-parent', fence: oldFence, candidateRef: stale, verificationRef: checked }), { code: 'STALE_INPUTS' });
});

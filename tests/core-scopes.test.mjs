import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFixture } from './helpers/core-runtime.mjs';
test('shared_ref_is_versioned_and_private_history_absent', async t => {
  const f = await startFixture(t);
  const s = f.runtime.snapshot(f.executionId);
  const ref = { kind: 'attachment', id: 'material', version: 1, digest: 'a'.repeat(64) };
  const root = s.scopes.find(x => x.id === f.queen.scopeId);
  f.repository.commit({ scopeId: 'system', commandId: 'fixture-source', requestDigest: 'source', expected: { ['execution:' + f.executionId]: s.headSeq }, events: [{ streamId: 'execution:' + f.executionId, kind: 'scope.seeded', data: {} }], changes: [{ streamId: 'execution:' + f.executionId, kind: 'scope', id: root.id, version: root.version + 1, body: { ...root, readRefs: [ref] } }] });
  const a = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '来源组', inputs: [ref] })).result;
  const b = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '使用组', inputs: [] })).result;
  const leadA = f.runtime.snapshot(f.executionId).agents.find(x => x.id === a.leadId), leadB = f.runtime.snapshot(f.executionId).agents.find(x => x.id === b.leadId);
  await f.command('team.message', { executionId: f.executionId, teamId: a.teamId, text: '仅来源组可见的私有讨论' }, f.actor(leadA));
  assert.ok(!JSON.stringify(f.runtime.contextFor(f.actor(leadB), f.executionId)).includes('私有讨论'));
  const request = (await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: a.teamId, toTeamId: b.teamId, requestKind: 'share', message: '共享这个版本', evidenceRefs: [ref] }, f.actor(leadA))).result;
  await assert.rejects(f.command('scope.share', { executionId: f.executionId, requestId: request.requestId, toScopeId: b.scopeId, refs: [ref] }, f.actor(leadA)), { code: 'REQUEST_NOT_ACCEPTED' });
  await f.command('collaboration.respond', { executionId: f.executionId, requestId: request.requestId, requestVersion: 1, outcome: 'accepted' }, f.actor(leadB));
  await f.command('scope.share', { executionId: f.executionId, requestId: request.requestId, toScopeId: b.scopeId, refs: [ref] }, f.actor(leadA));
  const context = f.runtime.contextFor(f.actor(leadB), f.executionId);
  assert.deepEqual(context.materials, [ref]);
  assert.ok(!JSON.stringify(context).includes('私有讨论'));
  await assert.rejects(f.command('scope.share', { executionId: f.executionId, requestId: request.requestId, toScopeId: b.scopeId, refs: [{ ...ref, version: 2 }] }, f.actor(leadA)), { code: 'SCOPE_DENIED' });
});
test('agent context omits execution-wide materials outside its grant and rejects stale activation', async t => {
  const f = await startFixture(t);
  const privateRef = { kind: 'attachment', id: 'root-private-source', version: 1, digest: 'b'.repeat(64) };
  f.runtime.update(f.executionId, { kind: 'fixture.input' }, s => { s.execution.inputs = [privateRef]; });
  const created = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '仅公开目标', inputs: [] })).result;
  const lead = f.runtime.snapshot(f.executionId).agents.find(a => a.id === created.leadId);
  assert.ok(!JSON.stringify(f.runtime.contextFor(f.actor(lead), f.executionId)).includes('root-private-source'));
  assert.throws(() => f.runtime.contextFor({ ...f.actor(lead), activationId: 'old-activation' }, f.executionId), { code: 'SCOPE_DENIED' });
});
test('agent revision cannot grant itself an unrelated material reference', async t => {
  const f = await startFixture(t), before = f.runtime.snapshot(f.executionId);
  await assert.rejects(f.command('execution.revise', { executionId: f.executionId, taskIds: [before.tasks[0].id], inputs: [{ kind: 'attachment', id: 'outside-scope', version: 1, digest: 'c'.repeat(64) }] }, f.actor(f.queen)), { code: 'SCOPE_DENIED' });
  assert.equal(f.runtime.snapshot(f.executionId).headSeq, before.headSeq);
});
test('peer request tool cannot invoke a privileged control command', async t => {
  const f = await startFixture(t), tools = f.runtime.toolCommands(() => ({ ...f.actor(f.queen), executionId: f.executionId }));
  await assert.rejects(Promise.resolve().then(() => tools['hive.request']({ commandKind: 'control.pause', target: { kind: 'execution', id: f.executionId } }, { callId: 'not-a-peer-command' })), { code: 'SCOPE_DENIED' });
});

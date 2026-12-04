import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeFixture, startFixture, work } from './helpers/core-runtime.mjs';
test('conversation_creation_has_no_execution and organization counts are not user input', async t => {
  const f = runtimeFixture(t);
  const c = await f.command('conversation.create', { title: '先聊聊' });
  await f.command('message.append', { conversationId: c.result.conversationId, text: '你好' });
  assert.equal(f.repository.list('execution').length, 0);
  assert.equal(f.repository.loadConversation(c.result.conversationId).messages[0].text, '你好');
  await assert.rejects(f.command('execution.start', { conversationId: c.result.conversationId, goal: '工作', inputs: [], acceptance: { description: '完成' }, capacity: 10 }), { code: 'INVALID_COMMAND' });
});
test('leader_delegates_only_inside_its_authority and duplicate delegation creates one task', async t => {
  const f = await startFixture(t);
  const a = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '甲', inputs: [] }, f.actor(f.queen))).result;
  const b = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: '乙', inputs: [] }, f.actor(f.queen))).result;
  const lead = f.runtime.snapshot(f.executionId).agents.find(x => x.id === a.leadId);
  const payload = work(f.executionId, a.teamId);
  const receipt = await f.command('task.delegate', payload, f.actor(lead), 'same-work');
  assert.deepEqual(await f.command('task.delegate', payload, f.actor(lead), 'same-work'), receipt);
  assert.equal(f.runtime.snapshot(f.executionId).tasks.filter(x => x.id === receipt.result.taskId).length, 1);
  const before = f.runtime.snapshot(f.executionId).headSeq;
  await assert.rejects(f.command('task.delegate', work(f.executionId, b.teamId), f.actor(lead)), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.command('task.delegate', { ...payload, goal: '改变正文' }, f.actor(lead), 'same-work'), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(f.runtime.snapshot(f.executionId).headSeq, before);
});
test('team_and_task_cycles_are_rejected without committed changes', async t => {
  const f = await startFixture(t);
  const before = f.runtime.snapshot(f.executionId).headSeq;
  await assert.rejects(f.command('team.create', { executionId: f.executionId, teamId: 'self', parentId: 'self', name: '循环', inputs: [] }), { code: 'DEPENDENCY_CYCLE' });
  await assert.rejects(f.command('task.delegate', work(f.executionId, f.queen.teamId, { taskId: 'self-task', dependencyIds: ['self-task'] })), { code: 'DEPENDENCY_CYCLE' });
  assert.equal(f.runtime.snapshot(f.executionId).headSeq, before);
});
test('cross_team_request_needs_receiver_acceptance and sender cannot accept its own request', async t => {
  const f = await startFixture(t);
  const teams = [];
  for (const name of ['资料', '计算']) teams.push((await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name, inputs: [] })).result);
  const agents = teams.map(team => f.runtime.snapshot(f.executionId).agents.find(x => x.id === team.leadId));
  const req = await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: teams[0].teamId, toTeamId: teams[1].teamId, requestKind: 'help', message: '检查来源', evidenceRefs: [] }, f.actor(agents[0]));
  await assert.rejects(f.command('collaboration.respond', { executionId: f.executionId, requestId: req.result.requestId, requestVersion: 1, outcome: 'accepted' }, f.actor(agents[0])), { code: 'SCOPE_DENIED' });
  assert.equal(f.runtime.snapshot(f.executionId).requests[0].status, 'pending');
  await f.command('collaboration.respond', { executionId: f.executionId, requestId: req.result.requestId, requestVersion: 1, outcome: 'accepted' }, f.actor(agents[1]));
  assert.equal(f.runtime.snapshot(f.executionId).requests[0].status, 'accepted');
});

test('an ancestor cannot impersonate either endpoint to accept its own request', async t => {
  const f = await startFixture(t);
  const child = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'child', inputs: [] })).result;
  const lead = f.runtime.read(f.executionId).agents.find(a => a.id === child.leadId);
  const requestId = (await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: child.teamId, requestKind: 'share', message: 'accept these materials', evidenceRefs: [] }, f.actor(f.queen))).result.requestId;
  await assert.rejects(f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: 1, outcome: 'accepted' }, f.actor(f.queen)), { code: 'SCOPE_DENIED' });
  await assert.rejects(f.command('collaboration.request', { executionId: f.executionId, fromTeamId: child.teamId, toTeamId: f.queen.teamId, requestKind: 'help', message: 'spoof child', evidenceRefs: [] }, f.actor(f.queen)), { code: 'SCOPE_DENIED' });
  await f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: 1, outcome: 'accepted' }, f.actor(lead));
  assert.equal(f.runtime.read(f.executionId).requests[0].status, 'accepted');
});

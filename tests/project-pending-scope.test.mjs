import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationApp } from './helpers/conversation-app.mjs';

const project = '/api/projects/project_personal';

function addQuestion(f, conversationId, questionId, extra = {}) {
  f.service.persistence.mutate(conversationId, 'conversation.question', (s, emit) => {
    s.questions.push({ id: questionId, question: questionId, options: [], status: 'pending', createdAt: 1, ...extra });
    emit('conversation.question', { questionId });
  });
}

async function startWork(f, conversationId, commandId) {
  return (await f.runtime.command({
    commandId,
    actor: { kind: 'human', id: 'local-user', scopeId: 'pending-scope-fixture' },
    kind: 'execution.start',
    payload: { conversationId, goal: 'Inspect material scope', inputs: [], acceptance: { verifierId: 'human' } },
  })).result.executionId;
}

test('current-chat pending excludes another chat without hiding its own old valid question', async t => {
  const f = await conversationApp(t);
  const a = (await f.create('pending-chat-a')).conversation.id;
  const b = (await f.create('pending-chat-b')).conversation.id;
  addQuestion(f, a, 'question-a');
  addQuestion(f, b, 'question-b');
  addQuestion(f, b, 'answered-question', { status: 'answered' });
  const before = f.repository.list('execution').length;
  const result = await f.request(project + '/pending?conversationId=' + b);
  assert.equal(result.res.status, 200);
  assert.deepEqual(result.data.items.map(row => row.id), ['question-b']);
  assert.equal(result.data.items[0].actionScope, 'conversation');
  assert.equal(f.repository.list('execution').length, before);
  assert.equal(f.seen.length, 0, 'Inspection must not invoke the main model');
  assert.deepEqual((await f.request(project + '/pending')).data.items.map(row => row.id).sort(), ['question-a', 'question-b']);
});

test('work pending uses the actual owning work while conversation questions stay explicitly separate', async t => {
  const f = await conversationApp(t), conversationId = (await f.create('pending-work-chat')).conversation.id;
  const first = await startWork(f, conversationId, 'pending-first-work');
  const second = await startWork(f, conversationId, 'pending-second-work');
  addQuestion(f, conversationId, 'first-work-question', { executionId: first });
  addQuestion(f, conversationId, 'second-work-question', { executionId: second });
  addQuestion(f, conversationId, 'standalone-question');
  const own = (await f.request(project + '/pending?executionId=' + second)).data.items;
  assert.ok(own.some(row => row.id === 'second-work-question'));
  assert.ok(!own.some(row => ['first-work-question', 'standalone-question'].includes(row.id)));
  assert.equal(own.find(row => row.id === 'second-work-question').actionScope, 'work');
  const mixed = (await f.request(project + '/pending?executionId=' + second + '&includeConversation=true')).data.items;
  assert.ok(mixed.some(row => row.id === 'standalone-question' && row.actionScope === 'conversation'));
  assert.ok(!mixed.some(row => row.id === 'first-work-question'));
});

test('scoped pending rejects foreign conversation and execution IDs instead of returning a misleading empty list', async t => {
  const f = await conversationApp(t), conversationId = (await f.create('pending-own-chat')).conversation.id;
  const work = await startWork(f, conversationId, 'pending-owned-work');
  const other = (await f.request('/api/projects', { clientId: 'pending-foreign-project', title: 'Foreign' })).data;
  assert.equal((await f.request('/api/projects/' + other.id + '/pending?conversationId=' + conversationId)).res.status, 403);
  assert.equal((await f.request('/api/projects/' + other.id + '/pending?executionId=' + work)).res.status, 403);
  const second = (await f.create('pending-unrelated-chat')).conversation.id;
  assert.equal((await f.request(project + '/pending?conversationId=' + second + '&executionId=' + work)).res.status, 403);
});

test('a native approval is visible at its conversation and remains available as unknown after uncertain delivery', async t => {
  const f = await conversationApp(t), conversationId = (await f.create('pending-native-chat')).conversation.id;
  const context = { conversationId, scopeId: f.service.persistence.load(conversationId).scope.id, nativeSessionId: 'native-pending-session', requestId: 'native-request', revision: 0, preset: 'workspace-write' };
  const approvalId = 'native-pending-approval';
  const wait = f.service.permissions.request(context, { approvalId, requestId: context.requestId, rootSessionId: context.nativeSessionId, sessionId: context.nativeSessionId, callId: 'native-call', toolName: 'exec_command', arguments: { command: 'fixture-operation' } });
  try {
    const pending = (await f.request(project + '/pending?conversationId=' + conversationId)).data.items;
    const row = pending.find(row => row.id === approvalId);
    assert.ok(row, 'Native approvals must be reachable without a team task');
    assert.equal(row.kind, 'approval');
    assert.equal(row.actionScope, 'conversation');
    assert.equal(row.permissionRevision, 0);
    f.service.permissions.decide(conversationId, approvalId, { clientId: 'native-decision-once', expectedRevision: 0, outcome: 'allowed-once' });
    await wait;
    f.service.permissions.delivered(context, approvalId, { outcome: 'allowed-once', delivered: false });
    const unknown = (await f.request(project + '/pending?conversationId=' + conversationId)).data.items.find(row => row.id === approvalId);
    assert.equal(unknown?.kind, 'unknown');
    assert.equal(unknown?.sourceKind, 'native_approval');
  } finally {
    f.service.permissions.cancel(conversationId, approvalId, 'test_finished');
    await wait;
  }
});

test('project conclusions remain project decisions and are not presented as current-chat blockers', async t => {
  const f = await conversationApp(t), conversationId = (await f.create('pending-fact-chat')).conversation.id;
  const fact = await f.request(project + '/facts', { clientId: 'pending-fact-propose', conversationId, text: 'A proposed project conclusion', evidenceRefs: [] });
  assert.equal(fact.res.status, 201);
  assert.ok((await f.request(project + '/pending')).data.items.some(row => row.kind === 'decision'));
  assert.ok(!(await f.request(project + '/pending?conversationId=' + conversationId)).data.items.some(row => row.kind === 'decision'));
});

test('expired or superseded native approval is not actionable while an older unknown decision still needs reconciliation', async t => {
  const f = await conversationApp(t), conversationId = (await f.create('pending-stale-native')).conversation.id;
  f.service.persistence.mutate(conversationId, 'fixture.native_records', (s, emit) => {
    s.approvals.push(
      { id: 'expired-native', kind: 'approval', toolName: 'exec_command', state: 'pending', permissionRevision: 0, expiresAt: 1, createdAt: 1 },
      { id: 'superseded-native', kind: 'approval', toolName: 'exec_command', state: 'cancelled', permissionRevision: 0, createdAt: 1 },
      { id: 'old-unknown-native', kind: 'approval', toolName: 'exec_command', state: 'unknown', permissionRevision: 0, expiresAt: 1, createdAt: 1 },
    );
    emit('fixture.native_records', {});
  });
  const rows = (await f.request(project + '/pending?conversationId=' + conversationId)).data.items;
  assert.ok(!rows.some(row => ['expired-native', 'superseded-native'].includes(row.id)));
  assert.equal(rows.find(row => row.id === 'old-unknown-native')?.kind, 'unknown');
});

test('pending scope options reject malformed booleans and unavailable records', async t => {
  const f = await conversationApp(t);
  assert.equal((await f.request(project + '/pending?includeConversation=perhaps')).res.status, 400);
  assert.equal((await f.request(project + '/pending?executionId=execution_missing')).res.status, 403);
});

test('a cancelled or revised candidate is retained in history without a stale human acceptance action',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const conversationId=(await f.create('pending-human-current')).conversation.id,executionId=await startWork(f,conversationId,'human-review-current'),s=f.runtime.read(executionId),fence=f.runtime.leaseTask({executionId,taskId:s.tasks[0].id,agentId:s.agents[0].id}),candidateRef=await f.runtime.artifacts.stageCandidate({fence,files:[{path:'review.txt',content:'Explicit human review requested'}]}),verificationRef=await f.runtime.artifacts.verifyCandidate({candidateRef,acceptance:s.tasks[0].acceptance});await f.runtime.submitCandidate({commandId:'pending-human-submit',fence,candidateRef,verificationRef});f.runtime.update(executionId,{kind:'fixture.native_settled'},s=>{s.tasks[0].nativeStopConfirmed=true;s.agents[0].status='idle';});
 const path=project+'/pending?executionId='+executionId;assert.ok((await f.request(path)).data.items.some(item=>item.kind==='review'&&item.candidateId===candidateRef.id));
 await f.runtime.command({commandId:'cancel-original-human-work',actor:{kind:'human',id:'local-user',scopeId:'pending-scope-fixture'},kind:'control.cancel',payload:{executionId,target:{kind:'task',id:s.tasks[0].id}}});await Promise.all(f.runtime.pendingControls||[]);
 assert.ok(!(await f.request(path)).data.items.some(item=>item.kind==='review'));assert.ok(f.runtime.read(executionId).candidates.some(c=>c.id===candidateRef.id));
});

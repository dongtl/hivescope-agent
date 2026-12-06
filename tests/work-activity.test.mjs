import test from 'node:test';
import assert from 'node:assert/strict';
import { observeActivity, summarizeWorkActivity } from '../shared/work-activity.mjs';
import { conversationActivity } from '../server/conversations/activity.mjs';
import { emptyExecutionView, projectAt } from '../shared/core-projection.mjs';
import { conversationApp } from './helpers/conversation-app.mjs';
import { publicCoreEvent } from '../server/http/core.mjs';

const observation = (previous, kind, callId, at, data = {}) => observeActivity(previous, { kind, requestId: 'attempt-1', at, data: { callId, ...data } });
const chatState = activityObservation => ({
  conversation: { id: 'chat-a' },
  messages: [{ id: 'message-a', role: 'user', status: 'running', attemptId: 'attempt-1', createdAt: 100, nativeStarted: true, activityObservation }],
  questions: [], approvals: [], toolReceipts: [],
});

test('parallel provider requests close by call ID instead of marking the entire member idle', () => {
  let state = observation(undefined, 'model.started', 'http-a', 110);
  state = observation(state, 'model.started', 'http-b', 120);
  const before = state;
  state = observation(state, 'model.finished', 'http-a', 130);
  assert.equal(state.modelActive, true);
  assert.deepEqual(Object.keys(state.modelCalls), ['http-b']);
  assert.equal(Object.keys(before.modelCalls).length, 2, 'Historical observations stay immutable');
  state = observation(state, 'model.finished', 'http-b', 140);
  assert.equal(state.modelActive, false);
});

test('queued HTTP requests are distinct from admitted models and cancelled queue entries disappear', () => {
  let state = observation(undefined, 'model.queued', 'http-a', 100);
  assert.equal(state.modelActive, false);
  assert.deepEqual(Object.keys(state.modelQueue), ['http-a']);
  state = observation(state, 'model.started', 'http-a', 120);
  assert.deepEqual(Object.keys(state.modelQueue), []);
  assert.equal(state.modelActive, true);
  state = observation(state, 'model.queued', 'http-b', 130);
  state = observation(state, 'model.finished', 'http-b', 140, { outcome: 'cancelled' });
  assert.deepEqual(Object.keys(state.modelQueue), []);
  assert.deepEqual(Object.keys(state.modelCalls), ['http-a']);
});

test('tool observations retain parallel calls but never retain tool arguments or private native text', () => {
  let state = observation(undefined, 'tool.started', 'tool-a', 120, { tool: 'read', arguments: { secret: 'private-marker' }, text: 'private-marker' });
  state = observation(state, 'tool.started', 'tool-b', 130, { tool: 'write' });
  state = observation(state, 'tool.finished', 'tool-a', 140, { tool: 'read' });
  assert.equal(state.tool, 'write');
  assert.deepEqual(Object.keys(state.toolCalls), ['tool-b']);
  assert.ok(!JSON.stringify(state).includes('private-marker'));
  state = observeActivity(state, { kind: 'task.turn_settled', at: 150 });
  assert.equal(state.tool, null);
  assert.equal(state.modelActive, false);
});

test('main activity follows actual operations and reports staleness without inventing failure', () => {
  const record = observation(undefined, 'model.started', 'http-a', 110);
  const detail = conversationActivity(chatState(record), { active: { messageId: 'message-a', attemptId: 'attempt-1' }, now: 90000, staleAfterMs: 60000 });
  assert.equal(detail.phase, 'model');
  assert.equal(detail.modelRequests, 1);
  assert.equal(detail.stale, true);
  assert.equal(detail.startedAt, 110);
});

test('native approvals wait for humans while unrelated old questions do not replace current model activity', () => {
  const state = chatState(observation(undefined, 'model.started', 'http-a', 110));
  state.questions.push({ id: 'old-question', status: 'pending', messageId: 'old-message' });
  assert.equal(conversationActivity(state, { active: true, now: 140 }).phase, 'model');
  state.approvals.push({ id: 'native-approval', state: 'pending', requestId: 'attempt-1', permissionRevision: 0, expiresAt: 1000 });
  assert.equal(conversationActivity(state, { active: true, now: 140 }).phase, 'waiting_human');
});

test('a queued newer message does not hide the model turn already in progress', () => {
  const state = chatState(observation(undefined, 'model.started', 'http-a', 110));
  state.messages.push({ id: 'message-b', role: 'user', status: 'queued', createdAt: 130, attemptId: 'attempt-2' });
  const detail = conversationActivity(state, { active: { messageId: 'message-a', attemptId: 'attempt-1' }, now: 140 });
  assert.equal(detail.phase, 'model');
  assert.equal(detail.messageId, 'message-a');
  assert.equal(detail.queuedMessages, 1);
});

test('main timeout remains a failed reply even when independent work continues', () => {
  const state = chatState(observation(undefined, 'model.started', 'http-a', 110));
  Object.assign(state.messages[0], { status: 'failed', nativeStopConfirmed: true, error: { code: 'NATIVE_TIMEOUT' } });
  const detail = conversationActivity(state, { active: false, continuingWorkCount: 2, now: 150 });
  assert.equal(detail.phase, 'failed');
  assert.equal(detail.continuingWorkCount, 2);
  assert.equal(detail.modelRequests, 0, 'A failed settled native turn must not keep its old active marker');
});

test('replayed activity distinguishes roster, logical model turns, actual HTTP calls and tool concurrency', () => {
  const events = [{ streamId: 'execution:a', seq: 1, timestamp: 100, data: { publicChanges: [
    { kind: 'execution', id: 'a', body: { id: 'a', status: 'running' } },
    { kind: 'agent', id: 'worker', body: { id: 'worker', teamId: 'team-a', status: 'working' } },
    { kind: 'agent', id: 'retired', body: { id: 'retired', teamId: 'team-a', status: 'retired' } },
    { kind: 'agent', id: 'lost', body: { id: 'lost', teamId: 'team-a', status: 'lost' } },
  ] } }];
  for (const [kind, callId, tool] of [['model.started', 'http-a'], ['model.started', 'http-b'], ['model.finished', 'http-a'], ['tool.started', 'read-a', 'read'], ['tool.started', 'read-b', 'read']]) events.push({ streamId: 'execution:a', seq: events.length + 1, timestamp: 100 + events.length * 10, data: { agentId: 'worker', activity: { kind, data: { callId, tool } } } });
  const view = projectAt(emptyExecutionView(), events.map(publicCoreEvent), events.length);
  const detail = summarizeWorkActivity(view, { execution: view.execution, agents: Object.values(view.agents), tasks: [], verifications: [], requests: [] });
  assert.equal(detail.registered, 3);
  assert.equal(detail.working, 1);
  assert.equal(detail.models, 1);
  assert.equal(detail.modelRequests, 1);
  assert.equal(detail.tools, 2);
  assert.equal(detail.retired, 1);
  assert.equal(detail.lost, 1);
});

test('current-only older snapshots report unavailable operation counts rather than fabricated zeros', () => {
  const view = { ...emptyExecutionView(), currentOnly: true, execution: { id: 'old', status: 'running' }, agents: { worker: { id: 'worker', status: 'working' } } };
  const detail = summarizeWorkActivity(view, { execution: view.execution, agents: Object.values(view.agents), tasks: [] });
  assert.equal(detail.registered, 1);
  assert.equal(detail.models, null);
  assert.equal(detail.tools, null);
  assert.equal(detail.working, null);
});

test('conversation snapshot exposes safe native operation activity while the input is still running', async t => {
  let entered, release;
  const observed = new Promise(resolve => { entered = resolve; }), held = new Promise(resolve => { release = resolve; });
  const f = await conversationApp(t, { adapterFactory: () => ({
    async openSession(ref) { return { ...ref, nativeSessionId: 'activity-fixture' }; },
    async checkpoint(ref) { return ref; }, async close() {}, async cancel() { release(); return { state: 'interrupted' }; },
    async *sendInput({ requestId }) {
      yield { kind: 'model.started', requestId, at: 110, data: { callId: 'http-a' } };
      yield { kind: 'tool.started', requestId, at: 120, data: { callId: 'read-a', tool: 'document.read', arguments: { private: 'never-expose-this' } } };
      entered(); await held;
      yield { kind: 'tool.finished', at: 130, data: { callId: 'read-a', tool: 'document.read' } };
      yield { kind: 'model.finished', at: 140, data: { callId: 'http-a' } };
      yield { kind: 'message.completed', data: { text: 'done' } };
    },
  }) });
  const id = (await f.create('observable-conversation')).conversation.id;
  try {
    await f.service.sendMessage(id, { clientId: 'observable-input', text: 'Read the material' });
    await observed;
    const detail = f.service.snapshot(id).activityDetail;
    assert.equal(detail?.phase, 'tool');
    assert.equal(detail.operation.tool, 'document.read');
    assert.equal(detail.modelRequests, 1);
    assert.ok(!JSON.stringify(f.service.snapshot(id)).includes('never-expose-this'));
  } finally { release(); await f.service.whenIdle(id); }
  assert.equal(f.service.snapshot(id).activityDetail.phase, 'completed');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationApp } from './helpers/conversation-app.mjs';

test('workspace index includes both real execution kinds without creating work or exposing private state', async t => {
  const f = await conversationApp(t, { respond: async ({ invoke }) => {
    const r = await invoke('hive.startExecution', { goal: '核对并交付资料', acceptance: { verifierId: 'human' } });
    assert.equal(r.state, 'succeeded'); return '已登记';
  } });
  assert.deepEqual((await f.request('/api/workspace/works')).data, { works: [] });
  const c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'index-start', text: '请开始工作', attachmentIds: [] });
  await f.service.whenIdle(id);
  const old = f.app.swarm.create({ mode: 'local', count: 1, capacity: 2 });
  const before = { conversations: f.service.list().length, executions: f.repository.list('execution').length, calls: f.seen.length, runs: f.app.swarm.runs.size };
  const result = await f.request('/api/workspace/works');
  assert.equal(result.res.status, 200); assert.equal(result.data.works.length, 2);
  const modern = result.data.works.find(w => w.kind === 'execution'), legacy = result.data.works.find(w => w.kind === 'run');
  assert.equal(modern.conversationId, id); assert.equal(modern.id, f.service.snapshot(id).conversation.executionIds[0]);
  assert.equal(modern.goal, '核对并交付资料'); assert.equal(legacy.id, old.id); assert.equal(legacy.createdAt, old.createdAt);
  assert.ok(result.data.works.every(w => w.title && w.status && Number.isFinite(w.updatedAt)));
  assert.doesNotMatch(JSON.stringify(result.data), /nativeSession|activationId|sessionRef|toolReceipts|apiKey|checkpoint/i);
  assert.deepEqual({ conversations: f.service.list().length, executions: f.repository.list('execution').length, calls: f.seen.length, runs: f.app.swarm.runs.size }, before);
  assert.equal((await f.request('/api/workspace/works', {})).res.status, 405);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { coreWorkspace } from './helpers/core-workspace.mjs';
import { createCoordinator } from '../server/coordinator.mjs';
import { Runtime } from '../server/core/runtime.mjs';
import { attachExecutor } from '../server/core/executor.mjs';
test('coordinator close keeps shared database alive until native teardown settles', async t => {
  let release, executor;
  const stopped = new Promise(resolve => { release = resolve; });
  const coordinator = createCoordinator({ dataDir: coreWorkspace(t), coreFactory({ repository, models, gates }) {
    const runtime = new Runtime({ repository });
    executor = attachExecutor(runtime, { models, processGate: gates.processes, toolGate: gates.tools, pollMs: 5, adapter: {
      async openSession(s) { return s; }, async resume(s) { return s; }, async *sendInput({ signal }) { await sleep(10000, null, { signal }); }, async checkpoint(s) { await stopped; return s; }, async close() {},
    } }); return runtime;
  } });
  try {
    const actor = { kind: 'human', id: 'local', scopeId: 'local' };
    const c = await coordinator.core.command({ commandId: 'c', actor, kind: 'conversation.create', payload: {} });
    await coordinator.core.command({ commandId: 'e', actor, kind: 'execution.start', payload: { conversationId: c.result.conversationId, goal: 'controlled close', inputs: [], acceptance: { description: 'close test' } } });
    await executor.start(); for (let i = 0; i < 100 && coordinator.models.counts().active !== 1; i++) await sleep(10);
    assert.equal(coordinator.models.counts().active, 1);
    const closing = coordinator.close();
    assert.equal(typeof closing?.then, 'function');
    assert.equal(coordinator.store.db.prepare('SELECT 42 AS value').get().value, 42);
    release(); await closing;
    assert.equal(coordinator.store.closed, true); assert.equal(coordinator.models.counts().active, 0);
    await coordinator.close();
  } finally { release(); await executor.close().catch(() => {}); await coordinator.close(); }
});

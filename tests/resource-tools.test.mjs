import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { createToolHost } from '../server/tools/host.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { createResourceGates, gateToolHost } from '../server/core/resources.mjs';
test('resource admission preserves idempotency for simultaneous identical tool operations', async t => {
  const { grant } = await toolWorkspace(t), models = new ModelGate(1), gates = createResourceGates({ models, toolLimit: 1 });
  const raw = createToolHost({ scopeRepository: new Map([[grant.id, grant]]), receipts: new Map(), commands: {} });
  const host = gateToolHost(raw, gates.tools);
  const call = { scopeId: grant.id, activationId: grant.activationId, requestId: 'input-1', callId: 'same-write', tool: 'file.write', args: { path: 'candidate/answer.txt', content: '42' } };
  try {
    const results = await Promise.allSettled([host.invoke(call), host.invoke(call)]);
    assert.equal(results.every(r => r.status === 'fulfilled'), true);
    assert.deepEqual(results[0].value, results[1].value); assert.equal(results[0].value.state, 'succeeded'); assert.equal(gates.tools.counts().active, 0);
  } finally { gates.close(); models.close(); }
});

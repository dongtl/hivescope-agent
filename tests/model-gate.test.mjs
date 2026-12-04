import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelGate } from '../server/model-gate.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
test('interactive work is prioritized but pending background gets a grant after at most three', async () => {
  const gate = new ModelGate(1), held = await gate.acquire('held');
  const order = [];
  const jobs = [gate.acquire('background', { priority: 'background' }).then(p => { order.push('background'); p.release(); })];
  for (let i = 0; i < 6; i++) jobs.push(gate.acquire('interactive-' + i, { priority: 'interactive' }).then(p => { order.push('interactive-' + i); p.release(); p.release(); }));
  held.release(); await Promise.all(jobs);
  assert.deepEqual(order.slice(0, 4), ['interactive-0', 'interactive-1', 'interactive-2', 'background']);
  assert.equal(gate.counts().active, 0); gate.close();
});
test('process gate accepts 128 separately from model limit and cancelled queued jobs never consume a slot', async () => {
  const models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 128, toolLimit: 1 });
  const held = await gates.tools.acquire('first'), controller = new AbortController();
  const cancelled = gates.tools.acquire('next', { signal: controller.signal });
  controller.abort(); await assert.rejects(cancelled, { name: 'AbortError' }); held.release();
  assert.equal(gates.processes.limit, 128); assert.equal(gates.tools.counts().active, 0);
  assert.equal(gates.models, models); gates.close(); models.close();
});

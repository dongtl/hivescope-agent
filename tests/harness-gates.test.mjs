import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
const gates = await import('../server/harness/gates.mjs').catch(() => null);
const ids = ['native_multiturn_files', 'independent_verifier', 'scoped_delegation', 'inflight_interrupt', 'native_restore', 'stale_commit'];
const passed = () => ids.map((id) => ({ id, status: 'pass', evidenceRefs: ['evidence/' + id + '.json'] }));

test('missing_or_blocked_gate_never_passes', () => {
  assert.ok(gates, 'capability gate evaluator must exist');
  const make = (values, mode = 'live') => gates.makeCapabilityReport({ configuration: { mode }, gates: values });
  assert.equal(make(passed()).passed, true);
  assert.equal(make(passed().slice(1)).passed, false);
  assert.equal(make([...passed(), passed()[0]]).passed, false);
  assert.equal(make(passed().map((g, i) => i === 2 ? { ...g, status: 'blocked' } : g)).passed, false);
  assert.equal(make(passed().map((g, i) => i === 3 ? { ...g, evidenceRefs: [] } : g)).passed, false);
  assert.equal(make(passed().map((g, i) => i === 3 ? { ...g, evidenceRefs: 'not-an-evidence-list' } : g)).passed, false);
  assert.equal(make(passed().map((g, i) => i === 3 ? { ...g, evidenceRefs: [''] } : g)).passed, false);
  assert.equal(make(passed(), 'fixture').passed, false);
});

test('probe_without_live_flag_records_no_execution_and_never_passes', async (t) => {
  const runner = await import('../scripts/verify-harness-capabilities.mjs').catch(() => null);
  assert.ok(runner, 'capability runner must exist');
  const { root } = await toolWorkspace(t);
  const result = await runner.runProbe({ live: false, dataDir: join(root, 'report'), maxModelCalls: 1 });
  assert.equal(result.passed, false);
  assert.equal(result.configuration.mode, 'not_run');
  assert.equal(result.modelRequests.length, 0);
  assert.ok(result.gates.every((gate) => gate.status === 'blocked'));
  assert.equal(JSON.parse(await readFile(result.reportPath, 'utf8')).passed, false);
});

test('interruption_gate_binds_returned_effects_to_persistent_unknown_receipts', () => {
  assert.ok(gates.assertInterruptionEvidence, 'interruption evidence validator must exist');
  const before = [{ callId: 'actual-verifier', requestId: 'inflight', tool: 'test.run', state: 'started', scopeId: 'scope-1', activationId: 'act-1' }];
  const after = [{ ...before[0], state: 'unknown' }];
  assert.throws(() => gates.assertInterruptionEvidence({ stopped: { state: 'interrupted', pendingEffects: [] }, before, after, requestId: 'inflight' }), { code: 'INTERRUPTION_EVIDENCE_MISSING' });
  assert.throws(() => gates.assertInterruptionEvidence({ stopped: { state: 'interrupted', pendingEffects: ['actual-verifier'] }, before, after: [{ ...after[0], scopeId: 'different' }], requestId: 'inflight' }), { code: 'INTERRUPTION_EVIDENCE_MISSING' });
  assert.equal(gates.assertInterruptionEvidence({ stopped: { state: 'interrupted', pendingEffects: ['actual-verifier'] }, before, after, requestId: 'inflight' }).unresolvedEffectsRemainExplicit, true);
});

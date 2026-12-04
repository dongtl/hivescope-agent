import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coreWorkspace } from './helpers/core-workspace.mjs';
import { runCoreValidation } from '../scripts/verify-core.mjs';
test('hierarchy_sharing_pause_merge_end_to_end', { timeout: 60000 }, async t => {
  const report = await runCoreValidation({ simulate: true, caseName: 'code', dataDir: coreWorkspace(t), taskCount: 4 });
  assert.equal(report.mode, 'simulation'); assert.equal(report.passed, true, JSON.stringify(report.failures));
  for (const check of ['hierarchy', 'versioned_sharing', 'partial_pause', 'independent_verification', 'unique_publication', 'different_files_merged', 'restart']) assert.equal(report.checks[check], true, check);
  assert.ok(report.usage.distinctWorkers >= 2); assert.equal(report.usage.providerRequests, 0);
});
test('thousand_tasks_restart_preserves_invariants', { timeout: 300000 }, async t => {
  const report = await runCoreValidation({ simulate: true, caseName: 'scale', dataDir: coreWorkspace(t), taskCount: 1000 });
  assert.equal(report.mode, 'simulation'); assert.equal(report.passed, true, JSON.stringify(report.failures));
  assert.equal(report.checks.logicalTasks, 1000); assert.equal(report.checks.completedTasks, 1000);
  assert.equal(report.checks.unique_publication, true); assert.equal(report.checks.restart, true);
  assert.equal(report.usage.providerRequests, 0);
});
test('validation without live or simulation never substitutes a fake model', async t => {
  const report = await runCoreValidation({ dataDir: coreWorkspace(t), caseName: 'data' });
  assert.equal(report.mode, 'not_run'); assert.equal(report.passed, false); assert.equal(report.usage.providerRequests, 0);
});
test('single-agent baseline performs the same final contract with one logical member', async t => {
  const report = await runCoreValidation({ simulate: true, singleAgent: true, caseName: 'code', dataDir: coreWorkspace(t) });
  assert.equal(report.passed, true, JSON.stringify(report.failures));
  assert.equal(report.usage.distinctWorkers, 1); assert.equal(report.checks.logicalTasks, 1);
  assert.equal(report.checks.one_logical_worker, true);
});

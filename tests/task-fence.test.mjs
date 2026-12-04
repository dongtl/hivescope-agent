import { test } from 'node:test';
import assert from 'node:assert/strict';
const guard = await import('../server/core/fence.mjs').catch(() => null);
const current = { executionId: 'exec-1', taskId: 'task-1', taskVersion: 2, inputDigest: 'a'.repeat(64), attemptId: 'attempt-2', ownerId: 'worker-1', leaseId: 'lease-2' };

test('stale_versions_attempts_owners_and_leases_cannot_commit', () => {
  assert.ok(guard, 'task fence must exist');
  assert.doesNotThrow(() => guard.assertCurrentFence(current, { ...current }, 200, 100));
  for (const [key, value] of Object.entries({ executionId: 'other', taskId: 'other', taskVersion: 1, inputDigest: 'b'.repeat(64), attemptId: 'old', ownerId: 'other', leaseId: 'old' })) {
    assert.throws(() => guard.assertCurrentFence(current, { ...current, [key]: value }, 200, 100), { code: 'STALE_COMMIT' });
  }
  assert.throws(() => guard.assertCurrentFence(current, { ...current, leaseId: undefined }, 200, 100), { code: 'STALE_COMMIT' });
});

test('expired_or_invalid_lease_is_not_renewed_by_submission', () => {
  assert.ok(guard, 'task fence must exist');
  assert.throws(() => guard.assertCurrentFence(current, { ...current, leaseExpiresAt: 999999 }, 100, 100), { code: 'LEASE_EXPIRED' });
  assert.throws(() => guard.assertCurrentFence(current, current, NaN, 100), { code: 'LEASE_EXPIRED' });
});

test('invalid_authoritative_identity_cannot_authorize_a_matching_bad_submission', () => {
  assert.ok(guard, 'task fence must exist');
  for (const key of ['executionId', 'taskId', 'ownerId', 'attemptId', 'leaseId', 'inputDigest']) {
    for (const value of [null, '']) {
      const malformed = { ...current, [key]: value };
      assert.throws(() => guard.assertCurrentFence(malformed, malformed, 200, 100), { code: 'STALE_COMMIT' });
    }
  }
});

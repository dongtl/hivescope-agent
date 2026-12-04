const stale = () => Object.assign(new Error('Task version, input, attempt or ownership changed'), { code: 'STALE_COMMIT' });
export function assertCurrentFence(expected, submitted, leaseExpiresAt, now) {
  const keys = ['executionId', 'taskId', 'taskVersion', 'inputDigest', 'attemptId', 'ownerId', 'leaseId'];
  if (!expected || !submitted || keys.some((key) => expected[key] === undefined || expected[key] !== submitted[key] || (key !== 'taskVersion' && (typeof expected[key] !== 'string' || !expected[key]))) || !Number.isSafeInteger(expected.taskVersion) || expected.taskVersion < 1) throw stale();
  if (!Number.isFinite(leaseExpiresAt) || !Number.isFinite(now) || leaseExpiresAt <= now) throw Object.assign(new Error('Owner lease expired'), { code: 'LEASE_EXPIRED' });
}

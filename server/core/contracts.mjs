import { createHash } from 'node:crypto';
export function fail(code, message = code) { throw Object.assign(new Error(message), { code }); }
export function required(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) fail('INVALID_COMMAND', label);
  return value;
}
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export function digest(value) { return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex'); }
export function stream(kind, id) { return `${kind}:${required(id, 'id')}`; }
export function validateCommit(c) {
  for (const key of ['scopeId', 'commandId', 'requestDigest']) required(c[key], key);
  if (!c.expected || !Array.isArray(c.events) || !Array.isArray(c.changes)) fail('INVALID_COMMAND');
  const mutated = new Set();
  for (const e of c.events) { required(e.streamId, 'streamId'); required(e.kind, 'kind'); mutated.add(e.streamId); }
  for (const change of c.changes) {
    for (const key of ['streamId', 'kind', 'id']) required(change[key], key);
    if (!Number.isInteger(change.version) || change.version < 1 || !mutated.has(change.streamId)) fail('INVALID_COMMAND');
  }
  for (const s of mutated) if (!Number.isSafeInteger(c.expected[s]) || c.expected[s] < 0) fail('INVALID_COMMAND', 'Missing expected stream head');
}

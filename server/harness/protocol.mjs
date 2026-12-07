const types = new Set(['request', 'response', 'activity', 'tool_request', 'tool_response', 'approval_request', 'approval_closed', 'question_request', 'question_closed', 'error']);
const activityKinds = new Set(['session.opened', 'session.restored', 'session.idle', 'session.interrupted', 'session.failed', 'tool.started', 'tool.finished', 'model.queued', 'model.started', 'model.finished', 'message.completed', 'native.event', 'native.child.started', 'native.child.finished']);
const identifier = (value) => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\x00-\x1f]/.test(value);
const invalid = (code, message) => Object.assign(new Error(message), { code });

/** Decode one complete JSONL packet. Operation-specific validation belongs to its handler. */
export function decodeEnvelope(line) {
  if (typeof line !== 'string') throw invalid('INVALID_ENVELOPE', 'Expected one UTF-8 JSON line');
  if (Buffer.byteLength(line, 'utf8') > 1048576) throw invalid('PACKET_TOO_LARGE', 'Bridge packet exceeds 1 MiB');
  let value;
  try { value = JSON.parse(line); } catch { throw invalid('INVALID_ENVELOPE', 'Malformed bridge JSON'); }
  if (!value || Array.isArray(value) || value.v !== 1 || !identifier(value.id) || !types.has(value.type) || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload) || Object.keys(value).some((key) => !['v', 'id', 'type', 'payload'].includes(key))) {
    throw invalid('INVALID_ENVELOPE', 'Unsupported bridge envelope');
  }
  return value;
}

/** Public activity is an allowlist, never a copy of a native notification. */
export function sanitizeActivity(value) {
  if (!value || !activityKinds.has(value.kind) || !identifier(value.requestId) || !identifier(value.sessionId) || !Number.isSafeInteger(value.localSeq) || value.localSeq < 1 || !Number.isSafeInteger(value.at) || value.at < 0) return null;
  const data = {};
  for (const key of ['tool', 'callId', 'state', 'sessionStatus', 'outcome', 'outputRef', 'nativeType', 'errorCode', 'childSessionId', 'parentSessionId', 'originSessionId', 'name']) {
    const field = value.data?.[key];
    if (identifier(field)) data[key] = field;
  }
  if (Number.isFinite(value.data?.durationMs) && value.data.durationMs >= 0) data.durationMs = value.data.durationMs;
  if (Number.isSafeInteger(value.data?.nativeSeq) && value.data.nativeSeq >= 0) data.nativeSeq = value.data.nativeSeq;
  if (value.kind === 'message.completed' && typeof value.data?.text === 'string') data.text = value.data.text.slice(0, 32768);
  return { requestId: value.requestId, sessionId: value.sessionId, localSeq: value.localSeq, kind: value.kind, at: value.at, data };
}

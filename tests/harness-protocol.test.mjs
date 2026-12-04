import { test } from 'node:test';
import assert from 'node:assert/strict';

const protocol = await import('../server/harness/protocol.mjs').catch(() => null);

test('rejects_bad_envelopes', () => {
  assert.ok(protocol, 'bridge protocol must be implemented');
  const valid = { v: 1, id: 'request-1', type: 'request', payload: { op: 'open' } };
  assert.deepEqual(protocol.decodeEnvelope(JSON.stringify(valid)), valid);
  for (const bad of ['{', JSON.stringify({ ...valid, v: 2 }), JSON.stringify({ ...valid, id: '' }), JSON.stringify({ ...valid, type: 'exec' }), JSON.stringify({ ...valid, payload: [] }), JSON.stringify({ ...valid, unexpected: true })]) {
    assert.throws(() => protocol.decodeEnvelope(bad), { code: 'INVALID_ENVELOPE' });
  }
  assert.throws(() => protocol.decodeEnvelope(' '.repeat(1048577)), { code: 'PACKET_TOO_LARGE' });
  assert.throws(() => protocol.decodeEnvelope(JSON.stringify({ ...valid, payload: { text: '蜂'.repeat(350000) } })), { code: 'PACKET_TOO_LARGE' });
});

test('redacts_private_activity', () => {
  assert.ok(protocol, 'bridge protocol must be implemented');
  const activity = protocol.sanitizeActivity({
    requestId: 'r1', sessionId: 's1', localSeq: 2, kind: 'tool.started', at: 100,
    data: { tool: 'file.read', callId: 'c1', apiKey: 'private-api-key', env: { SECRET: 'private-env' }, reasoning: 'private-thinking', args: { content: 'private-input' } },
    raw: { prompt: 'private-prompt' },
  });
  assert.deepEqual(activity, { requestId: 'r1', sessionId: 's1', localSeq: 2, kind: 'tool.started', at: 100, data: { tool: 'file.read', callId: 'c1' } });
  assert.equal(JSON.stringify(activity).includes('private-'), false);
  assert.equal(protocol.sanitizeActivity({ kind: 'reasoning.delta', data: { text: 'private' } }), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
const proxyModule = await import('../server/harness/model-proxy.mjs').catch(() => null);

test('model_request_limit_blocks_upstream_and_private_headers_are_not_reported', async () => {
  assert.ok(proxyModule, 'model budget proxy must exist');
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    received.push(req.url); for await (const chunk of req) {}
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  let limit = 0;
  const proxy = await proxyModule.createModelProxy({ upstreamBaseURL: 'http://127.0.0.1:' + upstream.address().port + '/trusted', maxRequests: 2, onLimit() { limit++; } });
  try {
    const call = (tools) => fetch(proxy.url + '/v1/messages', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': 'do-not-report' }, body: JSON.stringify({ model: 'test', tools, messages: [{ role: 'user', content: 'private-input' }] }) });
    assert.equal((await call([{ name: 'pwsh' }])).status, 403);
    assert.equal((await call([{ name: 'mcp__hive__file_read' }])).status, 200);
    assert.equal((await call([])).status, 200);
    assert.equal((await call([])).status, 429);
    assert.deepEqual(received, ['/trusted/v1/messages', '/trusted/v1/messages']);
    assert.equal(limit, 1);
    assert.equal(proxy.requests.length, 2);
    assert.equal(JSON.stringify(proxy.requests).includes('private-input'), false);
    assert.equal(JSON.stringify(proxy.requests).includes('do-not-report'), false);
  } finally { await proxy.close(); upstream.closeAllConnections(); await new Promise((done) => upstream.close(done)); }
});

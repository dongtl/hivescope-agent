import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';
import { createToolHost } from '../server/tools/host.mjs';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { modelResponse } from './helpers/model-response.mjs';

test('installed_native_profile_runs_scoped_tools_and_restores_its_history', { timeout: 90000 }, async (t) => {
  const { root, grant } = await toolWorkspace(t);
  const requests = [];
  const calls = [
    ['file_read', { path: 'source/input.txt' }],
    ['file_write', { path: 'candidate/answer.txt', content: '42', operationId: 'write-42' }],
    null,
    ['test_run', { verifierId: 'check', candidateRef: 'candidate-1', operationId: 'verify-42' }],
    null, null,
  ];
  const server = http.createServer(async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    const request = JSON.parse(data); requests.push(request);
    const next = calls[requests.length - 1];
    modelResponse(res, request, next ? [{ type: 'tool_use', id: 'call_' + requests.length, name: 'mcp__hive__' + next[0], input: next[1] }] : [{ type: 'text', text: 'native-complete' }]);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const host = createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const adapter = createDeepSeekAdapter({ dataRoot: join(root, 'sessions'), toolHost: host, config: { apiKey: 'local-native-fixture', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', turnTimeoutMs: 15000, maxTokens:16384 } });
  try {
    const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'activation-1', scopeId: 'scope-1' });
    const activities = [];
    for await (const event of adapter.sendInput({ session, requestId: 'r1', input: 'native-private-marker-first' })) activities.push(event);
    assert.equal(await readFile(join(grant.writeRoot, 'answer.txt'), 'utf8'), '42');
    for await (const event of adapter.sendInput({ session, requestId: 'r2', input: 'continue-second-turn' })) activities.push(event);
    assert.equal(activities.filter((event) => event.kind === 'tool.finished').length, 3);
    assert.ok(activities.every((event) => !JSON.stringify(event).includes('local-native-fixture')));
    await adapter.checkpoint(session);
    await adapter.resume(session);
    for await (const event of adapter.sendInput({ session, requestId: 'r3', input: 'restoration-check' })) activities.push(event);
    assert.equal(requests.length, 6);
    assert.ok(requests.every(request=>request.max_tokens===16384),"Configured native output budget reaches the provider");
    assert.ok(requests.every((request) => request.tools.length > 0 && request.tools.every((tool) => tool.name.startsWith('mcp__hive__'))), JSON.stringify([...new Set(requests.flatMap((request) => request.tools.map((tool) => tool.name)))]));
    const restored = JSON.stringify(requests.at(-1).messages);
    assert.ok(restored.includes('native-private-marker-first'));
    assert.ok(restored.includes('continue-second-turn'));
    assert.equal(activities.at(-1).data.text, 'native-complete');
  } finally {
    try { await adapter.close(); }
    finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
  }
});

test('native_inflight_tool_interrupts_and_resumes_same_persisted_session', { timeout: 90000 }, async (t) => {
  const { root, grant } = await toolWorkspace(t);
  grant.verifiers.block = { executable: process.execPath, args: [resolve('tests/fixtures/tool-workspace/block.cjs')] };
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let data = ''; for await (const chunk of req) data += chunk;
    const request = JSON.parse(data); requests.push(request);
    modelResponse(res, request, requests.length === 1 ? [{ type: 'tool_use', id: 'call_block', name: 'mcp__hive__test_run', input: { verifierId: 'block', candidateRef: 'candidate-1', operationId: 'block-native-1' } }] : [{ type: 'text', text: 'resumed-after-interruption' }]);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const host = createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const adapter = createDeepSeekAdapter({ dataRoot: join(root, 'sessions'), toolHost: host, config: { apiKey: 'local-native-fixture', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', turnTimeoutMs: 20000 } });
  try {
    const session = await adapter.openSession({ agentId: 'worker-1', activationId: 'activation-1', scopeId: 'scope-1' });
    const work = (async () => { for await (const event of adapter.sendInput({ session, requestId: 'inflight', input: 'native-interruption-history-marker' })) {} })().then(() => null, (error) => error.code);
    let started;
    for (let n = 0; n < 500 && !started; n++) {
      started = await readFile(join(grant.writeRoot, 'started.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (!started) await new Promise((done) => setTimeout(done, 10));
    }
    assert.ok(started, 'native model tool must actually start');
    const receipt = await adapter.cancel({ session, requestId: 'inflight' });
    assert.equal(receipt.state, 'interrupted');
    assert.equal(await work, 'INTERRUPTED');
    assert.throws(() => process.kill(started.pid, 0), { code: 'ESRCH' });
    assert.ok(receipt.pendingEffects.includes('block-native-1'));
    await adapter.resume(session);
    const events = [];
    for await (const event of adapter.sendInput({ session, requestId: 'continued', input: 'continue after stop' })) events.push(event);
    assert.equal(events.at(-1).data.text, 'resumed-after-interruption');
    assert.ok(JSON.stringify(requests.at(-1).messages).includes('native-interruption-history-marker'));
  } finally {
    try { await adapter.close(); }
    finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
  }
});

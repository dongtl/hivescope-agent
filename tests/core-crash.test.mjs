import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { coreWorkspace } from './helpers/core-workspace.mjs';
import { modelResponse } from './helpers/model-response.mjs';
import { Store } from '../server/store.mjs';
import { CoreStore } from '../server/core/repository.mjs';
import { Runtime } from '../server/core/runtime.mjs';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';
import { ArtifactStore } from '../server/artifacts/store.mjs';
async function until(read, ms = 35000) { const end = Date.now() + ms; while (Date.now() < end) { const value = await read(); if (value) return value; await sleep(50); } throw Error('native EOF stop evidence timeout'); }
test('forced_coordinator_exit_stops_owned_native_and_recovers_database_without_republishing', { timeout: 90000 }, async t => {
  let store, child, adapter;
  const dataDir = join(coreWorkspace(t, () => store?.close()), 'case');
  let requests = 0, blocked;
  const inflight = new Promise(resolve => { blocked = resolve; });
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const input = JSON.parse(raw); requests++;
    if (requests === 2) { blocked(); return; }
    modelResponse(res, input, [{ type: 'text', text: '42' }]);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  try {
    child = fork(resolve('tests/fixtures/core-crash-parent.mjs'), [], { env: { ...process.env, HIVE_CRASH_CONFIG: JSON.stringify({ dataDir, baseUrl }) }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    let errors = ''; child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 4000); });
    const info = await Promise.race([once(child, 'message').then(([message]) => message), once(child, 'exit').then(([code]) => { throw Error('crash fixture exited early ' + code + ': ' + errors); })]);
    await inflight;
    const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit;
    adapter = createDeepSeekAdapter({ dataRoot: join(dataDir, 'sessions'), toolHost: { describe: async () => [] }, config: { apiKey: 'local-crash-fixture', baseUrl } });
    const recordFile = join(dataDir, 'sessions', info.session.activationId, 'bridge-recovery.json');
    let lastRecord;
    const record = await until(async () => { lastRecord = await readFile(recordFile, 'utf8').then(JSON.parse).catch(() => null); const inspection = await adapter.inspectSession(info.session); return inspection.state === 'stopped' ? lastRecord : null; }).catch(error => {
      const alive = pid => { if (!pid) return null; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'ESRCH' ? false : e.code; } };
      t.diagnostic(JSON.stringify({ lastRecord, bridgeAlive: alive(lastRecord?.bridgePid), nativeAlive: alive(lastRecord?.nativePid) })); throw error;
    });
    assert.equal(record.nativeSessionId, info.session.nativeSessionId);
    assert.throws(() => process.kill(record.nativePid, 0), { code: 'ESRCH' });
    store = new Store(join(dataDir, 'hive.sqlite'));
    const repository = new CoreStore(store), runtime = new Runtime({ repository });
    const before = runtime.snapshot(info.executionId);
    const report = await runtime.reconcileExecution(info.executionId, { adapter });
    assert.deepEqual(report.restored, [info.fence.taskId]); assert.deepEqual(report.replaced, []);
    const after = runtime.snapshot(info.executionId);
    assert.equal(after.artifacts.length, 1); assert.equal(after.artifacts[0].digest, info.artifactDigest);
    assert.equal((await new ArtifactStore(dataDir).read(info.artifactDigest)).toString(), '42');
    assert.equal(after.agents[0].id, info.agentId); assert.equal(after.agents[0].sessionRef.nativeSessionId, info.session.nativeSessionId);
    assert.equal(after.tasks.find(t => t.id === info.fence.taskId).status, 'ready');
    assert.throws(() => runtime.assertFence(after, info.fence), { code: 'STALE_COMMIT' });
    const events = repository.listEvents({ streamId: 'execution:' + info.executionId, limit: 5000 });
    assert.deepEqual(events.map(e => e.seq), Array.from({ length: after.headSeq }, (_, i) => i + 1));
    assert.equal(events.filter(e => e.kind === 'artifact.published').length, 1); assert.ok(after.headSeq > before.headSeq);
    const count = after.headSeq; await runtime.reconcileExecution(info.executionId, { adapter }); assert.equal(runtime.snapshot(info.executionId).headSeq, count);
    runtime.close();
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { const exit = once(child, 'exit'); child.kill(); await exit; }
    await adapter?.close(); store?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});

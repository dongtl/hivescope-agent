import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';
test('persisted stop evidence gates cross-adapter restore without killing a recorded PID', async t => {
  const { root } = await toolWorkspace(t);
  const dataRoot = join(root, 'sessions');
  const create = () => createDeepSeekAdapter({ dataRoot, toolHost: { describe: async () => [] } }, { spawnProcess: (_p, _a, opts) => spawn(process.execPath, [resolve('tests/fixtures/session-transport.mjs'), '--resume-ok'], opts) });
  const a = create(), b = create();
  let session;
  try {
    session = await a.openSession({ agentId: 'agent-1', activationId: 'activation-1', scopeId: 'scope-1' });
    assert.equal((await a.inspectSession(session)).state, 'running');
    await assert.rejects(b.resume(session), { code: 'RECONCILE_REQUIRED' });
    await a.checkpoint(session);
    assert.equal((await a.inspectSession(session)).state, 'stopped');
    await b.resume(session); await b.checkpoint(session);
    await writeFile(join(dataRoot, 'activation-1', 'bridge-recovery.json'), JSON.stringify({ nativeSessionId: 'unrelated-session', state: 'stopped', confirmedNativeStop: true }));
    await assert.rejects(a.inspectSession(session), { code: 'RECOVERY_RECORD_MISMATCH' });
  } finally { await a.close(); await b.close(); }
});

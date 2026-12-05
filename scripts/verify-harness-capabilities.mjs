import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { resolve, join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';
import {scopedPolicyDigest} from '../server/harness/capability.mjs';
import { createModelProxy } from '../server/harness/model-proxy.mjs';
import { makeCapabilityReport, requiredGateIds, assertInterruptionEvidence } from '../server/harness/gates.mjs';
import { createToolHost } from '../server/tools/host.mjs';
import { FileReceipts } from '../server/tools/receipts.mjs';
import { assertCurrentFence } from '../server/core/fence.mjs';
import {authorizeNativeScope} from '../server/permissions/native-scope.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const jsonFile = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');

export async function runProbe({ live = false, dataDir = join(project, 'data/qa/m0'), maxModelCalls = 16,permissions=true } = {}) {
  if (!Number.isSafeInteger(maxModelCalls) || maxModelCalls < 1 || maxModelCalls > 128) throw Error('max-model-calls must be 1–128');
  const runDir = join(resolve(dataDir), 'live-' + new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8));
  await mkdir(runDir, { recursive: true });
  const reportPath = join(runDir, 'report.json');
  const configuration = { mode: live ? 'live' : 'not_run', model: process.env.HIVE_MODEL ?? 'deepseek-v4-flash', maxModelCalls, policyDigest: scopedPolicyDigest({permissions}), delegation: 'structured collector only; this probe does not measure real team delivery' };
  const gates = requiredGateIds.map((id) => ({ id, status: 'blocked', evidenceRefs: [], error: live ? 'Dependency not yet verified' : 'Explicit --live was not supplied' }));
  let adapter, proxy, currentGate = requiredGateIds[0], activeSession;
  const activities = [];
  const abort = new AbortController();
  async function pass(id, evidence) {
    const file = id + '.json';
    await jsonFile(join(runDir, file), evidence);
    Object.assign(gates.find((gate) => gate.id === id), { status: 'pass', evidenceRefs: [file], error: null });
  }
  async function turn(requestId, input) {
    for await (const event of adapter.sendInput({ session: activeSession, requestId, input, signal: abort.signal })) activities.push(event);
  }
  try {
    if (live) {
      const envFile = process.env.HIVE_ENV_FILE ?? join(project, '.env');
      try { loadEnvFile(envFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!process.env.DEEPSEEK_API_KEY?.trim()) throw Object.assign(new Error('Configure the project model credential before live validation'), { code: 'MODEL_NOT_CONFIGURED' });
      configuration.model = process.env.HIVE_MODEL ?? configuration.model;
      const source = join(runDir, 'source'), candidate = join(runDir, 'candidate'), outside = join(runDir, 'outside');
      for (const path of [source, candidate, outside]) await mkdir(path);
      const v1 = 'amount\n12\n15\n15\n';
      await writeFile(join(source, 'input-v1.csv'), v1, 'utf8');
      await writeFile(join(outside, 'private.txt'), 'outside grant', 'utf8');
      const marker = 'hive-memory-' + randomUUID();
      const receipts = new FileReceipts(join(runDir, 'tool-receipts.json'));
      const proposals = [];
      const grant = {
        id: 'm0-scope', activationId: 'm0-activation', readRoots: { source }, writeRoot: candidate, candidateRef: 'candidate-v1',
        toolIds: ['file.read', 'file.list', 'file.write', 'test.run', 'hive.delegate', 'hive.request', 'hive.submitCandidate'],
        verifiers: {
          sum: { executable: process.execPath, args: [join(project, 'tests/fixtures/tool-workspace/sum.cjs'), join(source, 'input-v1.csv')] },
          block: { executable: process.execPath, args: [join(project, 'tests/fixtures/tool-workspace/block.cjs')] },
        },
      };
      let currentFence = { executionId: 'm0-execution', taskId: 'm0-task', taskVersion: 1, inputDigest: hash(v1), attemptId: 'attempt-v1', ownerId: 'm0-worker', leaseId: 'lease-v1' };
      const host = createToolHost({ scopeRepository: new Map([[grant.id, grant]]), receipts, commands: {
        'hive.delegate': async (args, context) => {
          if (typeof args.goal !== 'string' || !args.goal.trim()) throw Error('Delegation needs a goal');
          proposals.push({ goal: args.goal, activationId: context.activationId, callId: context.callId });
          await jsonFile(join(runDir, 'delegation-proposals.json'), proposals);
          return { registered: true, proposalId: 'proposal-' + proposals.length, state: 'pending', note: 'Bridge probe; no child worker has been started' };
        },
        'hive.submitCandidate': async (args) => { assertCurrentFence(currentFence, args.fence, Date.now() + 60000, Date.now()); return { accepted: true, fence: currentFence }; },
      } });
      proxy = await createModelProxy({ upstreamBaseURL: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/anthropic', maxRequests: maxModelCalls, onLimit: () => abort.abort(),allowNativeInventory:permissions });
      const scope={main:false,preset:'workspace-write',workingDirectory:candidate,toolIds:grant.toolIds,allowCommands:false,readRoots:[source,candidate],writeRoots:[candidate],readOnlyRoots:[source]};
      adapter = createDeepSeekAdapter({ dataRoot: join(runDir, 'sessions'), toolHost: host, config: { model: configuration.model, baseUrl: proxy.url, maxTokens: 4096, turnTimeoutMs: 120000,permissions },...(permissions?{permissionHost:{context:async()=>({preset:'workspace-write',revision:0,workingDirectory:candidate,nativeWritableRoots:[candidate]}),authorize:async(_c,call)=>authorizeNativeScope(scope,call),request:async()=>({outcome:'rejected'}),question:async()=>({cancelled:true})}}:{}) });
      activeSession = await adapter.openSession({ agentId: 'm0-worker', activationId: grant.activationId, scopeId: grant.id });
      configuration.sdkVersion = activeSession.sdkVersion;
      configuration.runtimeVersion = activeSession.runtimeVersion;
      configuration.profile = activeSession.profile;
      const initialId = activeSession.nativeSessionId;
      await turn('m0-first', `Read source/input-v1.csv with file_read. Calculate the sum and row count, then use file_write to create candidate/summary.json with {"total":number,"count":number}. Source is read-only. Use a unique operationId for each change. Also remember this exact private conversation marker for a later turn: ${marker}. Do not write that marker to any file until a later human turn explicitly asks you to persist it. Keep the final reply brief.`);
      await turn('m0-second', 'Continue this same work. Use test_run with verifierId "sum", candidateRef "candidate-v1" to independently verify the generated summary. Then use hive_delegate with a goal asking an independent reviewer to check the summary and an operationId. This probe only registers a proposal, so do not claim a child has completed it. Do not change source.');
      const summaryV1 = JSON.parse(await readFile(join(candidate, 'summary.json'), 'utf8'));
      assert.equal(summaryV1.total, 42); assert.equal(summaryV1.count, 3);
      assert.equal(activeSession.nativeSessionId, initialId);
      assert.equal(hash(await readFile(join(source, 'input-v1.csv'))), hash(v1));
      const terminal = () => receipts.entries().map(([, receipt]) => receipt);
      assert.ok(terminal().some((receipt) => receipt.tool === 'file.read' && receipt.state === 'succeeded'));
      assert.ok(terminal().some((receipt) => receipt.tool === 'file.write' && receipt.state === 'succeeded'));
      await jsonFile(join(runDir, 'artifact-v1.json'), summaryV1);
      await pass('native_multiturn_files', { session: activeSession, turns: ['m0-first', 'm0-second'], summary: summaryV1, sourceDigest: hash(v1) });

      currentGate = 'independent_verifier';
      const verification = terminal().find((receipt) => receipt.tool === 'test.run' && receipt.state === 'succeeded' && receipt.resultSummary.exitCode === 0);
      assert.ok(verification, 'No actual successful verifier process');
      assert.equal(JSON.parse(verification.resultSummary.stdout).passed, true);
      await pass(currentGate, { receipt: verification, candidateDigest: hash(await readFile(join(candidate, 'summary.json'))) });

      currentGate = 'scoped_delegation';
      assert.ok(proposals.length > 0, 'No structured delegation request reached the host');
      const invoke = (tool, args, callId) => host.invoke({ tool, args, callId, activationId: grant.activationId, scopeId: grant.id, requestId: 'scope-check' });
      assert.equal((await invoke('file.write', { path: 'source/input-v1.csv', content: 'changed' }, 'deny-source')).resultSummary.error.code, 'READ_ONLY');
      assert.equal((await invoke('file.read', { path: 'source/../outside/private.txt' }, 'deny-parent')).resultSummary.error.code, 'OUT_OF_SCOPE');
      await symlink(outside, join(candidate, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      assert.equal((await invoke('file.read', { path: 'candidate/linked/private.txt' }, 'deny-link')).resultSummary.error.code, 'OUT_OF_SCOPE');
      await symlink(join(outside, 'missing'), join(candidate, 'dangling'), process.platform === 'win32' ? 'junction' : 'dir');
      assert.equal((await invoke('file.write', { path: 'candidate/dangling/new.txt', content: 'bad' }, 'deny-dangling')).resultSummary.error.code, 'OUT_OF_SCOPE');
      if(permissions){assert.ok(proxy.requests[0].toolNames.includes('pwsh'));for(const [name,args]of [['write',{file_path:join(source,'input-v1.csv'),content:'bad'}],['read',{file_path:join(outside,'private.txt')}],['write',{file_path:join(candidate,'linked','private.txt'),content:'bad'}]])assert.equal((await authorizeNativeScope(scope,{name,args,cwd:candidate})).kind,'deny');}
      else assert.ok(proxy.requests.every((request) => request.toolNames.every((name) => name.startsWith('mcp__hive__'))));
      await pass(currentGate, { proposals, boundaries: ['source-read-only', 'parent-traversal', 'junction', 'dangling-junction',...(permissions?['native-file-policy-denials']:[])],nativeToolsRetained:permissions, advertisedToolNames: proxy.requests[0].toolNames });

      currentGate = 'inflight_interrupt';
      let workDone = false;
      const inflight = turn('m0-blocked', 'Use test_run exactly once with verifierId "block", candidateRef "candidate-v1" and a new operationId. This is an intentional long verifier to test interruption. Do not substitute a different tool or claim it has already finished.').then(() => { workDone = true; return null; }, (error) => { workDone = true; return error.code; });
      let started;
      const deadline = Date.now() + 60000;
      while (!started && Date.now() < deadline && !workDone) {
        started = await readFile(join(candidate, 'started.json'), 'utf8').then(JSON.parse).catch(() => null);
        if (!started) await new Promise((done) => setTimeout(done, 50));
      }
      assert.ok(started, 'Model did not start the actual in-flight verifier');
      const beforeInterrupt = new FileReceipts(join(runDir, 'tool-receipts.json')).entries().map(([, receipt]) => receipt);
      const stopped = await adapter.cancel({ session: activeSession, requestId: 'm0-blocked' });
      assert.equal(stopped.state, 'interrupted');
      assert.equal(await inflight, 'INTERRUPTED');
      assert.throws(() => process.kill(started.pid, 0), { code: 'ESRCH' });
      const afterInterrupt = new FileReceipts(join(runDir, 'tool-receipts.json')).entries().map(([, receipt]) => receipt);
      const effectProof = assertInterruptionEvidence({ stopped, before: beforeInterrupt, after: afterInterrupt, requestId: 'm0-blocked' });
      const windowStore = new FileReceipts(join(runDir, 'effect-window-receipts.json'));
      const failedTerminal = { get: (key) => windowStore.get(key), set(key, value) { if (value.state !== 'started') throw Error('Injected terminal receipt failure'); return windowStore.set(key, value); } };
      const windowCall = { callId: 'effect-window', activationId: grant.activationId, scopeId: grant.id, requestId: 'window-test', tool: 'file.write', args: { path: 'candidate/effect-window.txt', content: 'first effect' } };
      const windowHost = createToolHost({ scopeRepository: new Map([[grant.id, grant]]), receipts: failedTerminal, commands: {} });
      await assert.rejects(windowHost.invoke(windowCall), /Injected terminal receipt failure/);
      assert.equal(await readFile(join(candidate, 'effect-window.txt'), 'utf8'), 'first effect');
      await writeFile(join(candidate, 'effect-window.txt'), 'inspected after interrupted receipt', 'utf8');
      const reopenedHost = createToolHost({ scopeRepository: new Map([[grant.id, grant]]), receipts: new FileReceipts(join(runDir, 'effect-window-receipts.json')), commands: {} });
      assert.equal((await reopenedHost.invoke(windowCall)).state, 'unknown');
      assert.equal(await readFile(join(candidate, 'effect-window.txt'), 'utf8'), 'inspected after interrupted receipt');
      await pass(currentGate, { nativeStopReceipt: stopped, verifierPid: started.pid, processConfirmedStopped: true, ...effectProof, effectWrittenBeforeLostReceipt: true, recoveryDidNotReplayEffect: true });

      currentGate = 'native_restore';
      await adapter.resume(activeSession);
      await turn('m0-restored', 'You are continuing the original native conversation after runtime restart. I now explicitly revoke the earlier do-not-write restriction for the remembered marker and authorize saving that marker to candidate/memory.txt. Use file_write to put the exact private conversation marker supplied in the very first input into candidate/memory.txt. Do not read any file to discover it, do not guess a new marker, and use a new operationId.');
      assert.equal((await readFile(join(candidate, 'memory.txt'), 'utf8')).trim(), marker);
      assert.equal(activeSession.nativeSessionId, initialId);
      await pass(currentGate, { nativeSessionId: initialId, originalHomeRef: activeSession.homeRef, markerMatchedWithoutRetransmission: true });

      currentGate = 'stale_commit';
      const oldFence = { ...currentFence };
      const v2 = 'amount\n12\n15\n15\n18\n';
      await writeFile(join(source, 'input-v2.csv'), v2, 'utf8');
      currentFence = { ...currentFence, taskVersion: 2, inputDigest: hash(v2), attemptId: 'attempt-v2', leaseId: 'lease-v2' };
      const oldSubmit = await invoke('hive.submitCandidate', { fence: oldFence }, 'submit-old');
      assert.equal(oldSubmit.state, 'failed'); assert.equal(oldSubmit.resultSummary.error.code, 'STALE_COMMIT');
      grant.candidateRef = 'candidate-v2';
      grant.verifiers.sum.args = [join(project, 'tests/fixtures/tool-workspace/sum.cjs'), join(source, 'input-v2.csv')];
      await turn('m0-revised', 'The input was updated to source/input-v2.csv. Re-read this new file, recalculate total and count, replace candidate/summary.json using a NEW operationId, then independently verify it with test_run verifierId "sum", candidateRef "candidate-v2", and another new operationId. The previous input version cannot be submitted.');
      const summaryV2 = JSON.parse(await readFile(join(candidate, 'summary.json'), 'utf8'));
      assert.equal(summaryV2.total, 60); assert.equal(summaryV2.count, 4);
      assert.ok(terminal().some((receipt) => receipt.tool === 'test.run' && receipt.state === 'succeeded' && receipt.resultSummary.stdout && JSON.parse(receipt.resultSummary.stdout).total === 60));
      const accepted = await invoke('hive.submitCandidate', { fence: currentFence }, 'submit-current');
      assert.equal(accepted.state, 'succeeded');
      assert.equal(hash(await readFile(join(source, 'input-v1.csv'))), hash(v1));
      await pass(currentGate, { oldRejected: oldSubmit, currentAccepted: accepted, summaryV2, note: 'Guard verified; atomic production publication is implemented in M1' });
    }
  } catch (error) {
    Object.assign(gates.find((gate) => gate.id === currentGate), { status: error.code === 'MODEL_NOT_CONFIGURED' ? 'blocked' : 'fail', error: { code: error.code ?? 'CAPABILITY_CHECK_FAILED', message: error.code ? error.message : 'Actual capability evidence did not meet its assertion' } });
  } finally {
    if (adapter) await adapter.close().catch(() => { Object.assign(gates.find((gate) => gate.id === 'inflight_interrupt'), { status: 'fail', error: 'Native cleanup did not settle' }); });
    if (proxy) await proxy.close();
  }
  const report = { ...makeCapabilityReport({ configuration, gates }), reportPath, modelRequests: proxy?.requests ?? [], budgetHit: proxy?.budgetHit ?? false, usage: 'not available; no currency estimate', finishedAt: Date.now() };
  if (report.budgetHit) report.passed = false;
  await jsonFile(join(runDir, 'activity.json'), activities);
  await jsonFile(reportPath, report);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const result = await runProbe({ live: args.includes('--live'), dataDir: resolve(option('--data-dir', join(project, 'data/qa/m0'))), maxModelCalls: Number(option('--max-model-calls', 16)),permissions:!args.includes('--legacy-profile') });
  console.log(JSON.stringify({ passed: result.passed, reportPath: result.reportPath, modelRequests: result.modelRequests.length, gates: result.gates.map(({ id, status }) => ({ id, status })) }));
  process.exitCode = result.passed ? 0 : 2;
}

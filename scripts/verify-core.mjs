import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../server/store.mjs';
import { Runtime, CoreStore, VerifierRegistry, createResourceGates, createExecutionHarness } from '../server/core/index.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { ArtifactStore } from '../server/artifacts/store.mjs';
import { createModelProxy } from '../server/harness/model-proxy.mjs';
import {capabilityChecker,scopedPolicyDigest} from '../server/harness/capability.mjs';
import { bytesDigest } from '../server/artifacts/store.mjs';
import { definition, sourceFiles } from '../examples/core-code-workspace/workflow.mjs';
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const human = { kind: 'human', id: 'validation-operator', scopeId: 'validation' };
async function until(fn, ms = 240000) { const end = Date.now() + ms; while (Date.now() < end) { const result = await fn(); if (result) return result; await sleep(10); } throw Error('CORE_VALIDATION_TIMEOUT'); }
function allEvents(repository, streamId) {
  const out = []; let after = 0;
  while (true) { const page = repository.listEvents({ streamId, after, limit: 5000 }); if (!page.length) return out; out.push(...page); after = page.at(-1).seq; }
}
// Fixture ingestion uses the exported transactional repository, not a hidden scenario branch in core.
async function importSource(runtime, blobs, conversationId, file, index) {
  const stored = await blobs.put(file.content), id = 'source-' + index, ref = { kind: 'attachment', id, version: 1, digest: stored.digest };
  const s = 'conversation:' + conversationId, snapshot = runtime.repository.loadConversation(conversationId), scope = runtime.repository.entity(s, 'scope', snapshot.conversation.scopeId);
  scope.readRefs.push(ref);
  runtime.repository.commit({ scopeId: 'fixture-import', commandId: id, requestDigest: stored.digest, expected: { [s]: snapshot.headSeq }, events: [{ streamId: s, kind: 'attachment.ready', actor: human, data: { attachmentId: id, name: file.name, digest: stored.digest } }], changes: [{ streamId: s, kind: 'attachment', id, version: 1, body: { id, name: file.name, digest: stored.digest, size: stored.size, materialVersion: 1, status: 'ready' } }, { streamId: s, kind: 'scope', id: scope.id, version: scope.version + 1, body: scope }], result: ref });
  return { ...ref, name: file.name };
}
function simulatedAdapter(toolHost, roleByTask, scenario, metrics) {
  return {
    async openSession(identity) { return { ...identity, adapter: 'simulation', nativeSessionId: 'simulation-' + identity.activationId }; }, async resume(ref) { return ref; }, async checkpoint(ref) { return ref; }, async cancel() { return { state: 'interrupted', pendingEffects: [] }; }, async close() {},
    async *sendInput({ session, requestId, input, signal }) {
      const parsed = JSON.parse(input), role = roleByTask.get(parsed.task.id); metrics.workers.add(session.agentId);
      const call = async (id, tool, args) => {
        const receipt = await toolHost.invoke({ scopeId: session.scopeId, activationId: session.activationId, requestId, callId: requestId + '-' + id, tool, args, signal });
        if (receipt.state !== 'succeeded') throw Object.assign(Error(receipt.resultSummary?.error?.message || 'simulation tool failed'), { code: receipt.resultSummary?.error?.code || 'SIMULATION_TOOL_FAILED' });
        return receipt.resultSummary;
      };
      yield { kind: 'model.started', data: {} };
      if (scenario.readSources !== false) for (let i = 0; i < parsed.sources.length; i++) await call('read-' + i, 'file.read', { path: parsed.sources[i].path });
      const badFirst = role === 'a' || role === 'baseline';
      for (let pass = 0; pass < (badFirst ? 2 : 1); pass++) {
        const files = scenario.simulateFiles(role, badFirst && pass === 0, parsed.task);
        for (let i = 0; i < files.length; i++) await call('write-' + pass + '-' + i, 'file.write', { path: 'candidate/' + files[i].path, content: files[i].content });
        const receipt = await call('submit-' + pass, 'hive.submitCandidate', { paths: files.map(f => f.path) });
        if (receipt.result.status !== (badFirst && pass === 0 ? 'rejected' : 'published')) throw Error('Unexpected simulation verification result: ' + receipt.result.status);
      }
      yield { kind: 'model.finished', data: {} }; yield { kind: 'message.completed', data: { text: 'Structured publication receipts returned.' } };
    },
  };
}
export const createCoreValidationRelay=options=>createModelProxy({...options,allowNativeInventory:true});
export async function runCoreValidation({ live = false, simulate = false, singleAgent = false, caseName = 'code', taskCount = 1000, dataDir = join(project, 'data/qa/core'), maxModelCalls = 48, workers = 2 } = {}) {
  if (!['code', 'data', 'scale'].includes(caseName) || (live && simulate) || ((live || singleAgent) && caseName === 'scale') || !Number.isInteger(maxModelCalls) || maxModelCalls < 1 || maxModelCalls > 128) throw Error('Invalid validation options');
  if (singleAgent) workers = 1;
  const runDir = join(resolve(dataDir), new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID().slice(0, 8)); await mkdir(runDir, { recursive: true });
  const report = { mode: live ? 'live' : simulate ? 'simulation' : 'not_run', seed: 'controlled-structural-v1', model: live ? process.env.HIVE_MODEL || 'deepseek-v4-flash' : null, configuration: { caseName, maxModelCalls, modelSlots: workers, processSlots: Math.max(2, workers), organization: 'developer-defined hierarchy, not model-discovered', nativeSdkFixtureIsLiveModel: false }, checks: {}, artifacts: [], usage: { providerRequests: 0, distinctWorkers: 0 }, failures: [], passed: false, evidenceRefs: ['events.json', 'model-requests.json'], reportPath: join(runDir, 'report.json') };
  const save = async () => { await writeFile(report.reportPath, JSON.stringify(report, null, 2) + '\n'); return report; };
  if (!live && !simulate) { report.failures.push({ code: 'NOT_RUN', message: 'Pass --live or --simulate explicitly' }); return save(); }
  let store, runtime, harness, models, gates, proxy, executionId; const events = [], metrics = { workers: new Set() }, roles = new Map();
  const startedAt = Date.now(), peak = { models: 0, tools: 0, processes: 0 };
  report.configuration.organization = singleAgent ? 'one logical worker, direct delivery, no teams delegated' : report.configuration.organization;
  report.configuration.singleAgent = singleAgent;
  report.configuration.policyDigest = scopedPolicyDigest({permissions:true});
  try {
    if (live) {
      try { loadEnvFile(process.env.HIVE_ENV_FILE || join(project, '.env')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (!process.env.DEEPSEEK_API_KEY?.trim()) throw Object.assign(Error('Model credential is not configured'), { code: 'MODEL_NOT_CONFIGURED' });
      report.model = process.env.HIVE_MODEL || 'deepseek-v4-flash';
      proxy = await createCoreValidationRelay({ upstreamBaseURL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic', maxRequests: maxModelCalls, onLimit: () => { void harness?.close().catch(() => {}); } });
    }
    store = new Store(join(runDir, 'hive.sqlite')); const repository = new CoreStore(store); runtime = new Runtime({ repository });
    const command = (kind, payload, actor = human) => runtime.command({ commandId: 'qa-' + randomUUID(), actor, kind, payload });
    models = new ModelGate(workers); gates = createResourceGates({ models, processLimit: Math.max(2, workers), toolLimit: 4 });
    const blobs = new ArtifactStore(runDir), conversationId = (await command('conversation.create', { title: 'Core validation ' + caseName })).result.conversationId;
    const sources = caseName === 'scale' ? [] : await Promise.all((await sourceFiles(caseName)).map((file, index) => importSource(runtime, blobs, conversationId, file, index)));
    const refs = sources.map(({ name, ...ref }) => ref);
    const verifiers = new VerifierRegistry();
    const scenario = caseName === 'scale' ? {
      readSources: false, contracts: { final: { verifierId: 'scale-final', completed: taskCount - 1 } }, goals: { final: 'Publish scale manifest' },
      simulateFiles: (role, _bad, task) => [{ path: role === 'final' ? 'manifest.json' : 'work/' + task.acceptance.index + '.json', content: JSON.stringify(role === 'final' ? { completed: taskCount - 1 } : { index: task.acceptance.index, value: task.acceptance.index * 2 }) }],
      verifiers: [{ id: 'scale-item', version: '1', supports: () => true, async verify({ acceptance, readFile }) { const value = JSON.parse((await readFile('work/' + acceptance.index + '.json')).toString()); return { passed: value.index === acceptance.index && value.value === acceptance.index * 2 }; } }, { id: 'scale-final', version: '1', supports: () => true, async verify({ readFile }) { const value = JSON.parse((await readFile('manifest.json')).toString()); return { passed: value.completed === taskCount - 1 }; } }],
    } : await definition(caseName, { blobs, dataDir: runDir, sourceRef: refs[sources.findIndex(s => s.name === 'input.csv')] });
    for (const verifier of scenario.verifiers) verifiers.register(verifier);
    harness = createExecutionHarness(runtime, { dataDir: runDir, models, gates, verifiers, capability:simulate?()=>({ready:true,profile:'simulation'}):capabilityChecker({dataDir:process.env.HIVE_DATA_DIR||join(project,'data'),permissions:true}),config: live ? { apiKey: process.env.DEEPSEEK_API_KEY, model: report.model, baseUrl: proxy.url, turnTimeoutMs: 180000 } : undefined, adapterFactory: simulate ? ({ toolHost }) => simulatedAdapter(toolHost, roles, scenario, metrics) : undefined, pollMs: caseName === 'scale' ? 1 : 10 });
    executionId = (await command('execution.start', { conversationId, goal: singleAgent ? scenario.goals.baseline : scenario.goals.final, inputs: refs, acceptance: scenario.contracts.final })).result.executionId;
    runtime.on('event', event => { if (event.streamId === 'execution:' + executionId) { events.push(event); if (event.kind === 'task.leased') metrics.workers.add(event.data.agentId); if (gates) { peak.models = Math.max(peak.models, models.counts().active); peak.tools = Math.max(peak.tools, gates.tools.counts().active); peak.processes = Math.max(peak.processes, gates.processes.counts().active); } } });
    events.push(...repository.listEvents({ streamId: 'execution:' + executionId }));
    const wait = (read, ms) => until(() => {
      if (proxy?.budgetHit) throw Object.assign(Error('Configured provider request cap reached'), { code: 'MODEL_BUDGET_EXHAUSTED' });
      const failed = runtime.read(executionId).tasks.find(t => ['blocked', 'unknown', 'unverified', 'awaiting_submission'].includes(t.status));
      if (failed) throw Object.assign(Error(`Task cannot continue: ${failed.id} (${failed.reason || failed.status})`), { code: 'TASK_BLOCKED' });
      return read();
    }, ms);
    const initial = runtime.snapshot(executionId), queen = initial.agents[0], parent = initial.tasks[0]; roles.set(parent.id, singleAgent ? 'baseline' : 'final');
    const control = (action, target) => command('control.' + action, { executionId, target });
    const pause = async target => { const receipt = await control('pause', target); await wait(() => runtime.read(executionId).controls.find(c => c.id === receipt.result.controlId)?.state === 'settled'); };
    if (!singleAgent) await pause({ kind: 'task', id: parent.id });
    const delegate = async (teamId, role, goal, acceptance, inputs = [], parentTaskId = parent.id) => {
      const id = (await command('task.delegate', { executionId, teamId, parentTaskId, title: goal.slice(0, 55), goal, dependencyIds: [], inputs, acceptance, capabilities: ['file.read', 'file.write', 'hive.submitCandidate'], writeHints: [] })).result.taskId; roles.set(id, role); return id;
    };
    if (singleAgent) await harness.start();
    else if (caseName === 'scale') {
      if (!Number.isInteger(taskCount) || taskCount < 2 || taskCount > 1000) throw Error('Simulation task count must be 2..1000');
      for (let index = 0; index < taskCount - 1; index++) await delegate(queen.teamId, 'item', 'Complete item ' + index, { verifierId: 'scale-item', index });
      await harness.start(); await wait(() => runtime.read(executionId).tasks.filter(t => t.id !== parent.id).every(t => t.status === 'done'), 270000);
      await control('resume', { kind: 'task', id: parent.id });
    } else {
      const makeTeam = async (name, parentId, inputs) => (await command('team.create', { executionId, parentId, name, inputs })).result;
      const aRefs = refs.filter((_, i) => sources[i].name !== 'module-b.cjs'), bRefs = refs.filter((_, i) => sources[i].name !== 'module-a.cjs');
      const a = await makeTeam('Implementation', queen.teamId, aRefs), sub = await makeTeam('Module squad', a.teamId, aRefs), b = await makeTeam('Independent branch', queen.teamId, bRefs);
      const leadTask = await delegate(a.teamId, 'lead', scenario.goals.lead, scenario.contracts.lead, aRefs); await pause({ kind: 'task', id: leadTask });
      const taskA = await delegate(sub.teamId, 'a', scenario.goals.a, scenario.contracts.a, aRefs, leadTask), taskB = await delegate(b.teamId, 'b', scenario.goals.b, scenario.contracts.b, bRefs);
      await command('team.message', { executionId, teamId: b.teamId, text: 'Private fixture note; never part of a shared material.' });
      await pause({ kind: 'team', id: sub.teamId }); await harness.start();
      await wait(() => runtime.read(executionId).tasks.find(t => t.id === taskB).status === 'done');
      report.checks.partial_pause = runtime.snapshot(executionId).tasks.find(t => t.id === taskA).status === 'paused';
      const share = async (from, to, ref) => {
        const requestId = (await command('collaboration.request', { executionId, fromTeamId: from.teamId, toTeamId: to.teamId, requestKind: 'share', message: 'Share contracted output at this exact version', evidenceRefs: [ref] })).result.requestId;
        await command('collaboration.respond', { executionId, requestId, requestVersion: 1, outcome: 'accepted' });
        await command('scope.share', { executionId, requestId, fromScopeId: from.scopeId, toScopeId: to.scopeId, refs: [ref] });
      };
      const bRef = runtime.snapshot(executionId).tasks.find(t => t.id === taskB).artifactRefs[0]; await share(b, sub, bRef);
      const lead = runtime.snapshot(executionId).agents.find(x => x.id === sub.leadId);
      report.checks.private_history_absent = !JSON.stringify(runtime.contextFor({ kind: 'agent', id: lead.id, activationId: lead.activationId, scopeId: lead.scopeId }, executionId)).includes('Private fixture note');
      await control('resume', { kind: 'team', id: sub.teamId }); await wait(() => runtime.read(executionId).tasks.find(t => t.id === taskA).status === 'done');
      await share(sub, b, runtime.snapshot(executionId).tasks.find(t => t.id === taskA).artifactRefs[0]);
      await control('resume', { kind: 'task', id: leadTask }); await wait(() => runtime.read(executionId).tasks.find(t => t.id === leadTask).status === 'done');
      await control('resume', { kind: 'task', id: parent.id });
      report.checks.hierarchy = runtime.snapshot(executionId).teams.some(t => t.parentId === a.teamId);
      report.checks.versioned_sharing = runtime.snapshot(executionId).requests.filter(r => r.status === 'accepted' && r.requestKind === 'share').length === 2;
    }
    await wait(() => runtime.read(executionId).execution.status === 'completed', caseName === 'scale' ? 270000 : 240000);
    await harness.close();
    const snapshot = runtime.snapshot(executionId), history = allEvents(repository, 'execution:' + executionId);
    if (singleAgent) report.checks.one_logical_worker = snapshot.agents.length === 1 && snapshot.tasks.length === 1 && snapshot.teams.length === 1;
    const session = snapshot.agents.find(a => a.sessionRef)?.sessionRef;
    Object.assign(report.configuration, { sdkVersion: session?.sdkVersion || null, runtimeVersion: session?.runtimeVersion || null, profile: live ? session?.profile : 'simulation-adapter' });
    const published = history.filter(e => e.kind === 'artifact.published').flatMap(e => e.data.refs.map(r => `${r.id}:${r.version}`));
    Object.assign(report.checks, { unique_publication: new Set(published).size === published.length, independent_verification: snapshot.tasks.every(t => t.status === 'done' && t.outputVerified), different_files_merged: caseName === 'scale' || snapshot.artifacts.length >= 2, logicalTasks: snapshot.tasks.length, completedTasks: snapshot.tasks.filter(t => t.status === 'done').length, no_unknown_effects: !snapshot.toolReceipts.some(r => ['started', 'unknown'].includes(r.state)) });
    report.checks.resource_limits = peak.models <= models.limit && peak.tools <= gates.tools.limit && peak.processes <= gates.processes.limit;
    report.checks.resources_released = [models, gates.tools, gates.processes].every(gate => gate.counts().active === 0 && gate.counts().queued === 0);
    for (const source of sources) if ((await blobs.read(source.digest)).length !== repository.loadConversation(conversationId).attachments.find(a => a.id === source.id).size) throw Error('SOURCE_INTEGRITY');
    report.artifacts = snapshot.artifacts.map(({ id, path, digest, version, verified }) => ({ id, path, digest, version, verified }));
    await runtime.close(); store.close(); store = new Store(join(runDir, 'hive.sqlite')); const restored = new CoreStore(store).loadExecution(executionId);
    report.checks.restart = restored.headSeq === snapshot.headSeq && JSON.stringify(restored.artifacts) === JSON.stringify(snapshot.artifacts);
    await writeFile(join(runDir, 'events.json'), JSON.stringify(history, null, 2));
    report.usage = { ...report.usage, providerRequests: proxy?.requests.length || 0, distinctWorkers: metrics.workers.size, elapsedMs: Date.now() - startedAt, peak, verificationRejections: snapshot.verifications.filter(v => v.status === 'rejected').length, taskIntervals: snapshot.tasks.map(({ id, attemptId, startedAt, finishedAt, queueMs, runMs, ownerId }) => ({ id, attemptId, startedAt, finishedAt, queueMs, runMs, ownerId })), modelIntervalsOverlap: Boolean(proxy?.requests.some((a, i, all) => all.some((b, j) => j > i && a.startedAt < b.finishedAt && b.startedAt < a.finishedAt))) };
    report.passed = Object.entries(report.checks).filter(([, value]) => typeof value === 'boolean').every(([, value]) => value) && !proxy?.budgetHit;
    if (!report.passed) report.failures.push({ code: 'CHECK_FAILED', checks: Object.entries(report.checks).filter(([, value]) => value === false).map(([key]) => key) });
  } catch (error) {
    let taskStates;
    try { taskStates = runtime.read(executionId).tasks.reduce((counts, task) => { counts[task.status] = (counts[task.status] || 0) + 1; return counts; }, {}); } catch {}
    report.failures.push({ code: error.code || 'VALIDATION_FAILED', message: error.message, taskStates });
  }
  finally {
    try { await harness?.close(); } catch (error) { report.failures.push({ code: error.code || 'CLOSE_FAILED' }); report.passed = false; }
    await Promise.resolve(runtime?.close()).catch(error => { report.failures.push({ code: error.code || 'CORE_CLOSE_FAILED' }); report.passed = false; }); gates?.close(); models?.close(); store?.close();
    report.usage.providerRequests = proxy?.requests.length || 0;
    report.usage.distinctWorkers = metrics.workers.size; report.usage.elapsedMs = Date.now() - startedAt; report.usage.peak = peak;
    await writeFile(join(runDir, 'events.json'), JSON.stringify(events, null, 2));
    await writeFile(join(runDir, 'model-requests.json'), JSON.stringify(proxy?.requests || [], null, 2)); await proxy?.close();
  }
  return save();
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), value = (flag, fallback) => args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
  const report = await runCoreValidation({ live: args.includes('--live'), simulate: args.includes('--simulate'), singleAgent: args.includes('--single-agent'), caseName: value('--case', 'code'), taskCount: Number(value('--tasks', '1000')), maxModelCalls: Number(value('--max-model-calls', '48')), workers: Number(value('--workers', '2')) });
  console.log(JSON.stringify({ mode: report.mode, passed: report.passed, usage: report.usage, failures: report.failures, reportPath: report.reportPath }, null, 2)); process.exitCode = report.passed ? 0 : 1;
}

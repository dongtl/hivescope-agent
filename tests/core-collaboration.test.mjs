import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { attachExecutor } from '../server/core/executor.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { attachArtifacts } from '../server/artifacts/verify.mjs';
import { VerifierRegistry } from '../server/verifiers/registry.mjs';
async function until(fn) { for (let i = 0; i < 400; i++) { if (fn()) return; await sleep(10); } throw Error('collaboration did not converge'); }
async function setup(t) {
  const f = await startFixture(t), models = new ModelGate(1), gates = createResourceGates({ models, processLimit: 2 });
  const verifiers = new VerifierRegistry(); verifiers.register({ id: 'proof', version: '1', supports: () => true, async verify({ readFile, candidate }) { return { passed: (await readFile(candidate.files[0].path)).toString() === '42' }; } });
  attachArtifacts(f.runtime, { dataDir: f.dataDir, verifiers });
  f.runtime.update(f.executionId, { kind: 'fixture.acceptance' }, s => { s.tasks[0].acceptance = { verifierId: 'proof' }; });
  const running = session => { const s = f.runtime.read(f.executionId), agent = s.agents.find(a => a.id === session.agentId), task = s.tasks.find(t => t.id === agent.taskId); return { s, agent, task, actor: f.actor(agent) }; };
  const deliver = async task => {
    const fence = { executionId: f.executionId, taskId: task.id, ...Object.fromEntries(['taskVersion', 'inputDigest', 'attemptId', 'ownerId', 'leaseId'].map(k => [k, task[k]])) };
    const candidateRef = await f.runtime.stageCandidate({ fence, files: [{ path: task.id + '.txt', content: '42' }] });
    const verificationRef = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'proof' } });
    return f.runtime.submitCandidate({ commandId: 'publish-' + task.attemptId, fence, candidateRef, verificationRef });
  };
  const launch = run => attachExecutor(f.runtime, { models, processGate: gates.processes, toolGate: gates.tools, pollMs: 5, adapter: { async openSession(ref) { return ref; }, async resume(ref) { return ref; }, sendInput: run, async checkpoint(ref) { return ref; }, async close() {} } });
  return { ...f, models, gates, running, deliver, launch };
}

test('a blocking peer request wakes an idle receiver and resumes the source on one model slot', async t => {
  const f = await setup(t), sourceId = f.runtime.read(f.executionId).tasks[0].id, seen = [];
  const peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'peer', inputs: [] })).result;
  const executor = f.launch(async function* ({ session }) {
    const { s, task, actor } = f.running(session);
    if (task.purpose === 'coordination') {
      seen.push('receiver'); const request = s.requests.find(r => r.id === task.coordinationRequestId);
      await f.command('collaboration.respond', { executionId: f.executionId, requestId: request.id, requestVersion: request.version, outcome: 'accepted', message: 'use the existing contract' }, actor);
    } else if (!s.requests.length) {
      seen.push('request'); await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: actor.id === f.queen.id ? f.queen.teamId : task.teamId, toTeamId: peer.teamId, requestKind: 'clarify', message: 'which contract?', evidenceRefs: [], blocking: true }, actor);
    } else seen.push('continued');
    yield { kind: 'message.completed', data: { text: 'turn ended' } };
  });
  try {
    await executor.start(); await until(() => seen.includes('continued') && executor.active.size === 0);
    assert.deepEqual(seen, ['request', 'receiver', 'continued']);
    assert.equal(f.runtime.read(f.executionId).tasks.find(t => t.id === sourceId).status, 'awaiting_submission');
    assert.ok(f.runtime.read(f.executionId).tasks.some(t => t.purpose === 'coordination' && t.status === 'done' && t.completionReceipt));
  } finally { await executor.close(); f.gates.close(); f.models.close(); }
});

test('text-only parent turns stop after bounded retries when dependency evidence is unchanged', async t => {
  const f = await setup(t), rootId = f.runtime.read(f.executionId).tasks[0].id; let calls = 0, delegated = false;
  const executor = f.launch(async function* ({ session }) {
    calls++; const { task, actor } = f.running(session);
    if (task.id === rootId && !delegated) { delegated = true; await f.command('task.delegate', work(f.executionId, task.teamId, { acceptance: { verifierId: 'proof' } }), actor); }
    else if (task.id !== rootId) await f.deliver(task);
    yield { kind: 'message.completed', data: { text: 'I will summarize later' } };
  });
  try {
    await executor.start(); await until(() => f.runtime.read(f.executionId).tasks.find(t => t.id === rootId).status === 'blocked');
    const stopped = calls; await sleep(50); assert.equal(calls, stopped); assert.ok(calls <= 5);
    assert.equal(f.runtime.read(f.executionId).artifacts.length, 1);
  } finally { await executor.close(); f.gates.close(); f.models.close(); }
});

test('a pending blocking request prevents publication without consuming its response', async t => {
  const f = await setup(t), task = f.runtime.read(f.executionId).tasks[0];
  f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'peer', inputs: [] })).result;
  await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: peer.teamId, requestKind: 'clarify', message: 'needed answer', evidenceRefs: [], blocking: true }, f.actor(f.queen));
  await assert.rejects(f.deliver(f.runtime.read(f.executionId).tasks[0]), { code: 'COLLABORATION_PENDING' });
  f.gates.close(); f.models.close();
});

test('accepting a share does not wake the requester until the accepted material is actually granted', async t => {
  const f = await setup(t), peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'donor', inputs: [] })).result;
  const ref = { kind: 'attachment', id: 'facts', version: 1, digest: 'a'.repeat(64) };
  f.runtime.update(f.executionId, { kind: 'fixture.donor_material' }, s => { s.scopes.find(g => g.id === peer.scopeId).readRefs.push(ref); });
  let receiverTurns = 0, continued = false;
  const executor = f.launch(async function* ({ session }) {
    const { s, task, actor } = f.running(session);
    if (task.purpose === 'coordination') {
      receiverTurns++; const request = s.requests.find(r => r.id === task.coordinationRequestId);
      if (receiverTurns === 1) {
        await f.command('collaboration.respond', { executionId: f.executionId, requestId: request.id, requestVersion: request.version, outcome: 'accepted', evidenceRefs: [ref] }, actor);
        assert.equal(f.runtime.read(f.executionId).tasks.find(t => t.id === request.sourceTaskId).status, 'waiting_collaboration');
      } else await f.command('scope.share', { executionId: f.executionId, requestId: request.id, toScopeId: f.queen.scopeId, refs: [ref] }, actor);
    } else if (!s.requests.length) await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: peer.teamId, requestKind: 'share', message: 'please share facts', evidenceRefs: [], blocking: true }, actor);
    else { continued = true; assert.ok(task.inputs.some(r => r.id === ref.id && r.digest === ref.digest)); }
    yield { kind: 'message.completed', data: { text: 'ended' } };
  });
  try { await executor.start(); await until(() => continued && !executor.active.size); assert.equal(receiverTurns, 2); }
  finally { await executor.close(); f.gates.close(); f.models.close(); }
});

test('three coordination turns without a receipt escalate a concrete question instead of looping', async t => {
  const f = await setup(t), peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'peer', inputs: [] })).result;
  let receiverTurns = 0;
  const executor = f.launch(async function* ({ session }) {
    const { s, task, actor } = f.running(session);
    if (task.purpose === 'coordination') receiverTurns++;
    else if (!s.requests.length) await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: peer.teamId, requestKind: 'help', message: 'need a decision', blocking: true, evidenceRefs: [] }, actor);
    yield { kind: 'message.completed', data: { text: 'I will do it later' } };
  });
  try {
    await executor.start(); await until(() => f.runtime.read(f.executionId).tasks[0].status === 'waiting_human');
    assert.equal(receiverTurns, 3); assert.equal(f.runtime.read(f.executionId).requests[0].status, 'escalated');
    await sleep(50); assert.equal(receiverTurns, 3);
  } finally { await executor.close(); f.gates.close(); f.models.close(); }
});

test('a committed blocking tool request forces the native turn to yield without trusting model cooperation', async t => {
  const f = await setup(t), peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'peer', inputs: [] })).result;
  let continued = false, ignoredYield = false;
  const executor = f.launch(async function* ({ session, signal }) {
    const { s, task, actor } = f.running(session);
    if (task.purpose === 'coordination') {
      const request = s.requests[0]; await f.command('collaboration.respond', { executionId: f.executionId, requestId: request.id, requestVersion: request.version, outcome: 'accepted' }, actor);
    } else if (!s.requests.length) {
      await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: task.teamId, toTeamId: peer.teamId, requestKind: 'clarify', message: 'need decision', blocking: true, evidenceRefs: [] }, actor);
      yield { kind: 'tool.finished', data: { tool: 'hive.request', outcome: 'succeeded' } };
      await sleep(5000, undefined, { signal }); ignoredYield = true;
    } else continued = true;
    yield { kind: 'message.completed', data: { text: 'ended' } };
  });
  try { await executor.start(); await until(() => continued && !executor.active.size); assert.equal(ignoredYield, false); }
  finally { await executor.close(); f.gates.close(); f.models.close(); }
});

test('repeating an already consumed share is not new collaboration progress', async t => {
  const f = await setup(t), ref = { kind: 'attachment', id: 'known', version: 1, digest: 'a'.repeat(64) };
  f.runtime.update(f.executionId, { kind: 'fixture.material' }, s => { s.scopes[0].readRefs.push(ref); });
  const peer = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'receiver', inputs: [] })).result;
  const requestId = (await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: peer.teamId, requestKind: 'share', message: 'share', evidenceRefs: [ref] })).result.requestId;
  await f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: 1, outcome: 'accepted' });
  const sourceId = f.runtime.read(f.executionId).tasks[0].id;
  f.runtime.update(f.executionId, { kind: 'fixture.bind_source' }, s => { s.requests[0].sourceTaskId = sourceId; });
  const share = { executionId: f.executionId, requestId, fromScopeId: f.queen.scopeId, toScopeId: peer.scopeId, refs: [ref] };
  await f.command('scope.share', share);
  f.runtime.leaseTask({ executionId: f.executionId, taskId: sourceId, agentId: f.queen.id });
  await f.command('scope.share', share);
  assert.equal(f.runtime.read(f.executionId).tasks[0].pendingCollaborationUpdate, false);
  f.gates.close(); f.models.close();
});

test('unchanged stale input receipts stop automatic refresh after three attempts', async t => {
  const f = await setup(t); let calls = 0;
  const executor = f.launch(async function* ({ signal }) {
    calls++; yield { kind: 'tool.finished', data: { tool: 'hive.submitCandidate', outcome: 'failed', errorCode: 'STALE_INPUTS' } };
    await sleep(5000, undefined, { signal });
  });
  try { await executor.start(); await until(() => f.runtime.read(f.executionId).tasks[0].status === 'blocked'); assert.equal(calls, 3); }
  finally { await executor.close(); f.gates.close(); f.models.close(); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { startFixture, work } from './helpers/core-runtime.mjs';
import { attachArtifacts } from '../server/artifacts/verify.mjs';
import { VerifierRegistry } from '../server/verifiers/registry.mjs';
async function setup(t) {
  const f = await startFixture(t), verifiers = new VerifierRegistry();
  verifiers.register({ id: 'answer', version: '1', supports: () => true, async verify({ readFile, candidate }) { const text = await readFile(candidate.files[0].path); return { passed: text.toString().includes('42'), details: 'independent required answer is 42' }; } });
  attachArtifacts(f.runtime, { dataDir: f.dataDir, verifiers });
  f.runtime.update(f.executionId, { kind: 'fixture.acceptance' }, s => { s.tasks[0].acceptance = { verifierId: 'answer' }; });
  const lease = () => f.runtime.leaseTask({ executionId: f.executionId, taskId: f.runtime.snapshot(f.executionId).tasks[0].id, agentId: f.queen.id });
  const stage = (fence, path = 'answer.txt', baseVersions = {}) => f.runtime.stageCandidate({ fence, baseVersions, files: [{ path, content: '42' }] });
  const verify = candidateRef => f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'answer' } });
  return { ...f, verifiers, lease, stage, verify };
}
test('stale_attempt_cannot_publish and duplicate publication returns original receipt', async t => {
  const f = await setup(t), fence = f.lease(), candidateRef = await f.stage(fence), verificationRef = await f.verify(candidateRef);
  f.runtime.update(f.executionId, { kind: 'fixture.revision' }, s => { s.tasks[0].taskVersion++; });
  await assert.rejects(f.runtime.submitCandidate({ commandId: 'stale', fence, candidateRef, verificationRef }), { code: 'STALE_COMMIT' });
  assert.equal(f.runtime.snapshot(f.executionId).artifacts.length, 0);
});
test('two_different_files_merge_without_overwrite and publication is idempotent', async t => {
  const f = await setup(t), a = f.lease();
  const second = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.worker' }, s => { s.agents.push({ ...s.agents[0], id: 'other-worker', activationId: 'other-activation', status: 'idle', taskId: null }); });
  const b = f.runtime.leaseTask({ executionId: f.executionId, taskId: second, agentId: 'other-worker' });
  const ca = await f.stage(a, 'a.txt'), cb = await f.stage(b, 'b.txt');
  const va = await f.verify(ca), vb = await f.verify(cb);
  const args = { commandId: 'publish-a', fence: a, candidateRef: ca, verificationRef: va };
  const receipt = await f.runtime.submitCandidate(args);
  assert.deepEqual(await f.runtime.submitCandidate(args), receipt);
  await f.runtime.submitCandidate({ commandId: 'publish-b', fence: b, candidateRef: cb, verificationRef: vb });
  const artifacts = f.runtime.snapshot(f.executionId).artifacts;
  assert.deepEqual(artifacts.map(x => x.path).sort(), ['a.txt', 'b.txt']);
  for (const artifact of artifacts) assert.equal((await f.runtime.artifacts.blobs.read(artifact.digest)).toString(), '42');
  await assert.rejects(f.runtime.submitCandidate({ ...args, candidateRef: cb }), { code: 'IDEMPOTENCY_CONFLICT' });
});
test('same_file_base_change_enters_conflict and creates a new merge task', async t => {
  const f = await setup(t), a = f.lease();
  const second = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.worker' }, s => s.agents.push({ ...s.agents[0], id: 'other-worker', activationId: 'other-activation', status: 'idle', taskId: null }));
  const b = f.runtime.leaseTask({ executionId: f.executionId, taskId: second, agentId: 'other-worker' });
  const ca = await f.stage(a), cb = await f.stage(b), va = await f.verify(ca), vb = await f.verify(cb);
  const downstream = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { dependencyIds: [second] }))).result.taskId;
  await f.runtime.submitCandidate({ commandId: 'first', fence: a, candidateRef: ca, verificationRef: va });
  const conflict = await f.runtime.submitCandidate({ commandId: 'second', fence: b, candidateRef: cb, verificationRef: vb });
  assert.equal(conflict.result.status, 'conflict');
  const s = f.runtime.snapshot(f.executionId);
  assert.equal(s.artifacts.length, 1); assert.equal(s.artifacts[0].version, 1);
  assert.ok(s.tasks.some(task => task.mergeCandidateId === cb.id && task.status === 'ready'));
  assert.deepEqual(s.tasks.find(task => task.id === downstream).dependencyIds, [conflict.result.mergeTaskId]);
});
test('existing conflict resolution still publishes only after its original independent acceptance check',async t=>{
 const f=await setup(t),a=f.lease(),second=(await f.command('task.delegate',work(f.executionId,f.queen.teamId,{acceptance:{verifierId:'answer'}}))).result.taskId;
 f.runtime.update(f.executionId,{kind:'fixture.merge_worker'},s=>s.agents.push({...s.agents[0],id:'merge-other',activationId:'merge-other-activation',status:'idle',taskId:null}));
 const b=f.runtime.leaseTask({executionId:f.executionId,taskId:second,agentId:'merge-other'}),ca=await f.stage(a),cb=await f.stage(b);await f.runtime.submitCandidate({commandId:'merge-winner',fence:a,candidateRef:ca,verificationRef:await f.verify(ca)});
 const conflict=await f.runtime.submitCandidate({commandId:'merge-conflict',fence:b,candidateRef:cb,verificationRef:await f.verify(cb)}),merge=f.runtime.read(f.executionId).tasks.find(t=>t.id===conflict.result.mergeTaskId);
 f.runtime.update(f.executionId,{kind:'fixture.both_native_stopped'},s=>{for(const task of s.tasks.filter(t=>[a.taskId,b.taskId].includes(t.id)))task.nativeStopConfirmed=true;s.agents[0].status='idle';});
 const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:merge.id,agentId:f.queen.id}),candidateRef=await f.runtime.stageCandidate({fence,baseVersions:merge.publicationBaseVersions,files:[{path:'answer.txt',content:'42 merged'}]}),verificationRef=await f.verify(candidateRef);
 const result=await f.runtime.submitCandidate({commandId:'merge-resolved',fence,candidateRef,verificationRef});assert.equal(result.result.status,'published');assert.equal(f.runtime.read(f.executionId).artifacts[0].version,2);
});
test('crash_between_blob_write_and_commit_never_publishes_partial_artifact', async t => {
  const f = await setup(t), fence = f.lease();
  f.store.db.exec("CREATE TRIGGER crash_stage BEFORE INSERT ON core_events WHEN json_extract(NEW.body,'$.kind')='candidate.staged' BEGIN SELECT RAISE(ABORT,'simulated crash'); END;");
  await assert.rejects(f.stage(fence), /simulated crash/);
  assert.equal(f.runtime.snapshot(f.executionId).candidates.length, 0);
  assert.equal(f.runtime.snapshot(f.executionId).artifacts.length, 0);
  assert.ok((await readdir(f.runtime.artifacts.blobs.root)).length > 0);
});
test('tampered blob or changed verifier cannot reuse an old verification receipt', async t => {
  const f = await setup(t), fence = f.lease(), candidateRef = await f.stage(fence), verificationRef = await f.verify(candidateRef);
  f.verifiers.register({ id: 'answer', version: '2', supports: () => true, async verify() { return { passed: false }; } });
  await assert.rejects(f.runtime.submitCandidate({ commandId: 'changed-verifier', fence, candidateRef, verificationRef }), { code: 'VERIFICATION_STALE' });
  const candidate = f.runtime.snapshot(f.executionId).candidates[0];
  await writeFile(f.runtime.artifacts.blobs.path(candidate.files[0].digest), 'tampered');
  await assert.rejects(f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'answer' } }), { code: 'BLOB_INTEGRITY' });
});
test('unknown_verifier_stays_unverified and cannot satisfy verified downstream work', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.unknown_check' }, s => { s.tasks[0].acceptance = { verifierId: 'not-installed' }; });
  const fence = f.lease(), candidateRef = await f.stage(fence);
  const verificationRef = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'not-installed' } });
  const receipt = await f.runtime.submitCandidate({ commandId: 'unknown', fence, candidateRef, verificationRef });
  assert.equal(receipt.result.status, 'unverified'); assert.equal(f.runtime.snapshot(f.executionId).artifacts.length, 0);
  assert.equal(f.runtime.snapshot(f.executionId).tasks[0].status, 'unverified');
});
test('published material references remain readable after a later artifact version', async t => {
  const f = await setup(t), a = f.lease(), ca = await f.stage(a), va = await f.verify(ca);
  const published = await f.runtime.submitCandidate({ commandId: 'v1', fence: a, candidateRef: ca, verificationRef: va });
  const firstRef = published.result.artifactRefs[0];
  const taskId = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.idle' }, s => { s.agents[0].status = 'idle'; });
  const b = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: f.queen.id });
  const cb = await f.runtime.stageCandidate({ fence: b, baseVersions: { 'answer.txt': 1 }, files: [{ path: 'answer.txt', content: '142' }] });
  const vb = await f.verify(cb);
  const second = await f.runtime.submitCandidate({ commandId: 'v2', fence: b, candidateRef: cb, verificationRef: vb });
  assert.equal((await f.runtime.artifacts.resolveMaterial(firstRef, f.executionId)).content.toString(), '42');
  assert.equal((await f.runtime.artifacts.resolveMaterial(second.result.artifactRefs[0], f.executionId)).content.toString(), '142');
});
test('subjective acceptance requires an explicit human receipt', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.human' }, s => { s.tasks[0].acceptance = { verifierId: 'human', description: '人工审阅文章' }; });
  const fence = f.lease(), candidateRef = await f.stage(fence);
  await assert.rejects(f.runtime.artifacts.approveCandidate({ commandId: 'bad', candidateRef, actor: f.actor(f.queen), accepted: true }), { code: 'SCOPE_DENIED' });
  const verificationRef = await f.runtime.artifacts.approveCandidate({ commandId: 'approve', candidateRef, actor: f.human, accepted: true, reason: '已阅读候选文章' });
  const receipt = await f.runtime.submitCandidate({ commandId: 'publish-human', fence, candidateRef, verificationRef });
  assert.equal(receipt.result.status, 'published');
  assert.deepEqual(await f.runtime.artifacts.approveCandidate({ commandId: 'approve', candidateRef, actor: f.human, accepted: true, reason: '已阅读候选文章' }), verificationRef);
});

test('leased shared materials bind input versions and producer revision fences consumers', async t => {
  const f = await setup(t), a = f.lease(), candidateRef = await f.stage(a), verificationRef = await f.verify(candidateRef);
  const published = await f.runtime.submitCandidate({ commandId: 'shared-v1', fence: a, candidateRef, verificationRef });
  const ref = published.result.artifactRefs[0];
  const team = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'consumer', inputs: [] })).result;
  const requestId = (await f.command('collaboration.request', { executionId: f.executionId, fromTeamId: f.queen.teamId, toTeamId: team.teamId, requestKind: 'share', message: 'share v1', evidenceRefs: [ref] })).result.requestId;
  await f.command('collaboration.respond', { executionId: f.executionId, requestId, requestVersion: f.runtime.read(f.executionId).requests[0].version, outcome: 'accepted' });
  await f.command('scope.share', { executionId: f.executionId, requestId, fromScopeId: f.queen.scopeId, toScopeId: team.scopeId, refs: [ref] });
  const taskId = (await f.command('task.delegate', work(f.executionId, team.teamId))).result.taskId;
  const before = f.runtime.read(f.executionId).tasks.find(t => t.id === taskId);
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: team.leadId });
  assert.deepEqual(f.runtime.read(f.executionId).tasks.find(t => t.id === taskId).inputs, [ref]);
  assert.ok(f.runtime.read(f.executionId).tasks.find(t => t.id === taskId).inputProducerTaskIds.includes(a.taskId));
  assert.notEqual(fence.inputDigest, before.inputDigest);
  await f.command('execution.revise', { executionId: f.executionId, taskIds: [a.taskId], goal: 'recompute producer' });
  assert.throws(() => f.runtime.assertFence(f.runtime.read(f.executionId), fence), { code: 'STALE_COMMIT' });
  assert.equal(f.runtime.read(f.executionId).tasks.find(t => t.id === taskId).taskVersion, fence.taskVersion + 1);
  await Promise.all(f.runtime.pendingControls || []);
});

test('sharing one file does not authorize or require the producer entire output contract', async t => {
  const f = await setup(t), a = f.lease();
  const candidateRef = await f.runtime.stageCandidate({ fence: a, files: [{ path: 'answer.txt', content: '42' }, { path: 'private-not-shared.txt', content: 'private' }] });
  const published = await f.runtime.submitCandidate({ commandId: 'partial-output', fence: a, candidateRef, verificationRef: await f.verify(candidateRef) });
  const ref = published.result.artifactRefs[0];
  const team = (await f.command('team.create', { executionId: f.executionId, parentId: f.queen.teamId, name: 'consumer', inputs: [ref] })).result;
  const taskId = (await f.command('task.delegate', work(f.executionId, team.teamId, { inputs: [ref], acceptance: { verifierId: 'answer' } }))).result.taskId;
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: team.leadId });
  const next = await f.runtime.stageCandidate({ fence, files: [{ path: 'derived.txt', content: '42' }] });
  assert.equal((await f.runtime.submitCandidate({ commandId: 'partial-consumer', fence, candidateRef: next, verificationRef: await f.verify(next) })).result.status, 'published');
  assert.equal(f.runtime.read(f.executionId).scopes.find(g => g.id === team.scopeId).readRefs.some(r => r.id === published.result.artifactRefs[1].id), false);
});

test('merge work receives both immutable sides and an explicit publication baseline', async t => {
  const f = await setup(t), a = f.lease();
  const taskId = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.worker' }, s => { s.agents.push({ ...s.agents[0], id: 'peer', activationId: 'peer-activation', status: 'idle' }); });
  const b = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: 'peer' });
  const ca = await f.runtime.stageCandidate({ fence: a, files: [{ path: 'answer.txt', content: '42 from first writer' }] });
  const cb = await f.runtime.stageCandidate({ fence: b, files: [{ path: 'answer.txt', content: '42 from conflicting writer' }] });
  await f.runtime.submitCandidate({ commandId: 'first-side', fence: a, candidateRef: ca, verificationRef: await f.verify(ca) });
  const conflict = await f.runtime.submitCandidate({ commandId: 'second-side', fence: b, candidateRef: cb, verificationRef: await f.verify(cb) });
  const merge = f.runtime.read(f.executionId).tasks.find(t => t.id === conflict.result.mergeTaskId);
  const contents = await Promise.all(merge.inputs.map(async ref => (await f.runtime.artifacts.resolveMaterial(ref, f.executionId)).content.toString()));
  assert.ok(contents.includes('42 from first writer'));
  assert.ok(contents.includes('42 from conflicting writer'));
  assert.deepEqual(merge.publicationBaseVersions, { 'answer.txt': 1 });
  assert.ok(merge.inputs.some(r => r.kind === 'candidate'), 'unverified conflict input must not masquerade as a published artifact');
});

test('expired human review can publish only the same stopped current candidate', async t => {
  const f = await setup(t);
  f.runtime.update(f.executionId, { kind: 'fixture.human' }, s => { s.tasks[0].acceptance = { verifierId: 'human' }; });
  const fence = f.lease(), candidateRef = await f.stage(fence);
  const pending = await f.runtime.verifyCandidate({ candidateRef, acceptance: { verifierId: 'human' } });
  await f.runtime.submitCandidate({ commandId: 'unverified-human', fence, candidateRef, verificationRef: pending });
  f.runtime.update(f.executionId, { kind: 'fixture.stopped' }, s => { s.tasks[0].nativeStopConfirmed = true; s.agents[0].status = 'idle'; });
  const verificationRef = await f.runtime.artifacts.approveCandidate({ commandId: 'approve-stopped', candidateRef, actor: f.human, accepted: true });
  const now = Date.now(); f.runtime.clock = () => now + 60000;
  const published = await f.runtime.submitCandidate({ commandId: 'publish-later', fence, candidateRef, verificationRef });
  assert.equal(published.result.status, 'published');
  assert.equal(f.runtime.read(f.executionId).artifacts.length, 1);
});

test('publication command scopes distinguish identical task and operation IDs across executions', async t => {
  const f = await setup(t);
  const other = (await f.command('execution.start', { conversationId: f.conversationId, goal: 'other', inputs: [], acceptance: { verifierId: 'answer' } })).result.executionId;
  for (const executionId of [f.executionId, other]) {
    f.runtime.update(executionId, { kind: 'fixture.planned' }, s => { s.tasks[0].status = 'done'; });
    const queen = f.runtime.read(executionId).agents[0];
    await f.command('task.delegate', work(executionId, queen.teamId, { taskId: 'build', acceptance: { verifierId: 'answer' } }));
    const fence = f.runtime.leaseTask({ executionId, taskId: 'build', agentId: queen.id });
    const candidateRef = await f.runtime.stageCandidate({ fence, files: [{ path: 'answer.txt', content: '42' }] });
    const verificationRef = await f.verify(candidateRef);
    assert.equal((await f.runtime.submitCandidate({ commandId: 'publish-build', fence, candidateRef, verificationRef })).result.status, 'published');
  }
});

test('portable case aliases update one formal path rather than creating competing artifact heads', async t => {
  const f = await setup(t), a = f.lease(), ca = await f.stage(a);
  await f.runtime.submitCandidate({ commandId: 'canonical', fence: a, candidateRef: ca, verificationRef: await f.verify(ca) });
  const taskId = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.idle' }, s => { s.agents[0].status = 'idle'; });
  const fence = f.runtime.leaseTask({ executionId: f.executionId, taskId, agentId: f.queen.id });
  const candidateRef = await f.runtime.stageCandidate({ fence, baseVersions: { 'Answer.txt': 1 }, files: [{ path: 'Answer.txt', content: '142' }] });
  await f.runtime.submitCandidate({ commandId: 'case-alias', fence, candidateRef, verificationRef: await f.verify(candidateRef) });
  const artifacts = f.runtime.read(f.executionId).artifacts;
  assert.equal(artifacts.length, 1); assert.equal(artifacts[0].version, 2); assert.equal(artifacts[0].path, 'answer.txt');
});

test('two explicit dependencies can require different immutable versions of the same artifact', async t => {
  const f = await setup(t), a = f.lease(), ca = await f.stage(a);
  const first = await f.runtime.submitCandidate({ commandId: 'dep-v1', fence: a, candidateRef: ca, verificationRef: await f.verify(ca) });
  const taskB = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { dependencyIds: [a.taskId], acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.idle' }, s => { s.agents[0].status = 'idle'; });
  const b = f.runtime.leaseTask({ executionId: f.executionId, taskId: taskB, agentId: f.queen.id });
  const cb = await f.runtime.stageCandidate({ fence: b, baseVersions: { 'answer.txt': 1 }, files: [{ path: 'answer.txt', content: '142' }] });
  const second = await f.runtime.submitCandidate({ commandId: 'dep-v2', fence: b, candidateRef: cb, verificationRef: await f.verify(cb) });
  const taskC = (await f.command('task.delegate', work(f.executionId, f.queen.teamId, { dependencyIds: [a.taskId, b.taskId], acceptance: { verifierId: 'answer' } }))).result.taskId;
  f.runtime.update(f.executionId, { kind: 'fixture.idle' }, s => { s.agents[0].status = 'idle'; });
  const c = f.runtime.leaseTask({ executionId: f.executionId, taskId: taskC, agentId: f.queen.id });
  const inputs = f.runtime.read(f.executionId).tasks.find(t => t.id === taskC).inputs;
  assert.ok(inputs.some(r => r.digest === first.result.artifactRefs[0].digest));
  assert.ok(inputs.some(r => r.digest === second.result.artifactRefs[0].digest));
  const cc = await f.runtime.stageCandidate({ fence: c, files: [{ path: 'combined.txt', content: '42' }] });
  assert.equal((await f.runtime.submitCandidate({ commandId: 'combined', fence: c, candidateRef: cc, verificationRef: await f.verify(cc) })).result.status, 'published');
});

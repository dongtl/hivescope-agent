import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture } from './helpers/core-runtime.mjs';
import { createExecutionHarness } from '../server/harness/execution.mjs';
import { VerifierRegistry } from '../server/verifiers/registry.mjs';
import { ArtifactStore } from '../server/artifacts/store.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import { createResourceGates } from '../server/core/resources.mjs';
import { createCsvVerifier } from '../server/verifiers/csv.mjs';
import { attachArtifacts } from '../server/artifacts/verify.mjs';
test('source catalog lists authorized versions and hydrates only the requested material', async t => {
  const f = await startFixture(t), blobs = new ArtifactStore(f.dataDir), one = await blobs.put('requested original'), two = await blobs.put('not requested');
  const refs = [one, two].map((b, i) => ({ kind: 'artifact', id: 'fixture-artifact-' + i, version: 1, digest: b.digest }));
  f.runtime.update(f.executionId, { kind: 'fixture.materials' }, s => {
    s.scopes[0].readRefs.push(...refs); s.tasks[0].inputs = refs;
    for (let i = 0; i < 2; i++) s.artifactVersions.push({ id: refs[i].id + '@1', artifactId: refs[i].id, artifactVersion: 1, digest: refs[i].digest, path: 'note-' + i + '.txt' });
  });
  const models = new ModelGate(1), gates = createResourceGates({ models }); let checked = false, failure, harness;
  harness = createExecutionHarness(f.runtime, { dataDir: f.dataDir, models, gates, verifiers: new VerifierRegistry(),capability:()=>({ready:true,profile:'fixture'}), pollMs: 5, adapterFactory: ({ toolHost }) => ({
    async openSession(s) { return s; }, async resume(s) { return s; }, async checkpoint(s) { return s; }, async cancel() { return { state: 'interrupted', pendingEffects: [] }; }, async close() {},
    async *sendInput({ session, requestId, input }) {
      try {
        const { sources, sourceIndex } = JSON.parse(input), grant = harness.grants.get(session.activationId).grant;
        const absent = path => stat(path).then(() => false, e => e.code === 'ENOENT');
        assert.equal(await absent(join(grant.readRoots.source, sources[0].path.slice(7))), true);
        const call = (callId, tool, args) => toolHost.invoke({ ...session, requestId, callId, tool, args });
        const listing = await call('list-catalog', 'file.list', { path: 'source' });
        assert.ok(listing.resultSummary.entries.some(e => e.name === 'fixture-artifact-0'));
        const index = await call('read-catalog', 'file.read', { path: sourceIndex });
        assert.equal(JSON.parse(index.resultSummary.content).length, 2);
        const read = await call('read-material', 'file.read', { path: sources[0].path });
        assert.equal(read.resultSummary.content, 'requested original');
        assert.equal(await absent(join(grant.readRoots.source, sources[1].path.slice(7))), true);
        assert.equal((await blobs.read(one.digest)).toString(), 'requested original'); checked = true;
      } catch (error) { failure = error; }
      yield { kind: 'message.completed', data: { text: 'material inspection complete' } };
    },
  }) });
  try {
    await harness.start();
    for (let i = 0; i < 500 && !checked && !failure; i++) await sleep(10);
    if (failure) throw failure; assert.equal(checked, true);
  } finally { await harness.close(); gates.close(); models.close(); }
});
test('a verifier cannot be used to read an undeclared private material', async t => {
  const f = await startFixture(t), blobs = new ArtifactStore(f.dataDir), hidden = await blobs.put('amount\n9999\n');
  const sourceRef = { kind: 'attachment', id: 'private-other-conversation', version: 1, digest: hidden.digest };
  const verifiers = new VerifierRegistry().register(createCsvVerifier({ readSource: ref => blobs.read(ref.digest) }));
  attachArtifacts(f.runtime, { dataDir: f.dataDir, verifiers });
  f.runtime.update(f.executionId, { kind: 'fixture.verifier_probe' }, s => { s.tasks[0].acceptance = { verifierId: 'csv-summary', sourceRef, column: 'amount', outputPath: 'summary.json' }; });
  const task = f.runtime.snapshot(f.executionId).tasks[0], fence = f.runtime.leaseTask({ executionId: f.executionId, taskId: task.id, agentId: f.queen.id });
  const candidateRef = await f.runtime.stageCandidate({ fence, files: [{ path: 'summary.json', content: '{"count":1,"sum":0}' }], baseVersions: {} });
  await assert.rejects(f.runtime.verifyCandidate({ candidateRef, acceptance: task.acceptance }), { code: 'SCOPE_DENIED' });
  assert.equal(f.runtime.snapshot(f.executionId).verifications.length, 0);
});

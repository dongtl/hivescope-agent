import { digest, fail, stream } from '../core/contracts.mjs';
import { newId } from '../core/organization.mjs';
import { sameRef, assertRefs } from '../core/scopes.mjs';
import { ArtifactStore, artifactPath } from './store.mjs';
import {lstat} from 'node:fs/promises';
import {projectChanges} from '../local/tree.mjs';
import { assertCurrentFence } from '../core/fence.mjs';
import { dependencyReady, inputLineageReady } from '../core/scheduler.mjs';
import { blockingRequests } from '../core/collaboration.mjs';
import {candidateDraftReady,candidateMaterials,draftDependenciesReady,grantCandidateDraft} from '../core/provisional.mjs';
import { businessComplete } from '../core/team-chat.mjs';
const manifest = c => ({ fence: c.fence, baseVersions: c.baseVersions, files: c.files,...(c.localChangeSet?{localChangeSet:c.localChangeSet}:{}) });
const humanVerifierDigest = digest({ id: 'human', version: '1' });
export function attachArtifacts(runtime, { dataDir, verifiers, blobs = new ArtifactStore(dataDir) }) {
  const update = (executionId, kind, fn, extra = {}) => runtime.update(executionId, { kind, ...extra }, fn);
  function reviewIdentity(s, c) {
    const t = s.tasks.find(t => t.id === c.fence.taskId), now = runtime.clock();
    if (!t || !t.nativeStopConfirmed || runtime.executor?.hasActive(s.execution.id, t.id) || !['unverified', 'reviewing'].includes(t.status)) fail('REVIEW_NOT_READY');
    assertCurrentFence({ executionId: s.execution.id, taskId: t.id, taskVersion: t.taskVersion, inputDigest: t.inputDigest, attemptId: t.attemptId, ownerId: t.ownerId, leaseId: t.leaseId }, c.fence, now + 1, now);
    return t;
  }
  async function candidate(ref,{signal}={}) {
    const c = runtime.read(ref.executionId).candidates.find(c => c.id === ref.id);
    if (!c || ref.digest !== c.digest || digest(manifest(c)) !== c.digest) fail('CANDIDATE_INTEGRITY');
    for (const file of c.files) { artifactPath(file.path); await blobs.verify(file.digest,{signal}); }
    return c;
  }
  const service = { blobs, verifiers,
    describeMaterial(ref, executionId) {
      if (ref.kind === 'candidate') {
        const match = /^(.*)-file-(\d+)$/.exec(ref.id), item = match && runtime.read(executionId).candidates.find(c => c.id === match[1])?.files[Number(match[2])];
        if (!item || ref.version !== 1 || item.digest !== ref.digest) fail('MATERIAL_NOT_FOUND');
        return { path: item.path, digest: item.digest, size: item.size, unverified: true,provisionalEligible:candidateDraftReady(runtime.read(executionId),ref) };
      }
      if (ref.kind === 'artifact') {
        const item = runtime.read(executionId).artifactVersions.find(v => v.artifactId === ref.id && v.artifactVersion === ref.version && v.digest === ref.digest);
        if (!item&&runtime.projects){const shared=runtime.projects.materials.forExecution(executionId,ref);return {path:shared.path,digest:shared.digest,size:shared.size};}
        if (!item) fail('MATERIAL_NOT_FOUND');
        return { path: item.path, digest: item.digest, size: item.size,workspaceDelta:item.workspaceDelta===true };
      }
      const execution = runtime.read(executionId).execution;
      const c = runtime.repository.loadConversation(execution.conversationId);
      const attachment = c.attachments.find(a => a.id === ref.id && (a.materialVersion || a.version) === ref.version && a.digest === ref.digest);
      if (!attachment&&runtime.projects){const shared=runtime.projects.materials.forExecution(executionId,ref);return {path:shared.path,digest:shared.digest,size:shared.size};}
      if (!attachment) fail('MATERIAL_NOT_FOUND');
      return { path: attachment.storageName || attachment.name, digest: ref.digest, size: attachment.size };
    },
    async resolveMaterial(ref, executionId) { const item = service.describeMaterial(ref, executionId); return { ...item, content: await blobs.read(item.digest) }; },
    async approveCandidate({ commandId, candidateRef, actor, accepted, reason = '' }) {
      if (actor?.kind !== 'human') fail('SCOPE_DENIED');
      const requestDigest = digest({ candidateRef, accepted, reason });
      const prior = runtime.repository.receipt(actor.scopeId, commandId, requestDigest); if (prior) return prior.result;
      const c = await candidate(candidateRef), snapshot = runtime.read(c.executionId);
      const late = ['unverified', 'reviewing'].includes(snapshot.tasks.find(t => t.id === c.fence.taskId)?.status);
      const task = late ? reviewIdentity(snapshot, c) : runtime.assertFence(snapshot, c.fence);
      if (task.acceptance.verifierId !== 'human' || typeof accepted !== 'boolean') fail('ACCEPTANCE_MISMATCH');
      const v = { id: newId('verification'), candidateId: c.id, candidateDigest: c.digest, inputDigest: c.fence.inputDigest, acceptanceDigest: digest(task.acceptance), verifierId: 'human', verifierVersion: '1', verifierDigest: humanVerifierDigest, status: accepted ? 'verified' : 'rejected', result: { accepted, reason, actorId: actor.id }, createdAt: runtime.clock() };
      const receipt = update(c.executionId, 'candidate.human_reviewed', (s, emit) => {
        const t = late ? reviewIdentity(s, c) : runtime.assertFence(s, c.fence);
        if (late) { t.status = 'reviewing'; t.leaseExpiresAt = runtime.clock() + 30000; }
        s.verifications.push(v); emit('candidate.human_reviewed', { candidateId: c.id, verificationId: v.id, actorId: actor.id, accepted }); return { id: v.id, executionId: c.executionId, status: v.status };
      }, { actor, commandId, requestDigest });
      return receipt.result;
    },
    async stageCandidate({ fence, baseVersions = {}, files,localChangeSet,signal }) {
      runtime.assertFence(runtime.read(fence.executionId), fence);
      const policy={...blobs.policy.policy};
      if (!Array.isArray(files) || !files.length&&!localChangeSet?.changes?.some(c=>c.action==='delete') || files.length > policy.maxCandidateFiles || !baseVersions || typeof baseVersions !== 'object') fail('INVALID_CANDIDATE');
      const paths = new Set(), staged = []; let total = 0;
      for (const file of files) {
        const path = artifactPath(file.path), normalized = path.toLowerCase();
        const fromFile=typeof file.filePath==='string';
        if (paths.has(normalized) || fromFile&&file.content!==undefined || !fromFile&&(typeof file.content !== 'string' && !Buffer.isBuffer(file.content))) fail('INVALID_CANDIDATE'); paths.add(normalized);
        const size = fromFile?(await lstat(file.filePath)).size:Buffer.byteLength(file.content),remaining=policy.maxCandidateBytes===null?Infinity:policy.maxCandidateBytes-total,maxBytes=Math.min(policy.maxArtifactFileBytes??Infinity,remaining);
        if(size>maxBytes)fail('ARTIFACT_LIMIT');
        signal?.throwIfAborted();const blob=fromFile?await blobs.importFile(file.filePath,{maxBytes:Number.isFinite(maxBytes)?maxBytes:null,signal}):await blobs.put(file.content,{maxBytes:Number.isFinite(maxBytes)?maxBytes:null,signal});total+=blob.size;
        if(!Number.isSafeInteger(total)||policy.maxCandidateBytes!==null&&total>policy.maxCandidateBytes||blob.size>maxBytes)fail('ARTIFACT_LIMIT');staged.push({path,...blob});
        if (!Number.isSafeInteger(baseVersions[path] ?? 0) || (baseVersions[path] ?? 0) < 0) fail('INVALID_BASELINE');
      }
      staged.sort((a, b) => a.path.localeCompare(b.path));
      const c = { id: newId('candidate'), executionId: fence.executionId, fence: structuredClone(fence), baseVersions: Object.fromEntries(staged.map(f => [f.path, baseVersions[f.path] ?? 0])), files: staged, createdAt: runtime.clock(), status: 'staged' };
      if(localChangeSet){
        const s=runtime.read(fence.executionId),task=s.tasks.find(t=>t.id===fence.taskId),entry=runtime.local?.index.get(localChangeSet.ref?.id);
        if(!entry||entry.connectionId!==localChangeSet.connectionId||entry.conversationId!==s.execution.conversationId||!task.inputs.some(r=>sameRef(r,localChangeSet.ref)))fail('SCOPE_DENIED');
        const original=await runtime.local.manifest(localChangeSet.ref),before=await runtime.local.inputTree(runtime,{executionId:fence.executionId,ref:localChangeSet.ref,inputs:task.inputs,signal}),after=new Map(before.files.map(f=>[f.path.toLowerCase(),f])),ownChanges=[],seen=new Set();
        for(const change of localChangeSet.changes){const path=artifactPath(change.path),key=path.toLowerCase();if(seen.has(key)||!['add','modify','delete'].includes(change.action))fail('INVALID_LOCAL_CHANGESET');seen.add(key);if(change.action==='delete'){if(!after.has(key))fail('INVALID_LOCAL_CHANGESET');after.delete(key);ownChanges.push({path,action:'delete'});}}
        for(const file of staged){if(file.path.split('/').some(p=>p.startsWith('.hivescope-')))fail('INVALID_LOCAL_CHANGESET');const prior=after.get(file.path.toLowerCase());after.set(file.path.toLowerCase(),file);if(prior?.digest!==file.digest)ownChanges.push({path:file.path,action:prior?'modify':'add'});}
        const changes=projectChanges(original,before,[...after.values()]);
        c.localChangeSet={connectionId:entry.connectionId,ref:localChangeSet.ref,inputTreeDigest:before.inputTreeDigest,ownChanges,changes};
        const delta={schema:1,connectionId:entry.connectionId,ref:localChangeSet.ref,ancestors:before.ancestors,changes:changes.map(({path,originalDigest,digest,size,acceptedBaseDigests})=>({path,originalDigest,digest,size,lineageDigests:[...new Set([...acceptedBaseDigests,digest])]}))},path='.hivescope-changes/'+c.id+'.json',blob=await blobs.put(JSON.stringify(delta),{maxBytes:32*1024**2,signal});
        c.files.push({path,...blob,workspaceDelta:true});c.baseVersions[path]=0;
      }
      c.digest = digest(manifest(c));
      update(fence.executionId, 'candidate.staged', (s, emit) => { runtime.assertFence(s, fence); s.candidates.push(c); emit('candidate.staged', { candidateId: c.id, taskId: fence.taskId, digest: c.digest, files: c.files }); });
      return { id: c.id, digest: c.digest, executionId: c.executionId };
    },
    async verifyCandidate({ candidateRef, acceptance,signal }) {
      const c = await candidate(candidateRef,{signal}), snapshot = runtime.read(c.executionId), task = runtime.assertFence(snapshot, c.fence);
      if (digest(task.acceptance) !== digest(acceptance)) fail('ACCEPTANCE_MISMATCH');
      const definition = verifiers.get(acceptance.verifierId);
      for (const sourceRef of [...(acceptance.sourceRef ? [acceptance.sourceRef] : []), ...(definition?.materialRefs?.(acceptance) || [])]) {
        assertRefs(snapshot.scopes.find(scope => scope.id === task.scopeId), [sourceRef]);
        if (!task.inputs.some(ref => sameRef(ref, sourceRef))) fail('SCOPE_DENIED', 'Verifier source must be a declared versioned task input');
      }
      const verifierDigest = acceptance.verifierId === 'human' ? humanVerifierDigest : await verifiers.fingerprint(acceptance.verifierId);
      let result = { passed: false }, status = 'unverified';
      const readFile = async path => { const f = c.files.find(f => f.path === path); if (!f) fail('CANDIDATE_FILE_NOT_FOUND'); return blobs.read(f.digest); };
      if (definition?.supports(c, acceptance)) {
        const openFile=async path=>{const f=c.files.find(f=>f.path===path);if(!f)fail('CANDIDATE_FILE_NOT_FOUND');return blobs.openStream(f.digest,{signal});};
        try { result = await definition.verify({ candidate: c, task, acceptance, readFile,openFile,signal }); status = result.passed === true ? 'verified' : 'rejected'; }
        catch (error) { result = { passed: false, error: error.code || 'VERIFIER_FAILED' }; status = 'rejected'; }
      }
      signal?.throwIfAborted();if ((acceptance.verifierId === 'human' ? humanVerifierDigest : await verifiers.fingerprint(acceptance.verifierId)) !== verifierDigest) fail('VERIFICATION_STALE');
      const v = { id: newId('verification'), candidateId: c.id, candidateDigest: c.digest, inputDigest: c.fence.inputDigest, acceptanceDigest: digest(acceptance), verifierId: acceptance.verifierId ?? null, verifierVersion: definition?.version || null, verifierDigest, status, result, createdAt: runtime.clock() };
      update(c.executionId, 'candidate.verified', (s, emit) => { runtime.assertFence(s, c.fence); s.verifications.push(v); emit('candidate.verified', { candidateId: c.id, verificationId: v.id, taskId: c.fence.taskId, status }); });
      return { id: v.id, executionId: c.executionId, status };
    },
    async submitCandidate({ commandId, fence, candidateRef, verificationRef }) {
      const actor = { kind: 'system', id: 'artifacts', scopeId: 'publication:' + JSON.stringify([fence.executionId, fence.taskId]) }, requestDigest = digest({ fence, candidateRef, verificationRef });
      const prior = runtime.repository.receipt(actor.scopeId, commandId, requestDigest); if (prior) return prior;
      const c = await candidate(candidateRef);
      if (digest(c.fence) !== digest(fence) || candidateRef.executionId !== fence.executionId || verificationRef.executionId !== fence.executionId) fail('STALE_COMMIT');
      const verifierId = runtime.read(fence.executionId).verifications.find(v => v.id === verificationRef.id)?.verifierId;
      const currentVerifier = verifierId === 'human' ? humanVerifierDigest : await verifiers.fingerprint(verifierId);
      return update(fence.executionId, 'candidate.submitted', (s, emit) => {
        const v = s.verifications.find(v => v.id === verificationRef.id), possible = s.tasks.find(t => t.id === fence.taskId);
        let task;
        if (possible?.status === 'reviewing' && v?.verifierId === 'human') {
          reviewIdentity(s, c); possible.leaseExpiresAt = runtime.clock() + 30000;
          assertCurrentFence({ executionId: s.execution.id, taskId: possible.id, taskVersion: possible.taskVersion, inputDigest: possible.inputDigest, attemptId: possible.attemptId, ownerId: possible.ownerId, leaseId: possible.leaseId }, fence, possible.leaseExpiresAt, runtime.clock()); task = possible;
        } else task = runtime.assertFence(s, fence);
        if (blockingRequests(s, task).length || task.pendingCollaborationUpdate) fail('COLLABORATION_PENDING', 'Consume the committed collaboration result in a fresh attempt before publishing');
        if (!draftDependenciesReady(s,task)) fail('DEPENDENCIES_PENDING');
        if (!inputLineageReady(s, task)) fail('STALE_INPUTS', 'The consumed producer version changed and needs a new authorized version');
        const returned = s.tasks.filter(t => task.dependencyIds.includes(t.id)).flatMap(t => t.artifactRefs || []);
        if (returned.some(ref => !task.inputs.some(input => sameRef(input, ref)))) fail('STALE_INPUTS', 'Start a fresh attempt with the completed dependency versions before publication');
        if (!v || v.candidateDigest !== c.digest || v.candidateId !== c.id || v.inputDigest !== fence.inputDigest || v.acceptanceDigest !== digest(task.acceptance) || v.verifierDigest !== currentVerifier) fail('VERIFICATION_STALE');
        const stored = s.candidates.find(x => x.id === c.id);
        if(task.provisionalInputs?.length&&!task.mergeCandidateId){grantCandidateDraft(s,c);stored.status='unverified';stored.unverifiedReason='PROVISIONAL_INPUTS';task.outputVerified=false;task.status='unverified';emit('candidate.unpublished',{taskId:task.id,candidateId:c.id,status:'unverified',reason:'PROVISIONAL_INPUTS',verificationId:v.id});return {status:'unverified',candidateRef,reason:'PROVISIONAL_INPUTS',draftInputs:candidateMaterials(c),verification:v.result};}
        if (v.status !== 'verified') {
          stored.status = v.status; task.outputVerified = false;grantCandidateDraft(s,c);
          if (v.status === 'rejected') { task.rejectionCount = (task.rejectionCount || 0) + 1; task.lastRejectedDigest = c.digest; task.status = task.status === 'reviewing' || task.rejectionCount >= 3 ? 'blocked' : 'running'; }
          else task.status = v.status;
          emit('candidate.unpublished', { taskId: task.id, candidateId: c.id, status: v.status }); return { status: v.status, candidateRef,draftInputs:candidateMaterials(c),verification: v.result };
        }
        const conflicts = c.files.filter(f => (s.artifacts.find(a => a.path.toLowerCase() === f.path.toLowerCase())?.version || 0) !== c.baseVersions[f.path]);
        if (conflicts.length) {
          stored.status = 'conflict'; task.status = 'conflict';
          const winners = conflicts.map(file => s.artifacts.find(a => a.path.toLowerCase() === file.path.toLowerCase()));
          const refs = [...winners.map(a => ({ kind: 'artifact', id: a.id, version: a.version, digest: a.digest })), ...c.files.map((file, index) => ({ kind: 'candidate', id: c.id + '-file-' + index, version: 1, digest: file.digest }))];
          const scope = s.scopes.find(scope => scope.id === task.scopeId);
          for (const ref of refs) if (!scope.readRefs.some(r => sameRef(r, ref))) scope.readRefs.push(ref);
          const publicationBaseVersions = Object.fromEntries(c.files.map(file => [file.path, s.artifacts.find(a => a.path.toLowerCase() === file.path.toLowerCase())?.version || 0]));
          const merge = { ...task, id: newId('task'), taskVersion: 1, version: undefined, title: '解决交付冲突：' + task.title, goal: task.goal + '\nResolve changed baselines before resubmitting: ' + conflicts.map(f => f.path).join(', ') + '. Read both the published artifact and unverified candidate inputs; reconcile both changes.', inputs: [...task.inputs, ...refs], publicationBaseVersions, rejectionCount: 0, outputVerified: false, artifactRefs: [], dependencyIds: [], ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, status: 'ready', mergeCandidateId: c.id, provisionalInputs:refs.filter(ref=>ref.kind==='candidate'),createdAt: runtime.clock() };
          delete merge.version; delete merge.preferredAgentId;
          merge.inputDigest = digest({ goal: merge.goal, inputs: merge.inputs, acceptance: merge.acceptance, conflicts: conflicts.map(f => ({ path: f.path, version: s.artifacts.find(a => a.path.toLowerCase() === f.path.toLowerCase())?.version || 0 })) });
          s.tasks.push(merge);
          emit('scope.conflict_inputs', { taskId: merge.id, scopeId: scope.id, refs, publicationBaseVersions });
          task.successorTaskId = merge.id;
          for (const dependent of s.tasks) if (dependent.id !== merge.id && dependent.dependencyIds.includes(task.id)) {
            dependent.dependencyIds = dependent.dependencyIds.map(id => id === task.id ? merge.id : id);
            dependent.taskVersion++; dependent.inputDigest = digest({ previous: dependent.inputDigest, dependencies: dependent.dependencyIds });
          }
          emit('candidate.conflict', { candidateId: c.id, taskId: task.id, mergeTaskId: merge.id, paths: conflicts.map(f => f.path) }); return { status: 'conflict', mergeTaskId: merge.id };
        }
        const refs = [], scope = s.scopes.find(scope => scope.id === task.scopeId);
        for (const file of c.files) {
          let artifact = s.artifacts.find(a => a.path.toLowerCase() === file.path.toLowerCase());
          if (!artifact) { artifact = { id: newId('artifact'), path: file.path }; s.artifacts.push(artifact); }
          Object.assign(artifact, { digest: file.digest, size: file.size,workspaceDelta:file.workspaceDelta===true, candidateId: c.id, taskId: task.id, inputDigest: fence.inputDigest, verified: true, status: 'published', verificationId: v.id, publishedAt: runtime.clock() });
          const ref = { kind: 'artifact', id: artifact.id, version: (artifact.version || 0) + 1, digest: artifact.digest };
          s.artifactVersions.push({ ...artifact, id: `${artifact.id}@${ref.version}`, artifactId: artifact.id, artifactVersion: ref.version });
          refs.push(ref); if (!scope.readRefs.some(r => sameRef(r, ref))) scope.readRefs.push(ref);
        }
        stored.status = 'published'; task.status = 'done'; task.outputVerified = true; task.artifactRefs = refs;
        task.finishedAt = runtime.clock(); task.runMs = Math.max(0, task.finishedAt - task.startedAt);
        const parent = s.tasks.find(t => t.id === task.parentTaskId);
        if (parent) {
          const parentScope = s.scopes.find(scope => scope.id === parent.scopeId);
          for (const ref of refs) if (!parentScope.readRefs.some(r => sameRef(r, ref))) parentScope.readRefs.push(ref);
          emit('scope.delivery_returned', { taskId: task.id, parentTaskId: parent.id, fromScopeId: task.scopeId, toScopeId: parent.scopeId, refs });
        }
        if (businessComplete(s)) { s.execution.status = 'completed'; s.execution.finishedAt = runtime.clock(); emit('execution.completed', { executionId: s.execution.id }); }
        emit('artifact.published', { candidateId: c.id, taskId: task.id, refs, files: c.files });
        return { status: 'published', artifactRefs: refs };
      }, { actor, commandId, requestDigest });
    },
    candidate,
  };
  runtime.artifacts = service;
  for (const name of ['stageCandidate', 'verifyCandidate']) runtime[name] = args => service[name](args);
  runtime.submitCandidate=async args=>{const receipt=await service.submitCandidate(args);if(receipt.result?.status==='published'){const c=await candidate(args.candidateRef);if(c.localChangeSet&&runtime.local?.get(runtime.read(c.executionId).execution.conversationId,c.localChangeSet.connectionId).autoApply){try{const localApply=await runtime.local.applyPublishedCandidate(runtime,c,'auto-'+c.id);return {...receipt,result:{...receipt.result,localApply}};}catch(error){return {...receipt,result:{...receipt.result,localApply:{status:'blocked',code:error.code||'LOCAL_APPLY_FAILED',message:error.message}}};}}}return receipt;};
  return service;
}

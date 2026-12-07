import {taskUncertainEffects,requireEffectEvidence,auditTaskEffect,explicitTaskHolds,requiresTaskRevision,revisionRequiredReason} from './effects.mjs';
import { digest, fail } from './contracts.mjs';
import { authenticate, authority, descendant, newId } from './organization.mjs';
import { validateRefs, assertRefs } from './scopes.mjs';
import {candidateDraftReady,candidateProducer,validateProvisionalInputs} from './provisional.mjs';
import {sameRef} from './scopes.mjs';
import { businessComplete, settledBusinessStatus } from './team-chat.mjs';
const system = { kind: 'system', id: 'control', scopeId: 'system' };
export function selectedTasks(snapshot, target) {
  if (!target || !['execution', 'team', 'task', 'tasks'].includes(target.kind)) fail('INVALID_TARGET');
  if (target.kind === 'execution') { if (target.id !== snapshot.execution.id) fail('INVALID_TARGET'); return snapshot.tasks; }
  if (target.kind === 'team') { if (!snapshot.teams.some(t => t.id === target.id)) fail('TEAM_NOT_FOUND'); return snapshot.tasks.filter(t => descendant(snapshot.teams, t.teamId, target.id)); }
  const ids = new Set(target.kind === 'tasks' ? target.ids : [target.id]);
  if ([...ids].some(id => !snapshot.tasks.some(t => t.id === id))) fail('TASK_NOT_FOUND');
  if(target.exact!==undefined&&(typeof target.exact!=='boolean'||!['task','tasks'].includes(target.kind)))fail('INVALID_TARGET');
  if(target.exact===true)return snapshot.tasks.filter(t=>ids.has(t.id));
  let changed = true;
  while (changed) { changed = false; for (const task of snapshot.tasks) if (ids.has(task.parentTaskId) && !ids.has(task.id)) { ids.add(task.id); changed = true; } }
  return snapshot.tasks.filter(t => ids.has(t.id));
}
export function revisionTaskIds(snapshot, payload) {
  const business=snapshot.tasks.filter(t=>!['team_chat','coordination','project_coordination'].includes(t.purpose));
  if(payload.taskIds){if(!Array.isArray(payload.taskIds)||!payload.taskIds.length||payload.taskIds.some(id=>!business.some(t=>t.id===id)))fail('INVALID_TARGET');return [...new Set(payload.taskIds)];}
  if(payload.inputs&&!payload.goal&&!payload.acceptance){const changed=business.filter(t=>t.inputs.some(r=>payload.inputs.some(n=>n.kind===r.kind&&n.id===r.id&&(n.version!==r.version||n.digest!==r.digest))));if(changed.length)return changed.map(t=>t.id);}
  const roots=business.filter(t=>!t.parentTaskId||!business.some(parent=>parent.id===t.parentTaskId));
  if(roots.length!==1)fail('AMBIGUOUS_TASK','请指定要修改的业务任务；独立分支不会一起重置。');return [roots[0].id];
}
function checkAuthority(snapshot, actor, tasks) { const agent = authenticate(snapshot, actor); for (const task of tasks) authority(snapshot, agent, task.teamId); }
function track(runtime, promise) {
  runtime.pendingControls ??= new Set(); runtime.pendingControls.add(promise);
  void promise.catch(error => { runtime.lastControlError = error; }).finally(() => runtime.pendingControls.delete(promise));
}
async function settle(runtime, executionId, controlId) {
  const original = runtime.snapshot(executionId).controls.find(c => c.id === controlId);
  let receipts = [];
  try { receipts = await runtime.executor?.cancelTasks(executionId, original.taskIds) || []; }
  catch { receipts = []; }
  runtime.update(executionId, { kind: 'control.settled' }, (s, emit) => {
    const c = s.controls.find(c => c.id === controlId); if (!c || !['requested', 'quiescing'].includes(c.state)) return;
    let unknown = false;
    for (const id of c.taskIds) {
      const task = s.tasks.find(t => t.id === id), receipt = receipts.find(r => r.taskId === id);
      const effects = s.toolReceipts.filter(r => r.requestId === task.attemptId && ['started', 'unknown'].includes(r.state)).map(r => r.callId);
      const uncertain = effects.length || runtime.executor?.hasQuarantined(executionId, id) || (c.runningTaskIds.includes(id) && (!receipt || receipt.state === 'unknown' || receipt.pendingEffects?.length));
      if (uncertain) { unknown = true; task.status = 'unknown'; task.pendingEffects = [...new Set([...effects, ...(receipt?.pendingEffects || task.pendingEffects || [])])]; task.nativeStopConfirmed = task.nativeStopConfirmed === true || Boolean(receipt && receipt.state !== 'unknown' && !runtime.executor?.hasQuarantined(executionId, id)); continue; }
      task.nativeStopConfirmed = true;
      if (c.action === 'revise') { task.holds = (task.holds || []).filter(id => id !== c.id); task.held = Boolean(task.holds.length); task.status = task.held ? 'paused' : task.dependencyIds.length ? 'waiting_dependencies' : 'ready'; }
      else task.status = c.action === 'cancel' ? 'cancelled' : 'paused';
    }
    c.state = unknown ? 'unknown' : 'settled'; c.receipts = receipts; c.settledAt = runtime.clock();
    if (c.target.kind === 'execution') s.execution.status = unknown ? 'needs_attention' : c.action === 'cancel' ? 'cancelled' : c.action === 'revise' ? 'running' : 'paused';
    emit('control.settled', { controlId, target: c.target, action: c.action, state: c.state, receipts });
  });
}
export async function requestControl(runtime, { executionId, target, action, commandId, actor = system, requestDigest: suppliedDigest }) {
  if (!['pause', 'resume', 'cancel'].includes(action)) fail('INVALID_CONTROL');
  const payload = { executionId, target, action }, requestDigest = suppliedDigest || digest({ actor, kind: 'control.' + action, payload });
  const prior = runtime.repository.receipt(actor.scopeId, commandId, requestDigest); if (prior) return prior;
  const controlId = newId('control');
  const receipt = runtime.update(executionId, { actor, commandId, requestDigest, kind: 'control.' + action, payload }, (s, emit) => {
    const selected = selectedTasks(s, target); checkAuthority(s, actor, selected);
    if (action === 'resume') {
      if(runtime.projects)runtime.projects.assertActive(runtime.projects.projectFor('execution',executionId));
      if(selected.some(requiresTaskRevision))fail('REVISION_REQUIRED',revisionRequiredReason);
      if(selected.some(t=>t.contextRevoked))fail('CONTEXT_REVOKED','Revise withdrawn project inputs before resuming');
      if (selected.some(t => t.status === 'unknown' || (t.pendingEffects?.length && !t.effectsReconciled))) fail('RECONCILE_REQUIRED');
      if (s.controls.some(c => ['requested', 'quiescing'].includes(c.state) && c.taskIds.some(id => selected.some(t => t.id === id)))) fail('CONTROL_PENDING');
      const matching = s.controls.filter(c => ['pause', 'cancel'].includes(c.action) && JSON.stringify(c.target) === JSON.stringify(target)).map(c => c.id);
      for (const task of selected) {
        if (task.status === 'cancelled') continue;
        task.holds = (task.holds || []).filter(id => !matching.includes(id)); task.held = Boolean(task.holds.length);
        if (!task.held && ['paused', 'blocked', 'awaiting_submission'].includes(task.status)) task.status = task.resumeStatus === 'waiting_human' ? 'waiting_human' : task.dependencyIds.length ? 'waiting_dependencies' : 'ready';
      }
      for (const team of s.teams) { team.holds = (team.holds || []).filter(id => !matching.includes(id)); if (!team.holds.length && team.status === 'paused') team.status = 'active'; }
      if (target.kind === 'execution') s.execution.status = settledBusinessStatus(s)||'running';
      s.controls.push({ id: controlId, target, action, state: 'settled', taskIds: selected.map(t => t.id), createdAt: runtime.clock() });
      emit('control.resumed', { controlId, target, taskIds: selected.map(t => t.id) }); return { controlId, state: 'settled' };
    }
    const tasks = selected.filter(t => !['done', 'cancelled'].includes(t.status));
    if (s.controls.some(c => ['requested', 'quiescing'].includes(c.state) && c.taskIds.some(id => tasks.some(t => t.id === id)))) fail('CONTROL_PENDING');
    const runningTaskIds = tasks.filter(t => ['running', 'queued', 'quiescing', 'unknown'].includes(t.status)).map(t => t.id);
    for (const task of tasks) {
      task.resumeStatus = task.status; task.holds = [...new Set([...(task.holds || []), controlId])]; task.held = true;
      task.leaseId = null; task.leaseExpiresAt = 0; task.status = runningTaskIds.includes(task.id) ? 'quiescing' : action === 'cancel' ? 'cancelled' : 'paused';
      const agent = s.agents.find(a => a.id === task.ownerId || a.id === task.queuedAgentId); if (agent && ['working', 'queued'].includes(agent.status)) agent.status = 'quiescing';
    }
    if (target.kind === 'team' || target.kind === 'execution') for (const team of s.teams.filter(t => target.kind === 'execution' || descendant(s.teams, t.id, target.id))) { team.holds = [...(team.holds || []), controlId]; team.status = 'paused'; }
    if (target.kind === 'execution') s.execution.status = 'quiescing';
    const state = runningTaskIds.length ? 'quiescing' : 'requested';
    s.controls.push({ id: controlId, target, action, state, taskIds: tasks.map(t => t.id), runningTaskIds, createdAt: runtime.clock() });
    emit('control.requested', { controlId, target, action, state, taskIds: tasks.map(t => t.id) }); return { controlId, state };
  });
  track(runtime, Promise.resolve().then(() => settle(runtime, executionId, controlId)));
  return receipt;
}
export async function reviseExecution(runtime, { commandId, actor = system, payload }) {
  const requestDigest = digest({ actor, kind: 'execution.revise', payload }), prior = runtime.repository.receipt(actor.scopeId, commandId, requestDigest); if (prior) return prior;
  const controlId = newId('control');
  const receipt = runtime.update(payload.executionId, { actor, commandId, kind: 'execution.revise', payload, requestDigest }, (s, emit) => {
    const direct = new Set(revisionTaskIds(s,payload));
    if (!direct.size || [...direct].some(id => !s.tasks.some(t => t.id === id))) fail('INVALID_TARGET');
    const affected = new Set(direct); let changed = true;
    while (changed) {
      changed = false;
      for (const task of s.tasks.filter(t=>!['team_chat','coordination','project_coordination'].includes(t.purpose))) {
        const producers = task.inputs.filter(r => r.kind === 'artifact').map(ref => s.artifactVersions.find(v => v.artifactId === ref.id && v.artifactVersion === ref.version && v.digest === ref.digest)?.taskId);
        if (!affected.has(task.id) && [...task.dependencyIds, ...producers,...(task.inputProducerTaskIds||[]),...(task.provisionalInputs||[]).map(ref=>candidateProducer(s,ref)?.producer.id)].some(id => affected.has(id))) { affected.add(task.id); changed = true; }
      }
    }
    const tasks = s.tasks.filter(t => affected.has(t.id)); checkAuthority(s, actor, tasks);
    if (tasks.some(t => t.status === 'unknown' || (t.pendingEffects?.length && !t.effectsReconciled) || (!runtime.executor?.hasActive(payload.executionId, t.id) && s.toolReceipts.some(r => r.requestId === t.attemptId && ['started', 'unknown'].includes(r.state))))) fail('RECONCILE_REQUIRED');
    if (payload.inputs) validateRefs(payload.inputs);
      if(runtime.projects)runtime.projects.assertActive(runtime.projects.projectFor('execution',payload.executionId));
    if (actor.kind === 'agent' && payload.inputs) assertRefs(s.scopes.find(scope => scope.id === actor.scopeId), payload.inputs);
    if(runtime.projects&&payload.inputs){
      const projectId=runtime.projects.projectFor('execution',payload.executionId),own=runtime.repository.loadConversation(s.execution.conversationId).attachments;
      for(const ref of payload.inputs){
        if(own.some(a=>a.id===ref.id&&a.digest===ref.digest&&(a.materialVersion||1)===ref.version)){if(runtime.local&&!runtime.local.readable(ref.id))fail('LOCAL_CONNECTION_REVOKED');continue;}
        if(ref.kind==='candidate'&&candidateDraftReady(s,ref))continue;
        if(ref.kind==='artifact'&&s.artifactVersions.some(v=>v.artifactId===ref.id&&v.artifactVersion===ref.version&&v.digest===ref.digest&&v.verified))continue;
        const old=(s.execution.projectInputGrants||[]).find(g=>g.ref.kind===ref.kind&&g.ref.id===ref.id&&g.ref.version===ref.version&&g.ref.digest===ref.digest),team=s.teams.find(t=>t.id===tasks[0].teamId),principal={scopeId:old?.scopeId||tasks[0].scopeId,teamId:old?.teamId||team?.projectTeamId,conversationId:s.execution.conversationId};
        const m=runtime.projects.materials.resolve(projectId,ref,principal);s.execution.projectInputGrants=(s.execution.projectInputGrants||[]).filter(g=>!(g.ref.kind===ref.kind&&g.ref.id===ref.id&&g.ref.version===ref.version&&g.ref.digest===ref.digest));s.execution.projectInputGrants.push({ref,materialId:m.id,grantVersion:m.grantVersion,...principal});
      }
    }

    const runningTaskIds = tasks.filter(t => ['running', 'queued', 'quiescing'].includes(t.status) || (t.attemptId && t.nativeStopConfirmed === false)).map(t => t.id);
    for (const task of tasks) {
      if(task.contextRevoked&&!payload.inputs&&task.inputs.some(ref=>(s.execution.projectInputGrants||[]).some(g=>g.ref.kind===ref.kind&&g.ref.id===ref.id&&g.ref.version===ref.version)))fail('CONTEXT_REVOKED','An explicit replacement input set is required');
        const contextHold=task.contextControlId;task.holds=(task.holds||[]).filter(id=>id!==contextHold&&!id.startsWith('project-context:'));task.contextRevoked=false;task.contextControlId=null;
        task.taskVersion++; task.leaseId = null; task.leaseExpiresAt = 0;
      if (direct.has(task.id)) { if (payload.goal) task.goal = payload.goal; if (payload.inputs) task.inputs = structuredClone(payload.inputs); if (payload.acceptance) task.acceptance = structuredClone(payload.acceptance); }
      if(direct.has(task.id)&&(payload.inputs||payload.provisionalInputs!==undefined)){const provisional=payload.provisionalInputs??task.provisionalInputs?.filter(ref=>task.inputs.some(input=>sameRef(input,ref)));validateProvisionalInputs(task.inputs,provisional);if(provisional!==undefined)task.provisionalInputs=provisional.map(({kind,id,version,digest})=>({kind,id,version,digest}));}
      task.inputDigest = digest({ goal: task.goal, inputs: task.inputs, acceptance: task.acceptance,provisionalInputs:task.provisionalInputs,revision: commandId, dependencyIds: task.dependencyIds });
      task.outputVerified = false; task.artifactRefs = []; task.holds = [...(task.holds || []), controlId]; task.held = true; task.status = runningTaskIds.includes(task.id) ? 'quiescing' : 'paused';
      const scope = s.scopes.find(x => x.id === task.scopeId);
        if(runtime.projects){const keep=ref=>{const g=(s.execution.projectInputGrants||[]).find(g=>g.ref.kind===ref.kind&&g.ref.id===ref.id&&g.ref.version===ref.version&&g.ref.digest===ref.digest);if(!g)return true;try{runtime.projects.materials.resolve(runtime.projects.projectFor('execution',payload.executionId),ref,{...g,materialId:g.materialId,grantVersion:g.grantVersion});return true;}catch{return false;}};scope.readRefs=scope.readRefs.filter(keep);scope.sharedRefs=(scope.sharedRefs||[]).filter(keep);for(const ref of task.inputs)if(!keep(ref))fail('SCOPE_DENIED','Replacement input has no current grant');}
        for (const ref of task.inputs) if (!scope.readRefs.some(r => r.kind === ref.kind && r.id === ref.id && r.version === ref.version && r.digest === ref.digest)) scope.readRefs.push(ref);
      for (const artifact of s.artifacts.filter(a => a.taskId === task.id)) { artifact.verified = false; artifact.status = 'superseded'; }
      for (const c of s.candidates.filter(c => c.fence.taskId === task.id && c.status !== 'published')) c.status = 'superseded';
      const agent = s.agents.find(a => a.id === task.ownerId); if (agent && runningTaskIds.includes(task.id)) agent.status = 'quiescing';
    }
    if(runtime.projects)s.execution.projectInputGrants=(s.execution.projectInputGrants||[]).filter(g=>s.tasks.some(t=>t.inputs.some(r=>r.kind===g.ref.kind&&r.id===g.ref.id&&r.version===g.ref.version&&r.digest===g.ref.digest)));
    s.execution.status = 'running';
    s.controls.push({ id: controlId, target: { kind: 'tasks', ids: [...affected] }, action: 'revise', state: runningTaskIds.length ? 'quiescing' : 'requested', taskIds: [...affected], runningTaskIds, createdAt: runtime.clock() });
    emit('execution.revised', { controlId, directTaskIds: [...direct], affectedTaskIds: [...affected] }); return { controlId, affectedTaskIds: [...affected] };
  });
  track(runtime, Promise.resolve().then(() => settle(runtime, payload.executionId, controlId))); return receipt;
}
export function humanAnswer(runtime, { commandId, actor, payload: p }) {
  if (actor?.kind !== 'human') fail('SCOPE_DENIED');
  return runtime.update(p.executionId, { commandId, actor, kind: 'human.answer', payload: p }, (s, emit) => {
    if (p.taskId) {
      const task = s.tasks.find(t => t.id === p.taskId);
      const delivered = task?.status === 'done' && task.cleanupState === 'unknown';
      if (!task || (task.status !== 'unknown' && !delivered) || !task.nativeStopConfirmed) fail('RECONCILE_REQUIRED', 'Original native work must be confirmed stopped');
      const effects = taskUncertainEffects(s,task);
      requireEffectEvidence(effects,p.effects);
      for (const effect of effects) { const answer = p.effects.find(e => e.callId === effect.callId); auditTaskEffect(task,effect,answer,actor.id,runtime.clock()); effect.state = answer.resolution; effect.reconciledBy = actor.id; effect.reconciliationEvidence = answer.evidence; effect.resultSummary = { reconciled: true, resolution: answer.resolution, evidence: answer.evidence, actorId: actor.id }; effect.finishedAt = runtime.clock(); }
      task.effectsReconciled = true; task.pendingEffects = [];
      if (delivered) { task.cleanupState = 'settled'; if (s.tasks.some(t=>t.cleanupState==='unknown') && ['running','completed','needs_attention'].includes(s.execution.status)) s.execution.status='needs_attention'; else if (s.execution.status === 'needs_attention') s.execution.status = businessComplete(s) ? 'completed' : 'running'; }
      else { task.holds = explicitTaskHolds(s,task); task.held = Boolean(task.holds.length); task.status = task.held ? 'paused' : requiresTaskRevision(task) ? 'blocked' : task.dependencyIds.length ? 'waiting_dependencies' : 'ready'; if(requiresTaskRevision(task))task.reason=revisionRequiredReason; task.ownerId = null; task.leaseId = null; task.leaseExpiresAt = 0; }
      const agent = s.agents.find(a => a.taskId === task.id); if (agent) { agent.status = 'idle'; agent.taskId = null; }
      emit('effects.reconciled', { taskId: task.id, callIds: effects.map(e => e.callId), actorId: actor.id }); return { taskId: task.id, status: task.status };
    }
    const request = s.requests.find(r => r.id === p.requestId); if (!request || !['blocked', 'escalated', 'pending'].includes(request.status) || typeof p.text !== 'string' || !p.text.trim()) fail('INVALID_ANSWER');
    if(request.external)fail('SCOPE_DENIED','Use the project request gateway');
    request.status = 'resolved'; request.humanAnswer = p.text;
    for (const task of s.tasks.filter(t => t.humanRequestId === request.id)) { task.status = 'ready'; task.humanAnswer = p.text; }
    emit('human.answered', { requestId: request.id, text: p.text }); return { requestId: request.id };
  });
}

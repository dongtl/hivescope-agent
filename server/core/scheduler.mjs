import { assertRefs } from './scopes.mjs';
import {provisionalInputReady,draftDependenciesReady} from './provisional.mjs';
export function effectiveInputs(snapshot, task) {
  const scope = snapshot.scopes.find(s => s.id === task.scopeId);
  if (task.purpose === 'team_chat') return task.chatMaterialRefs!==undefined ? task.chatMaterialRefs : scope?.readRefs || [];
  if (!task.dependencyIds.length && !scope?.sharedRefs?.length) return task.inputs;
  const outputs = snapshot.tasks.filter(t => task.dependencyIds.includes(t.id)).flatMap(t => t.artifactRefs || []);
  const available = [...task.inputs, ...(scope?.sharedRefs || [])];
  const refs = available.filter(ref => !outputs.some(next => next.kind === ref.kind && next.id === ref.id)).filter(ref => inputLineageReady(snapshot, task, [ref]) || !available.some(next => next.kind === ref.kind && next.id === ref.id && next.version > ref.version && inputLineageReady(snapshot, task, [next])));
  refs.push(...outputs);
  return [...new Map(refs.map(ref => [JSON.stringify([ref.kind, ref.id, ref.version, ref.digest]), ref])).values()];
}
export function inputLineageReady(snapshot, task, inputs = task.inputs) {
  return inputs.every(ref => {
    if(ref.kind==='candidate')return ['team_chat','discussion','discussion_summary'].includes(task.purpose)||provisionalInputReady(snapshot,task,ref);
    if (ref.kind !== 'artifact') return true;
    const material = snapshot.artifactVersions.find(v => v.artifactId === ref.id && v.artifactVersion === ref.version && v.digest === ref.digest);
    const producer = material?.taskId && snapshot.tasks.find(t => t.id === material.taskId);
    return !producer || producer.id === task.id || (producer.status === 'done' && producer.outputVerified !== false && (!material.inputDigest || material.inputDigest === producer.inputDigest));
  });
}
export function dependencyReady(task, tasks) {
  return task.dependencyIds.every(id => tasks.some(t => t.id === id && t.status === 'done' && t.outputVerified !== false));
}
export function planDispatch(snapshot, resources, now) {
  if (!['running', 'paused', 'completed', 'cancelled'].includes(snapshot.execution.status)) return [];
  const decisions = [], reserved = new Set();
  const unresolvedInputs = new Set(snapshot.toolReceipts.filter(r => ['started', 'unknown'].includes(r.state)).map(r => r.requestId));
  let available = Math.max(0, resources.processes.limit - resources.processes.active - resources.processes.queued);
  let lastOrganizationAt = snapshot.execution.lastOrganizationAt ?? -Infinity;
  for (const task of snapshot.tasks) {
    if (!['ready', 'waiting_dependencies'].includes(task.status)) continue;
    if (snapshot.execution.status !== 'running' && !['team_chat','project_coordination'].includes(task.purpose)) continue;
    let reason = 'independent work is ready';
    const scope = snapshot.scopes.find(s => s.id === task.scopeId), team = snapshot.teams.find(t => t.id === task.teamId);
    let ready = !task.held && (team?.status === 'active' || (team && ['team_chat','project_coordination'].includes(task.purpose))) && draftDependenciesReady(snapshot,task);
    if (!ready) reason = task.held ? 'paused branch' : 'waiting for dependencies or team';
    try { assertRefs(scope, effectiveInputs(snapshot, task)); if (task.capabilities.some(c => !scope.toolIds.includes(c))) { ready = false; reason = 'required tool is outside grant'; } }
    catch { ready = false; reason = 'dependency material is missing a shared grant'; }
    if (task.purpose !== 'team_chat' && !inputLineageReady(snapshot, task, effectiveInputs(snapshot, task))) { ready = false; reason = 'consumed material producer changed; waiting for a newly shared version'; }
    if (unresolvedInputs.has(task.attemptId)) { ready = false; reason = 'tool effects require reconciliation'; }
    if (!ready) { decisions.push({ reason, workIds: [task.id], resourceObservation: resources, policyVersion: 'ready-v1', resultingChange: { dispatch: false } }); continue; }
    const agent = snapshot.agents.find(a => a.status === 'idle' && a.scopeId === task.scopeId && !reserved.has(a.id) && (!task.preferredAgentId || task.preferredAgentId === a.id) && task.capabilities.every(c => a.capabilities.includes(c)));
    if (task.preferredAgentId && !agent) { decisions.push({ reason: 'waiting for assigned member', workIds: [task.id], resourceObservation: resources, policyVersion: 'ready-v1', resultingChange: { dispatch: false } }); continue; }
    const createAgent = !agent;
    if (!available || (createAgent && now - lastOrganizationAt < 2000)) {
      decisions.push({ reason: !available ? 'process admission is full' : 'organization cooldown', workIds: [task.id], resourceObservation: resources, policyVersion: 'ready-v1', resultingChange: { dispatch: false } }); continue;
    }
    if (agent) reserved.add(agent.id);
    else lastOrganizationAt = now;
    available--;
    decisions.push({ reason: agent ? 'reuse idle member within the same scope' : reason, workIds: [task.id], resourceObservation: resources, policyVersion: 'ready-v1', resultingChange: { dispatch: true, taskId: task.id, agentId: agent?.id || null, createAgent } });
  }
  return decisions;
}

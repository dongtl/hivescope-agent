import {optionalLocale} from '../i18n.mjs';
import { randomUUID } from 'node:crypto';
import { fail, required, digest } from './contracts.mjs';
import { grant, assertRefs, shareRefs } from './scopes.mjs';
import { wakeRequestSource } from './collaboration.mjs';
import { retryChat,cancelChat } from './team-chat.mjs';
import { guardDiscussion } from './discussion.mjs';
import {validateProvisionalInputs} from './provisional.mjs';
export const newId = prefix => `${prefix}_${randomUUID()}`;
export function descendant(teams, childId, ancestorId) {
  const visited = new Set();
  while (childId) {
    if (visited.has(childId)) fail('DEPENDENCY_CYCLE');
    visited.add(childId);
    if (childId === ancestorId) return true;
    childId = teams.find(t => t.id === childId)?.parentId;
  }
  return false;
}
export function assertDag(tasks) {
  const visited = new Set(), visiting = new Set(), byId = new Map(tasks.map(t => [t.id, t]));
  function visit(id) {
    if (visiting.has(id)) fail('DEPENDENCY_CYCLE');
    if (visited.has(id)) return;
    const task = byId.get(id);
    if (!task) fail('MISSING_DEPENDENCY');
    visiting.add(id);
    for (const dep of task.dependencyIds) visit(dep);
    visiting.delete(id); visited.add(id);
  }
  for (const t of tasks) visit(t.id);
}
export function authenticate(snapshot, actor) {
  if (['human', 'system'].includes(actor.kind)) return null;
  const agent = snapshot.agents.find(a => a.id === actor.id);
  if (!agent || !agent.activationId || agent.activationId !== actor.activationId || agent.scopeId !== actor.scopeId || ['lost', 'retired', 'quiescing', 'quarantined'].includes(agent.status)) fail('SCOPE_DENIED', 'Agent activation is no longer current');
  return agent;
}
export function authority(snapshot, agent, teamId, leader = true) {
  if (!snapshot.teams.some(t => t.id === teamId)) fail('TEAM_NOT_FOUND');
  if (agent && ((leader && !['queen', 'lead'].includes(agent.role)) || !descendant(snapshot.teams, teamId, agent.teamId))) fail('SCOPE_DENIED');
}
export function organize(snapshot, actor, kind, p, emit, now) {
  guardDiscussion(snapshot,actor,kind,p);
  const agent = authenticate(snapshot, actor);
  const scopeOf = id => snapshot.scopes.find(s => s.id === id);
  if(kind==='team.chat.retry'){if(actor.kind!=='human')fail('SCOPE_DENIED');return retryChat(snapshot,p.messageId,emit);}
  if(kind==='team.chat.cancel'){if(actor.kind!=='human')fail('SCOPE_DENIED');return cancelChat(snapshot,p.messageId,emit,now);}
  if (kind === 'team.create') {
    const id = p.teamId || newId('team');
    if (id === p.parentId) fail('DEPENDENCY_CYCLE');
    authority(snapshot, agent, p.parentId);
    if (snapshot.teams.some(t => t.id === id)) fail('ENTITY_EXISTS');
    required(p.name, 'team name');
    const parent = snapshot.teams.find(t => t.id === p.parentId);
    const parentScope = scopeOf(parent.scopeId);
    assertRefs(agent ? scopeOf(agent.scopeId) : parentScope, p.inputs ?? []);
    const leadId = newId('agent'), scopeId = newId('scope');
    snapshot.teams.push({ id, name: p.name, projectTeamId:p.projectTeamId||null,parentId: parent.id, leadId, scopeId, status: 'active', createdAt: now });
    snapshot.scopes.push(grant({ id: scopeId, conversationId: snapshot.execution.conversationId, executionId: snapshot.execution.id, teamId: id, parentScopeId: parent.scopeId, readRefs: p.inputs || [], writeRootRef: newId('workspace'),toolIds:[...parentScope.toolIds] }));
    snapshot.agents.push({ id: leadId, name: p.name + (snapshot.execution.locale==='en'?' lead':'负责人'), role: 'lead', teamId: id, scopeId, activationId: newId('activation'), status: 'idle', capabilities: [...parentScope.toolIds], createdAt: now });
    emit('team.created', { teamId: id, parentId: parent.id, leadId, scopeId });
    return { teamId: id, leadId, scopeId };
  }
  if (kind === 'task.delegate') {
    authority(snapshot, agent, p.teamId);
    const team = snapshot.teams.find(t => t.id === p.teamId), scope = scopeOf(team.scopeId);
    const id = p.taskId || newId('task');
    if (snapshot.tasks.some(t => t.id === id)) fail('ENTITY_EXISTS');
    for (const key of ['title', 'goal']) required(p[key], key);
    if (!p.acceptance || typeof p.acceptance !== 'object' || !Object.keys(p.acceptance).length || !Array.isArray(p.dependencyIds) || !Array.isArray(p.capabilities) || !Array.isArray(p.writeHints)) fail('INVALID_COMMAND', 'Delegation requires an output contract and capabilities');
    assertRefs(agent ? scopeOf(agent.scopeId) : scope, p.inputs);
    assertRefs(scope, p.inputs);
    validateProvisionalInputs(p.inputs,p.provisionalInputs);
    if (p.capabilities.some(c => !scope.toolIds.includes(c))) fail('SCOPE_DENIED', 'Capability exceeds team grant');
    const task = { id, title: p.title, goal: p.goal, teamId: team.id, scopeId: scope.id, dependencyIds: [...p.dependencyIds], inputs: structuredClone(p.inputs), acceptance: structuredClone(p.acceptance), capabilities: [...p.capabilities], writeHints: [...p.writeHints], taskVersion: 1, inputDigest: digest({ goal: p.goal, inputs: p.inputs, acceptance: p.acceptance }), status: p.dependencyIds.length ? 'waiting_dependencies' : 'ready', ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, delegatedBy: actor.id, parentTaskId: agent?.taskId || null, createdAt: now };
    snapshot.tasks.push(task); assertDag(snapshot.tasks);
    if(p.provisionalInputs!==undefined){task.provisionalInputs=p.provisionalInputs.map(({kind,id,version,digest})=>({kind,id,version,digest}));task.inputDigest=digest({goal:task.goal,inputs:task.inputs,acceptance:task.acceptance,provisionalInputs:task.provisionalInputs});}
    if(snapshot.execution.mode==='discussion'){task.purpose='discussion';task.acceptance={kind:'conversation'};}
    const parentId = p.parentTaskId || agent?.taskId;
    if (parentId) {
      const parent = snapshot.tasks.find(t => t.id === parentId); if (!parent || parent.id === task.id) fail('DEPENDENCY_CYCLE');
      authority(snapshot, agent, parent.teamId);
      task.parentTaskId = parent.id; parent.dependencyIds = [...new Set([...parent.dependencyIds, task.id])]; assertDag(snapshot.tasks);
    }
    if (snapshot.execution.status === 'completed') { snapshot.execution.status = 'running'; snapshot.execution.finishedAt = null; }
    emit('task.delegated', { taskId: id, teamId: team.id, title: p.title, dependencyIds: p.dependencyIds });
    return { taskId: id };
  }
  if (kind === 'team.message') {
    authority(snapshot, agent, p.teamId, false); required(p.text, 'text');
    const channel = p.channel || 'team';
    if (!['team', 'all'].includes(channel) || (channel === 'all' && snapshot.teams.find(t => t.id === p.teamId)?.parentId)) fail('SCOPE_DENIED');
    if (p.replyTo && !snapshot.messages.some(m => m.id === p.replyTo && (m.teamId === p.teamId || m.channel === 'all'))) fail('SCOPE_DENIED');
    if(p.recipientIds!==undefined&&(!Array.isArray(p.recipientIds)||p.recipientIds.length>1000||p.recipientIds.some(id=>typeof id!=='string')))fail('INVALID_COMMAND');
    const recipientIds=[...new Set(p.recipientIds||[])];
    if(recipientIds.some(id=>!snapshot.agents.some(a=>a.id===id&&a.teamId===p.teamId&&!a.observedNative&&!['lost','retired','quarantined','unknown'].includes(a.status))))fail('SCOPE_DENIED','Recipient is outside this team or no longer available');
    const refs=p.materialRefs||[],target=scopeOf(snapshot.teams.find(t=>t.id===p.teamId).scopeId);
    if(actor.kind!=='human'){assertRefs(scopeOf(agent?.scopeId),refs);assertRefs(target,refs);}
    const message = { id: newId('message'), channel, teamId: p.teamId, sender: actor, text: p.text, ...(optionalLocale(p.locale)?{locale:p.locale}:{}), replyTo: p.replyTo || null,...(p.recipientIds!==undefined?{recipientIds}:{}),...(p.materialRefs!==undefined?{materialRefs:structuredClone(refs)}:{}),replyRequested: actor.kind === 'human' && p.replyRequested === true, createdAt: now };
    if(refs.length){for(const ref of refs)if(!target.readRefs.some(r=>r.kind===ref.kind&&r.id===ref.id&&r.version===ref.version&&r.digest===ref.digest))target.readRefs.push(structuredClone(ref));emit('team.message_materials_granted',{messageId:message.id,teamId:p.teamId,toScopeId:target.id,refs:structuredClone(refs)});}
    snapshot.messages.push(message); emit('team.message', message); return { messageId: message.id };
  }
  if (kind === 'collaboration.request') {
    authority(snapshot, agent, p.fromTeamId, false);
    if (agent && agent.teamId !== p.fromTeamId) fail('SCOPE_DENIED', 'Requests use the current team endpoint');
    if (!snapshot.teams.some(t => t.id === p.toTeamId) || p.fromTeamId === p.toTeamId) fail('INVALID_COMMAND');
    if (!['help', 'share', 'replan', 'split', 'handoff', 'clarify'].includes(p.requestKind)) fail('INVALID_COMMAND');
    required(p.message, 'request message');
    assertRefs(scopeOf(snapshot.teams.find(t => t.id === p.fromTeamId).scopeId), p.evidenceRefs || []);
    const sourceTaskId = agent?.taskId || p.sourceTaskId || null;
    if (sourceTaskId && !snapshot.tasks.some(t => t.id === sourceTaskId && t.teamId === p.fromTeamId)) fail('SCOPE_DENIED');
    const request = { id: newId('request'), sourceTaskId, fromTeamId: p.fromTeamId, toTeamId: p.toTeamId, requestKind: p.requestKind, message: p.message, evidenceRefs: p.evidenceRefs || [], status: 'pending', rounds: 0, createdAt: now };
    request.blocking = p.blocking === true;
    if (request.blocking) {
      const seen = new Set(), pending = [p.toTeamId];
      while (pending.length) {
        const id = pending.pop(); if (id === p.fromTeamId) { request.status = 'blocked'; request.question = '团队形成相互等待，请明确哪一方先提供什么材料。'; break; }
        if (seen.has(id)) continue; seen.add(id);
        for (const r of snapshot.requests.filter(r => r.blocking && ['pending', 'counter'].includes(r.status) && r.fromTeamId === id)) pending.push(r.toTeamId);
      }
    }
    snapshot.requests.push(request); emit('collaboration.requested', request); return { requestId: request.id };
  }
  if (kind === 'collaboration.respond') {
    const request = snapshot.requests.find(r => r.id === p.requestId);
    if (!request) fail('REQUEST_NOT_FOUND');
    authority(snapshot, agent, request.awaitingTeamId || request.toTeamId, false);
    if (agent && agent.teamId !== (request.awaitingTeamId || request.toTeamId)) fail('SCOPE_DENIED', 'Only the receiving team can respond');
    if (request.version !== p.requestVersion) fail('VERSION_CONFLICT');
    if (!['accepted', 'counter', 'rejected', 'escalated'].includes(p.outcome)) fail('INVALID_COMMAND');
    if (!['pending', 'counter'].includes(request.status)) fail('REQUEST_SETTLED');
    const respondingTeamId = request.awaitingTeamId || request.toTeamId;
    const evidence = p.evidenceRefs || request.evidenceRefs;
    assertRefs(scopeOf(snapshot.teams.find(t => t.id === respondingTeamId).scopeId), p.evidenceRefs || []);
    const evidenceDigest = digest(evidence), priorEvidence = request.lastEvidenceDigest || digest(request.evidenceRefs);
    request.roundsWithoutEvidence = evidenceDigest === priorEvidence ? (request.roundsWithoutEvidence || 0) + 1 : 0;
    request.lastEvidenceDigest = evidenceDigest;
    if (p.evidenceRefs) request.evidenceRefs = p.evidenceRefs;
    request.status = p.outcome; request.response = p.message || ''; request.rounds++;
    if (p.outcome === 'counter') {
      request.awaitingTeamId = respondingTeamId === request.toTeamId ? request.fromTeamId : request.toTeamId;
      if (request.roundsWithoutEvidence >= 3) { request.status = 'blocked'; request.question = '双方连续三轮未提供新证据，请明确需要调整的交付条件。'; }
    }
    wakeRequestSource(snapshot, request);
    emit('collaboration.responded', { requestId: request.id, status: request.status, message: request.response }); return { requestId: request.id, requestVersion: request.version + 1, status: request.status };
  }
  if (kind === 'scope.share') {
    const source = agent ? scopeOf(agent.scopeId) : scopeOf(p.fromScopeId) || scopeOf(snapshot.teams.find(t => t.id === snapshot.requests.find(r => r.id === p.requestId)?.fromTeamId)?.scopeId);
    if (!source) fail('SCOPE_DENIED');
    const result = shareRefs(snapshot, source, p, emit);
    wakeRequestSource(snapshot, snapshot.requests.find(r => r.id === p.requestId)); return result;
  }
  fail('UNKNOWN_COMMAND', kind);
}

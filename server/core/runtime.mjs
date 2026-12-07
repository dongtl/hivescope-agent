import {requiresTaskRevision,revisionRequiredReason} from './effects.mjs';
import {optionalLocale} from '../i18n.mjs';
import {reconcileDependencyGrants} from './dependency-grants.mjs';
import {reconcileWorkState} from './work-state.mjs';
import { EventEmitter } from 'node:events';
import { digest, fail, required, stream } from './contracts.mjs';
import { newId, authenticate, organize, descendant } from './organization.mjs';
import { grant, assertRefs, defaultTools, sameRef, validateRefs } from './scopes.mjs';
import { initializeDiscussion, retryDiscussion } from './discussion.mjs';
import { assertCurrentFence } from './fence.mjs';
import { dependencyReady, effectiveInputs, inputLineageReady } from './scheduler.mjs';
import { requestControl, reviseExecution, humanAnswer } from './control.mjs';
import { reconcileExecution } from './recovery.mjs';
import { executionDraft } from './draft.mjs';
import {candidateDraftReady,candidateMaterials,candidateProducer,draftDependenciesReady,scopeDrafts} from './provisional.mjs';
import { collaborationInputDigest } from './collaboration.mjs';
const collections = { teams: 'team', agents: 'agent', tasks: 'task', requests: 'request', artifacts: 'artifact', artifactVersions: 'artifactVersion', toolReceipts: 'toolReceipt', scopes: 'scope', candidates: 'candidate', verifications: 'verification', controls: 'control', messages: 'message' };
const system = { kind: 'system', id: 'coordinator', scopeId: 'system' };
export class Runtime extends EventEmitter {
  constructor({ repository, clock = Date.now }) {
    super(); this.repository = repository; this.clock = clock;
    this.observe = event => this.emit('event', event);
    repository.on('event', this.observe);
  }
  snapshot(id) { const value = this.repository.loadExecution(id); if (!value) fail('EXECUTION_NOT_FOUND'); return value; }
  read(id) { const value = this.repository.readExecution(id); if (!value) fail('EXECUTION_NOT_FOUND'); return value; }
  close() {
    if (this.closed) return;
    if (this.closePromise) return this.closePromise;
    const finish = () => { this.repository.off('event', this.observe); this.closed = true; };
    this.closing = true;
    this.recoveryAbort?.abort();
    if (!this.executor && !this.pendingControls?.size && !this.pendingRecoveries?.size && !this.recoveryQuarantine?.size && !this.unaccountedNative?.size) { finish(); return; }
    this.closePromise = (async () => {
      await Promise.all(this.pendingRecoveries || []);
      await this.executor?.close(); await Promise.all(this.pendingControls || []);
      if (this.recoveryQuarantine?.size || this.unaccountedNative?.size) fail('RECONCILE_REQUIRED', 'Unconfirmed recovery processes still require reconciliation');
      finish();
    })();
    void this.closePromise.catch(() => { this.closePromise = null; this.closing = false; this.recoveryAbort = null; });
    return this.closePromise;
  }
  requestControl(command) { return requestControl(this, command); }
  reconcileExecution(executionId, options) { return reconcileExecution(this, executionId, options); }
  actorFor({ scopeId, activationId }) {
    const executionId = this.repository.scopeExecutionId(scopeId);
    if (!executionId) fail('SCOPE_DENIED');
    const s = this.read(executionId), agent = s.agents.find(a => a.scopeId === scopeId && a.activationId === activationId);
    if (!agent) fail('SCOPE_DENIED');
    const actor = { kind: 'agent', id: agent.id, scopeId, activationId, executionId };
    authenticate(s, actor); return actor;
  }
  leaseTask({ executionId, taskId, agentId, now = this.clock(), leaseMs = 240000 }) {
    return this.update(executionId, { kind: 'task.leased', payload: { taskId, agentId, now } }, (s, emit) => {
      const task = s.tasks.find(t => t.id === taskId), agent = s.agents.find(a => a.id === agentId);
      if(requiresTaskRevision(task))fail('REVISION_REQUIRED',revisionRequiredReason);
      if (!task || !['ready', 'waiting_dependencies', 'queued'].includes(task.status) || (task.status === 'queued' && task.queuedAgentId !== agentId) || task.held || (s.execution.status !== 'running' && !(['team_chat','project_coordination'].includes(task.purpose) && ['paused', 'completed', 'cancelled','needs_attention'].includes(s.execution.status))) || !draftDependenciesReady(s,task)) fail('TASK_NOT_READY');
      if(task.contextRevoked)fail('CONTEXT_REVOKED');if(this.projects){this.projects.assertActive(this.projects.projectFor('execution',executionId));this.projects.materials.assertExecution(s,task);}
      if (!agent || !['idle', 'queued'].includes(agent.status) || agent.scopeId !== task.scopeId || task.capabilities.some(c => !agent.capabilities.includes(c))) fail('SCOPE_DENIED');
      const inputs = effectiveInputs(s, task);
      const producers = inputs.filter(r => r.kind === 'artifact').map(ref => s.artifactVersions.find(v => v.artifactId === ref.id && v.artifactVersion === ref.version && v.digest === ref.digest)?.taskId).filter(id => id && id !== task.id);
      const inputProducerTaskIds = [...new Set([...producers,...inputs.filter(r=>r.kind==='candidate').map(ref=>candidateProducer(s,ref)?.producer.id).filter(id=>id&&id!==task.id)])];
      if (digest(inputs) !== digest(task.inputs) || digest(inputProducerTaskIds) !== digest(task.inputProducerTaskIds || [])) {
        task.inputs = inputs; task.inputProducerTaskIds = inputProducerTaskIds;
        task.taskVersion++; task.inputDigest = digest({ goal: task.goal, inputs: task.inputs, acceptance: task.acceptance, inputProducerTaskIds,...(task.provisionalInputs?{provisionalInputs:task.provisionalInputs}:{}) });
      }
      if (task.purpose !== 'team_chat' && !inputLineageReady(s, task)) fail('STALE_INPUTS');
      if (!draftDependenciesReady(s,task)) fail('DEPENDENCIES_PENDING');
      const collaborationDigest = collaborationInputDigest(s, task);
      if ((task.collaborationDigest || null) !== collaborationDigest) { task.collaborationDigest = collaborationDigest; task.taskVersion++; task.inputDigest = digest({ goal: task.goal, inputs: task.inputs, acceptance: task.acceptance, collaborationDigest }); }
      task.pendingCollaborationUpdate = false;
      assertRefs(s.scopes.find(scope => scope.id === task.scopeId), task.inputs);
      this.projects?.materials.assertExecution(s);
      if (s.toolReceipts.some(r => r.requestId === task.attemptId && ['started', 'unknown'].includes(r.state))) fail('RECONCILE_REQUIRED');
      task.ownerId = agentId; task.attemptId = newId('attempt'); task.leaseId = newId('lease'); task.leaseExpiresAt = now + leaseMs;
      task.status = 'running'; task.startedAt = now; task.queueMs = Math.max(0, now - (task.queuedAt ?? now));
      task.nativeStopConfirmed = false;
      agent.status = 'working'; agent.taskId = task.id;
      const fence = Object.fromEntries(['taskId', 'taskVersion', 'inputDigest', 'attemptId', 'ownerId', 'leaseId'].map(key => [key, key === 'taskId' ? task.id : task[key]])); fence.executionId = executionId;
      emit('task.leased', { taskId, agentId, fence, queueMs: task.queueMs }); return fence;
    }).result;
  }
  assertFence(snapshot, fence, now = this.clock()) {
    if (fence.executionId !== snapshot.execution.id) fail('STALE_COMMIT');
    const t = snapshot.tasks.find(x => x.id === fence.taskId);
    assertCurrentFence(t ? { ...fence, taskVersion: t.taskVersion, inputDigest: t.inputDigest, attemptId: t.attemptId, ownerId: t.ownerId, leaseId: t.leaseId } : null, fence, t?.leaseExpiresAt, now);
    if (t.held || t.status !== 'running') fail('STALE_COMMIT');
    if(t.provisionalInputs?.length&&!inputLineageReady(snapshot,t))fail('STALE_INPUTS','A provisional source changed or has unsettled effects');
    if(t.contextRevoked)fail('CONTEXT_REVOKED');if(this.projects)this.projects.assertActive(this.projects.projectFor('execution',snapshot.execution.id));
    this.projects?.materials.assertExecution(snapshot,t);
    this.projects?.contexts.assertTask(snapshot.execution.id,t.id);this.projects?.requests.assertTask(snapshot,t);
    return t;
  }
  contextFor(actor, executionId) {
    const s = this.read(executionId), agent = authenticate(s, actor);
    if (!agent) return structuredClone(s);
    const scope = s.scopes.find(x => x.id === agent.scopeId);
    const { inputs, projectInputGrants, ...publicExecution } = s.execution;
    const tasks = s.tasks.filter(t => t.id === agent.taskId || t.parentTaskId === agent.taskId);
    const summarize = ({ id, title, teamId, status, artifactRefs }) => ({ id, title: title.slice(0, 200), teamId, status, artifactRefs: artifactRefs?.slice(0, 4), artifactCount: artifactRefs?.length || 0 });
    return { execution: publicExecution, team: s.teams.find(x => x.id === agent.teamId), agent,drafts:scopeDrafts(s,scope), materials: scope.readRefs.slice(0, 40), materialCount: scope.readRefs.length, tasks: tasks.slice(0, 100).map(summarize), taskCount: tasks.length, workSummary: s.tasks.filter(t => descendant(s.teams, t.teamId, agent.teamId)).slice(0, 200).map(summarize), messages: (this.projects?this.projects.contexts.filterExecutionMessages(s):s.messages).filter(m => m.teamId === agent.teamId || m.channel === 'all').slice(-24), requests: s.requests.filter(r => [r.fromTeamId, r.toTeamId].includes(agent.teamId)).slice(-20), teams: s.teams.slice(0, 200).map(({ id, name, parentId, status, scopeId }) => ({ id, name: name.slice(0, 200), parentId, status, scopeId })), teamCount: s.teams.length };
  }
  update(executionId, { commandId = newId('command'), actor = system, kind, payload = {}, requestDigest = digest({ actor, kind, payload }) }, mutate) {
    this.workspace?.assertVisible('execution',executionId);
    const previous = this.repository.receipt(actor.scopeId, commandId, requestDigest);
    if (previous) return previous;
    const before = this.read(executionId), draft = executionDraft(before, collections), next = draft.next, s = stream('execution', executionId), events = [];
    authenticate(before, actor);
    const emit = (eventKind, data) => events.push({ streamId: s, kind: eventKind, actor, data, timestamp: this.clock() });
    const result = mutate(next, emit);
    if(kind!=='worker.activity'&&kind!=='session.opened'&&kind!=='session.checkpointed'){reconcileDependencyGrants(next,emit);reconcileWorkState(next,emit,this.clock());}
    if (!events.length) emit(kind, result ?? {});
    const changes = draft.collect().filter(({ old, value }) => JSON.stringify(old) !== JSON.stringify(value)).map(({ kind, old, value }) => ({ streamId: s, kind, id: (value || old).id, version: (old?.version || 0) + 1, body: value }));
    return this.repository.commit({ scopeId: actor.scopeId, commandId, requestDigest, expected: { [s]: before.headSeq }, events, changes, result });
  }
  async command({ commandId, actor, kind, payload: p }) {
    if(p?.executionId)this.workspace?.assertVisible('execution',p.executionId);
    if(p?.conversationId)this.workspace?.assertVisible('conversation',p.conversationId);
    required(commandId, 'commandId');
    if (!actor || !['human', 'agent', 'system'].includes(actor.kind)) fail('INVALID_ACTOR');
    required(actor.id, 'actor.id'); required(actor.scopeId, 'actor.scopeId');
    const requestDigest = digest({ actor, kind, payload: p });
    const previous = this.repository.receipt(actor.scopeId, commandId, requestDigest);
    if (previous) return previous;
    const change = (s, k, body, version = 1) => ({ streamId: s, kind: k, id: body.id, version, body });
    if (kind.startsWith('control.')) return this.requestControl({ ...p, commandId, actor, action: kind.slice(8), requestDigest });
    if (kind === 'execution.revise') return reviseExecution(this, { commandId, actor, payload: p });
    if (kind === 'human.answer') return humanAnswer(this, { commandId, actor, payload: p });
    if(kind==='team.message'&&p.materialRefs!==undefined){
      validateRefs(p.materialRefs);const snapshot=this.read(p.executionId);
      for(const ref of p.materialRefs){
        if(actor.kind==='human'&&ref.kind==='attachment'){
          const a=this.repository.loadConversation(snapshot.execution.conversationId)?.attachments.find(a=>a.id===ref.id&&(a.materialVersion||1)===ref.version&&a.digest===ref.digest&&a.parseStatus==='ready');
          if(!a)fail('SCOPE_DENIED');
        }else if(actor.kind==='human')this.artifacts.describeMaterial(ref,p.executionId);
      }
    }
    const event = (s, k, data) => ({ streamId: s, kind: k, actor, data, timestamp: this.clock() });
    const commit = (expected, events, changes, result) => this.repository.commit({ scopeId: actor.scopeId, commandId, requestDigest, expected, events, changes, result });
    if(kind==='discussion.retry')return this.update(p.executionId,{commandId,actor,requestDigest,kind,payload:p},(s,emit)=>retryDiscussion(s,p,actor,emit));
    if (kind === 'conversation.create') {
      if (actor.kind === 'agent') fail('SCOPE_DENIED');
      const id = newId('conversation'), s = stream('conversation', id), scopeId = newId('scope');
      const projectId=this.projects?.assertActive(p.projectId??'project_personal').id;
      const conversation = { id, scopeId, title: p.title || '新对话', ...(projectId?{projectId}:{}), executionIds: [], createdAt: this.clock(), updatedAt: this.clock() };
      return commit({ [s]: 0 }, [event(s, 'conversation.created', conversation)], [change(s, 'conversation', conversation), change(s, 'scope', grant({ id: scopeId, conversationId: id, toolIds: [] }))], { conversationId: id });
    }
    if (['message.append', 'execution.start','discussion.start'].includes(kind)) {
      if(this.projects)this.projects.assertActive(this.projects.projectFor('conversation',p.conversationId));
      if (actor.kind === 'agent') fail('SCOPE_DENIED');
      const c = this.repository.loadConversation(p.conversationId);
      if (!c) fail('CONVERSATION_NOT_FOUND');
      const s = stream('conversation', p.conversationId);
      if (kind === 'message.append') {
        required(p.text, 'message text');
        const message = { id: newId('message'), role: p.role || (actor.kind === 'human' ? 'user' : 'assistant'), text: p.text, actor, createdAt: this.clock() };
        return commit({ [s]: c.headSeq }, [event(s, 'message.appended', message)], [change(s, 'message', message)], { messageId: message.id });
      }
      if (['capacity', 'initialMembers', 'maxMembers', 'agentCount'].some(k => k in p)) fail('INVALID_COMMAND', 'Organization size is managed by the runtime');
      required(p.goal, 'goal');
      if(kind==='discussion.start')p={...p,acceptance:{kind:'discussion'}};
      if (!p.acceptance || typeof p.acceptance !== 'object') fail('INVALID_COMMAND', 'acceptance');
      const parentScope=this.repository.entity(s,'scope',c.conversation.scopeId),projectInputGrants=[];
      validateRefs(p.inputs);
      if(this.local)for(const ref of p.inputs)if(!this.local.readable(ref.id))fail('LOCAL_CONNECTION_REVOKED');
      if(this.projects)for(const ref of p.inputs.filter(ref=>!parentScope.readRefs.some(r=>sameRef(r,ref)))){
        const material=this.projects.materials.resolve(this.projects.projectFor('conversation',p.conversationId),ref,{teamId:p.participants?.length===1?p.participants[0].projectTeamId:undefined});
        projectInputGrants.push({ref,materialId:material.id,grantVersion:material.grantVersion,...(p.participants?.length===1?{teamId:p.participants[0].projectTeamId}:{})});
      }
      assertRefs({...parentScope,readRefs:[...parentScope.readRefs,...projectInputGrants.map(g=>g.ref)]},p.inputs);
      const id = newId('execution'), es = stream('execution', id), teamId = newId('team'), agentId = newId('agent'), scopeId = newId('scope'), taskId = newId('task');
      if(p.messageMaterialGrants?.length){if(actor.kind!=='system'||actor.id!=='project-channel')fail('SCOPE_DENIED');for(const g of p.messageMaterialGrants){this.projects.materials.resolve(this.projects.projectFor('conversation',p.conversationId),g.ref,{materialId:g.materialId,grantVersion:g.grantVersion,teamId:g.teamId});if(!projectInputGrants.some(prior=>sameRef(prior.ref,g.ref)))projectInputGrants.push(structuredClone(g));}}
      const execution = { id, conversationId: p.conversationId, triggerMessageId: p.triggerMessageId || null, goal: p.goal, inputs: p.inputs, acceptance: p.acceptance, ...(optionalLocale(p.locale)?{locale:p.locale}:{}), status: 'running', createdAt: this.clock(), updatedAt: this.clock(), policyVersion: 'ready-v1' };
      const scope = grant({ id: scopeId, conversationId: p.conversationId, executionId: id, teamId, parentScopeId: c.conversation.scopeId, readRefs: p.inputs, writeRootRef: newId('workspace') });
      if(projectInputGrants.length)execution.projectInputGrants=projectInputGrants;
      const team = { id: teamId, name: p.locale==='en'?'Coordination team':'协调组', parentId: null, leadId: agentId, scopeId, status: 'active', createdAt: this.clock() };
      const agent = { id: agentId, name: p.locale==='en'?'Queen':'蜂后', role: 'queen', teamId, scopeId, activationId: newId('activation'), status: 'idle', capabilities: defaultTools, createdAt: this.clock() };
      const task = { id: taskId, title: p.locale==='en'?'Analyze objective and organize work':'分析目标与组织工作', goal: p.goal, teamId, scopeId, dependencyIds: [], inputs: p.inputs, acceptance: p.acceptance, capabilities: ['hive.delegate', 'hive.request'], writeHints: [], taskVersion: 1, inputDigest: digest({ goal: p.goal, inputs: p.inputs, acceptance: p.acceptance }), status: 'ready', preferredAgentId: agentId, ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, createdAt: this.clock() };
      const organization=kind==='discussion.start'?initializeDiscussion({execution,team,agent,task,scope,participants:p.participants,channelId:p.channelId,originChannelMessageId:p.originChannelMessageId,resolveTeam:id=>this.projects.teams.get(this.projects.projectFor('conversation',p.conversationId),id),now:this.clock()}):{teams:[team],agents:[agent],tasks:[task],scopes:[scope],messages:[]};
      c.conversation.executionIds.push(id);
      const entities=[['execution',execution],...Object.entries({teams:'team',agents:'agent',tasks:'task',scopes:'scope',messages:'message'}).flatMap(([key,kind])=>organization[key].map(value=>[kind,value]))];
      return commit({ [s]: c.headSeq, [es]: 0 }, [event(s, 'execution.linked', { executionId: id }), event(es, 'execution.started', { execution, team, agent, task })], [change(s, 'conversation', c.conversation, c.conversation.version + 1), ...entities.map(([k, v]) => change(es, k, v))], { executionId: id });
    }
    return this.update(p.executionId, { commandId, actor, kind, payload: p, requestDigest }, (s, emit) => organize(s, actor, kind, p, emit, this.clock()));
  }
  toolCommands(resolveActor) {
    const invoke = (kind, args, context) => {
      const actor = resolveActor(context);
      const payload = { ...args, executionId: actor.executionId };
      delete payload.operationId;
      return this.command({ commandId: context.callId, actor, kind, payload });
    };
    return { 'hive.delegate': (args, context) => invoke(args.kind === 'team' ? 'team.create' : 'task.delegate', args.kind==='team'?args:{...args,dependencyIds:args.dependencyIds===undefined?[]:args.dependencyIds,writeHints:args.writeHints===undefined?[]:args.writeHints}, context), 'hive.request': (args, context) => {
      const kind = args.commandKind || 'collaboration.request';
      if(kind.startsWith('project.'))return this.projects?.requests.native(resolveActor(context),args,context.callId)??fail('SCOPE_DENIED');
      if (!['collaboration.request', 'collaboration.respond', 'scope.share', 'team.message'].includes(kind)) fail('SCOPE_DENIED', 'Peer tools cannot invoke control-plane commands');
      return invoke(kind, args, context);
    } };
  }
}

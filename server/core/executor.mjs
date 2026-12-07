import {observeNativeMember,settleNativeMembers} from '../harness/native-members.mjs';
import { digest, fail } from './contracts.mjs';
import { newId } from './organization.mjs';
import { planDispatch } from './scheduler.mjs';
import { coordinationNeeded, createCoordinationWork, blockingRequests, settleCoordination } from './collaboration.mjs';
import { chatNeeded, createChatWork, settleChat } from './team-chat.mjs';
import { discussionNeedsAdvance, advanceDiscussion, settleDiscussion } from './discussion.mjs';
import {grantCandidateDraft} from './provisional.mjs';

/** Admission and domain state are separate from one worker's native session. */
export function attachExecutor(runtime, { adapter, models, toolGate, processGate, clock = Date.now, pollMs = 100, turnTimeoutMs = 180000, prepareActivation = async () => {}, validateSession=()=>{}, buildInput } = {}) {
  const active = new Map(), quarantined = new Map();
  const keyOf = (executionId, taskId) => JSON.stringify([executionId, taskId]);
  let timer, started = false, closing = false, lastAudit = clock();
  const audited = new Map();
  const admissionIdentity = task => task.attemptId || task.queueAdmissionId || 'queued@'+(task.queuedAt ?? task.version);
  const observations = () => ({ models: models.counts(), tools: toolGate.counts(), processes: processGate.counts() });
  const update = (executionId, kind, fn) => runtime.update(executionId, { kind }, fn);
  const current = (snapshot, task, fence) => task?.attemptId === fence?.attemptId && task?.leaseId === fence?.leaseId && task?.taskVersion === fence?.taskVersion && task?.inputDigest === fence?.inputDigest;
  function reserve(executionId, decision) {
    return update(executionId, 'scheduler.dispatched', (s, emit) => {
      const task = s.tasks.find(t => t.id === decision.resultingChange.taskId);
      if (!task || !['ready', 'waiting_dependencies'].includes(task.status)) fail('TASK_NOT_READY');
      let agent = s.agents.find(a => a.id === decision.resultingChange.agentId);
      if (!agent) {
        const scope = s.scopes.find(x => x.id === task.scopeId);
        agent = { id: newId('agent'), name: '工作蜂', role: 'worker', teamId: task.teamId, scopeId: task.scopeId, activationId: newId('activation'), capabilities: scope.toolIds, status: 'idle', createdAt: clock() };
        s.agents.push(agent); s.execution.lastOrganizationAt = clock(); emit('agent.created', agent);
      }
      if (agent.status !== 'idle') fail('AGENT_BUSY');
      if(agent.contextRevoked){agent.activationId=newId('activation');agent.sessionRef=null;agent.contextRevoked=false;}
      task.status = 'queued'; task.queuedAgentId = agent.id; task.queuedAt = clock(); task.queueAdmissionId = newId('queue');
      task.reason = null;
      agent.status = 'queued'; agent.taskId = task.id;
      emit('scheduler.dispatched', { ...decision, agentId: agent.id, taskId: task.id });
      return { taskId: task.id, agentId: agent.id, activationId: agent.activationId };
    }).result;
  }
  async function run(executionId, assignment, item) {
    let processPermit, modelPermit, session, fence, failure, confirmed = true, finalText = '';
    const taskId = assignment.taskId, key = keyOf(executionId, taskId);
    try {
      processPermit = await processGate.acquire(key, { signal: item.controller.signal, runId: executionId });
      if(!adapter.managesModelRequests)modelPermit = await models.acquire(key, { signal: item.controller.signal, runId: executionId, priority: 'background' });
      fence = runtime.leaseTask({ executionId, taskId, agentId: assignment.agentId, now: clock(), leaseMs: turnTimeoutMs + 60000 }); item.fence = fence;
      let s = runtime.read(executionId), agent = s.agents.find(a => a.id === assignment.agentId), task = s.tasks.find(t => t.id === taskId);
      await prepareActivation({ executionId, agent, task, fence, signal: item.controller.signal });
      item.controller.signal.throwIfAborted();
      session = agent.sessionRef ? await adapter.resume(agent.sessionRef) : await adapter.openSession({ agentId: agent.id, activationId: agent.activationId, scopeId: agent.scopeId }); item.session = session;
      await validateSession({session,agent,task,fence,executionId});item.controller.signal.throwIfAborted();
      update(executionId, 'session.opened', (s, emit) => { const a = s.agents.find(a => a.id === agent.id); a.sessionRef = session; emit('session.opened', { agentId: a.id, activationId: a.activationId, nativeSessionId: session.nativeSessionId || null, restored: Boolean(agent.sessionRef) }); });
      const actor = { kind: 'agent', id: agent.id, scopeId: agent.scopeId, activationId: agent.activationId };
      const context = runtime.contextFor(actor, executionId);
      const input = buildInput ? await buildInput({ executionId, agent, task, fence, context }) : JSON.stringify({ instruction: 'Execute the granted task using structured hive tools. Delegate independent work, do not wait in a model turn for children. Only hive.submitCandidate can publish deliverables. File writes use candidate/. Material reads use source/.', task, context });
      const signal = adapter.supportsApprovals?item.controller.signal:AbortSignal.any([item.controller.signal, AbortSignal.timeout(turnTimeoutMs)]);
      for await (const event of adapter.sendInput({ session, requestId: fence.attemptId, input, signal })) {
        if (event.kind === 'message.completed') finalText = String(event.data?.text || '').slice(0, 16000);
        update(executionId, 'worker.activity', (s, emit) => {
          const t = s.tasks.find(t => t.id === taskId);
          if (current(s, t, fence) && !t.held) {observeNativeMember(s,{agentId:agent.id,taskId,attemptId:fence.attemptId,nativeSessionId:session.nativeSessionId},event);emit('worker.activity', { taskId, agentId: agent.id, attemptId: fence.attemptId, activity: event });}
        });
        if (event.kind === 'tool.finished') {
          const state = runtime.read(executionId), currentTask = state.tasks.find(t => t.id === taskId);
          const peerYield = currentTask && (blockingRequests(state, currentTask).length || currentTask.pendingCollaborationUpdate);
          const refreshYield = event.data?.tool === 'hive.submitCandidate' && ['STALE_INPUTS', 'COLLABORATION_PENDING'].includes(event.data?.errorCode);
          if (peerYield || refreshYield) { item.domainYield = peerYield ? 'collaboration' : 'input_refresh'; item.controller.abort(); }
        }
      }
    } catch (error) { if (!(item.domainYield && (error.code === 'INTERRUPTED' || error.name === 'AbortError'))) failure = error; if (error.code === 'RECONCILE_REQUIRED') confirmed = false; }
    finally {
      // A failed bridge can leave native work alive; retain both admissions until teardown confirms it.
      if (session) {
        try {
          const reference = await adapter.checkpoint(session);
          update(executionId, 'session.checkpointed', s => { const a = s.agents.find(a => a.id === assignment.agentId); if (a?.activationId === assignment.activationId) a.sessionRef = reference; });
        } catch (error) { confirmed = false; failure ||= error; }
      }
      if (confirmed) { modelPermit?.release(); processPermit?.release(); }
      else quarantined.set(key, { assignment, executionId, session, processPermit, modelPermit });
      update(executionId, 'task.turn_settled', (s, emit) => {
        const task = s.tasks.find(t => t.id === taskId), agent = s.agents.find(a => a.id === assignment.agentId);
        if (task && current(s, task, fence)) task.nativeStopConfirmed = confirmed;
        if (!confirmed) {
          if (task && current(s, task, fence)) {
            task.pendingEffects = [...new Set([...(task.pendingEffects || []), ...(failure?.pendingEffects || [])])];
            if (task.status === 'done') { task.cleanupState = 'unknown'; s.execution.status = 'needs_attention'; }
            else task.status = 'unknown';
          }
          if (agent) agent.status = 'quarantined';
        } else {
          if (agent?.activationId === assignment.activationId) { agent.status = 'idle'; agent.taskId = null; }
          if (task?.status === 'queued') { task.status = task.held ? 'paused' : 'ready'; }
          if (task && current(s, task, fence) && task.status === 'running') {
            const children = s.tasks.filter(t => t.parentTaskId === task.id);
            task.dependencyIds = [...new Set([...task.dependencyIds, ...children.map(c => c.id)])];
            const requests = blockingRequests(s, task);
            if (failure) { task.status = item.controller.signal.aborted ? 'paused' : 'blocked'; task.reason = failure.code || failure.message; task.finishReason=failure.finishReason||null; }
            else if (requests.length) { const question = requests.find(r => ['blocked', 'escalated'].includes(r.status)); task.status = question ? 'waiting_human' : 'waiting_collaboration'; task.humanRequestId = question?.id; task.reason = question?.question || 'waiting for a versioned collaboration response'; }
            else if (task.purpose === 'team_chat') settleChat(s, task, finalText, emit, clock());
            else if(task.purpose==='project_coordination')runtime.projects.requests.settle(s,task,emit);
            else if (task.purpose === 'coordination') settleCoordination(s, task, emit, clock());
            else if (['discussion','discussion_summary'].includes(task.purpose))settleDiscussion(s,task,finalText,emit,clock());
            else if (task.pendingCollaborationUpdate) { task.status = 'ready'; task.reason = 'consume the committed collaboration response in a new attempt'; }
            else if (item.domainYield === 'input_refresh') { task.inputRefreshes = task.lastRefreshDigest === task.inputDigest ? (task.inputRefreshes || 0) + 1 : 1; task.lastRefreshDigest = task.inputDigest; task.status = task.inputRefreshes >= 3 ? 'blocked' : 'ready'; task.reason = task.status === 'blocked' ? 'unchanged inputs failed refresh three times; a corrected input or explicit intervention is required' : 'refresh the explicitly required input versions'; }
            else if (children.length) {
              const pending = children.some(t => t.status !== 'done' || t.outputVerified === false);
              const evidence = digest(children.map(({ id, taskVersion, status, artifactRefs }) => ({ id, taskVersion, status, artifactRefs })));
              task.noDeliveryTurns = pending ? 0 : task.lastNoDeliveryDigest === evidence ? (task.noDeliveryTurns || 0) + 1 : 1; task.lastNoDeliveryDigest = evidence;
              task.status = task.noDeliveryTurns >= 3 ? 'blocked' : 'waiting_dependencies'; task.reason = pending ? 'waiting for delegated work' : task.status === 'blocked' ? 'same dependency evidence produced no delivery in three turns' : 'dependent outputs are ready; a verified delivery is still required';
            } else { task.status = 'awaiting_submission'; task.reason = 'native response is not a verified delivery'; }
            task.runMs = Math.max(0, clock() - task.startedAt); task.response = finalText;
          }
          const effects = s.toolReceipts.filter(r => r.requestId === fence?.attemptId && ['started', 'unknown'].includes(r.state)).map(r => r.callId);
          if (effects.length && task && current(s, task, fence)) {
            task.pendingEffects = [...new Set([...(task.pendingEffects || []), ...effects])];
            if (task.status === 'done') { task.cleanupState = 'unknown'; s.execution.status = 'needs_attention'; }
            else { task.status = 'unknown'; task.held = true; }
          }
        }
        if(confirmed&&task&&current(s,task,fence)&&!['done','cancelled','unknown'].includes(task.status))for(const candidate of s.candidates.filter(c=>c.fence.taskId===task.id&&c.status!=='published'))if(candidate.fence.attemptId===task.attemptId)grantCandidateDraft(s,candidate);
        settleNativeMembers(s,{agentId:assignment.agentId,attemptId:fence?.attemptId},{confirmed,at:clock()});
        emit('task.turn_settled', { taskId, agentId: assignment.agentId, state: task?.status, error: failure?.code || null, finishReason: failure?.finishReason || null, confirmed, response: finalText });
      });
      active.delete(key);
    }
  }
  function auditOrphans() {
    if (clock() - lastAudit < 1000) return;
    lastAudit = clock();
    for (const execution of runtime.repository.list('execution')) {
      if (execution.status !== 'running' || runtime.recoveryOperations?.has(execution.id)) continue;
      if (runtime.projects && runtime.projects.raw(runtime.projects.projectFor('execution',execution.id))?.status !== 'active') continue;
      const snapshot = runtime.read(execution.id), orphans = snapshot.tasks.filter(task => {
        const agent = snapshot.agents.find(a => a.id === (task.ownerId || task.queuedAgentId));
        return ['running','queued'].includes(task.status) && !task.held && !agent?.contextRevoked && !active.has(keyOf(execution.id,task.id)) && audited.get(keyOf(execution.id,task.id)) !== admissionIdentity(task);
      });
      if (!orphans.length) continue;
      update(execution.id,'recovery.audit_started',(s,emit) => {
        for (const original of orphans) {
          audited.set(keyOf(execution.id,original.id),admissionIdentity(original));
          const task = s.tasks.find(t => t.id === original.id);
          task.automaticRecoveries = (task.automaticRecoveries || 0) + 1;
          // Repeated loss of ownership requires an explicit repair; never loop model turns.
          if (task.automaticRecoveries > 2) { task.held = true; task.holds = [...new Set([...(task.holds || []),'repeated_orphan'])]; }
          emit('recovery.audit_started',{taskId:task.id,attemptId:task.attemptId,automaticRecoveries:task.automaticRecoveries});
        }
      });
      void runtime.reconcileExecution(execution.id).catch(error => { controller.lastError = error; });
    }
  }
  function renewOwnedLeases(){
    const now=clock();
    for(const item of active.values()){
      if(!item.fence||item.controller.signal.aborted)continue;
      const task=runtime.read(item.executionId).tasks.find(t=>t.id===item.assignment.taskId);
      if(!current(null,task,item.fence)||task.status!=='running'||task.held||task.leaseExpiresAt>now+60000)continue;
      update(item.executionId,'task.lease_renewed',(s,emit)=>{
        const owned=s.tasks.find(t=>t.id===item.assignment.taskId);
        if(current(s,owned,item.fence)&&owned.status==='running'&&!owned.held){owned.leaseExpiresAt=now+Math.max(turnTimeoutMs+60000,180000);emit('task.lease_renewed',{taskId:owned.id,attemptId:item.fence.attemptId});}
      });
    }
  }
  function tick() {
    if (closing || runtime.closing) return;
    renewOwnedLeases();
    auditOrphans();
    if (runtime.unaccountedNative?.size) return;
    void runtime.projects?.channels.pump();
    void runtime.projects?.requests.pump();
    const processes = processGate.counts();
    if (processes.active + processes.queued >= processes.limit) return;
    for (const execution of runtime.repository.list('execution')) {
      if (!['running','paused','completed','cancelled','needs_attention'].includes(execution.status)) continue;
      if(runtime.projects&&runtime.projects.raw(runtime.projects.projectFor('execution',execution.id))?.status!=='active')continue;
      const snapshot = runtime.read(execution.id);
      if(discussionNeedsAdvance(snapshot))update(execution.id,'discussion.advanced',(s,emit)=>advanceDiscussion(s,emit));
      if (execution.status === 'running' && coordinationNeeded(snapshot).length) update(execution.id, 'collaboration.scheduled', (s, emit) => createCoordinationWork(s, emit, clock()));
      if (chatNeeded(snapshot).length) update(execution.id, 'team.chat_scheduled', (s, emit) => createChatWork(s, emit, clock()));
      const decisions = planDispatch(runtime.read(execution.id), observations(), clock());
      const denied = decisions.filter(d => (d.reason === 'dependency material is missing a shared grant' || d.reason.startsWith('consumed material producer changed')) && runtime.read(execution.id).tasks.find(t => t.id === d.workIds[0])?.reason !== d.reason);
      if (denied.length) update(execution.id, 'task.waiting_shared_input', (s, emit) => { for (const d of denied) { const t = s.tasks.find(t => t.id === d.workIds[0]); t.reason = d.reason; emit('task.waiting_shared_input', { taskId: t.id, reason: d.reason }); } });
      for (const decision of decisions.filter(d => d.resultingChange.dispatch)) {
        const key = keyOf(execution.id, decision.resultingChange.taskId);
        if (active.has(key)) continue;
        try {
          const assignment = reserve(execution.id, decision), item = { controller: new AbortController(), assignment, executionId: execution.id };
          active.set(key, item); item.promise = run(execution.id, assignment, item).catch(error => { item.error = error; active.delete(key); });
        } catch (error) { if (!['TASK_NOT_READY', 'AGENT_BUSY'].includes(error.code)) controller.lastError = error; }
      }
    }
  }
  const controller = {
    active, quarantined, observations, adapter, processGate,
    hasActive: (executionId, taskId) => active.has(keyOf(executionId, taskId)),
    hasQuarantined: (executionId, taskId) => quarantined.has(keyOf(executionId, taskId)),
    releaseQuarantined(executionId, taskId) {
      const key = keyOf(executionId, taskId), item = quarantined.get(key); if (!item) return;
      item.modelPermit?.release(); item.processPermit?.release(); quarantined.delete(key);
    },
    async start() { if (started) return; started = true; closing = false; timer = setInterval(tick, pollMs); tick(); },
    async cancelTasks(executionId, taskIds) {
      const selected = [...active.values()].filter(x => x.executionId === executionId && taskIds.includes(x.assignment.taskId));
      const receipts = await Promise.all(selected.map(async item => {
        item.controller.abort();
        let receipt;
        try { receipt = item.session ? await adapter.cancel({ session: item.session, requestId: item.fence.attemptId }) : { state: 'cancelled_queued', pendingEffects: [] }; }
        catch (error) { receipt = { state: 'unknown', pendingEffects: error.pendingEffects || [] }; }
        await item.promise; return { taskId: item.assignment.taskId, ...receipt };
      }));
      return receipts;
    },
    async close() {
      closing = true; clearInterval(timer);
      for (const item of active.values()) item.controller.abort();
      await Promise.all([...active.values()].map(item => item.promise));
      if (quarantined.size) fail('RECONCILE_REQUIRED', 'Unconfirmed native processes still hold admission');
      await adapter.close?.();
    },
  };
  runtime.executor = controller;
  return controller;
}

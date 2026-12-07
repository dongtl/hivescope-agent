import {settledBusinessStatus} from './team-chat.mjs';
import {settleNativeMembers} from '../harness/native-members.mjs';
import {stalledWork} from './work-state.mjs';
import { newId } from './organization.mjs';
/** Never kill by persisted PID. Adapter inspection must supply positive stop evidence. */
export function reconcileExecution(runtime, executionId, options = {}) {
  if (runtime.closing || runtime.closed) return Promise.reject(Object.assign(new Error('Runtime is closing'), { code: 'RUNTIME_CLOSING' }));
  runtime.recoveryOperations ??= new Map(); runtime.pendingRecoveries ??= new Set(); runtime.recoveryQuarantine ??= new Map();
  runtime.recoveryAbort ??= new AbortController();
  if (runtime.recoveryOperations.has(executionId)) return runtime.recoveryOperations.get(executionId);
  const promise = recover(runtime, executionId, options);
  runtime.recoveryOperations.set(executionId, promise); runtime.pendingRecoveries.add(promise);
  const finish = () => { runtime.pendingRecoveries.delete(promise); runtime.recoveryOperations.delete(executionId); };
  void promise.then(finish, finish); return promise;
}
async function recover(runtime, executionId, { adapter = runtime.executor?.adapter, processGate = runtime.executor?.processGate } = {}) {
  const report = { executionId, restored: [], replaced: [], cleaned: [], unknown: [], preservedArtifacts: runtime.snapshot(executionId).artifacts.length };
  const original = runtime.snapshot(executionId),childStops=new Map();
  for (const task of original.tasks.filter(t => ['running', 'queued', 'quiescing', 'unknown'].includes(t.status) || (t.status === 'done' && (t.nativeStopConfirmed === false || t.cleanupState === 'unknown')) || t.pendingEffects?.length)) {
    if (runtime.executor?.hasActive(executionId, task.id)) continue;
    const agent = original.agents.find(a => a.id === task.ownerId || a.id === task.queuedAgentId || (!task.ownerId && a.id === task.preferredAgentId));
    if (task.status === 'queued') {
      runtime.update(executionId, { kind: 'recovery.queued' }, (s, emit) => {
        const t = s.tasks.find(t => t.id === task.id), a = s.agents.find(a => a.id === agent?.id);
        t.status = t.held ? 'paused' : t.dependencyIds.length ? 'waiting_dependencies' : 'ready'; t.queuedAgentId = null;
        if (a) { a.status = 'idle'; a.taskId = null; }
        emit('recovery.queued', { taskId: t.id, agentId: a?.id, reason: 'no native attempt was started' });
      }); report.restored.push(task.id); continue;
    }
    const ref = agent?.sessionRef || (agent ? { adapter: 'deepseek', agentId: agent.id, activationId: agent.activationId, scopeId: agent.scopeId, nativeSessionId: 'hive-' + agent.activationId, homeRef: agent.activationId + '/native' } : null);
    let inspection;
    try { inspection = ref && await adapter?.inspectSession?.(ref, { requestId: task.attemptId }); } catch { inspection = null; }
    childStops.set(task.id,{agentId:agent?.id,attemptId:task.attemptId,confirmed:inspection?.state==='stopped'});
    const effects = original.toolReceipts.filter(r => r.requestId === task.attemptId && ['started', 'unknown'].includes(r.state));
    for(const callId of task.pendingEffects||[]){
      const receipt=original.toolReceipts.find(r=>r.callId===callId&&r.scopeId===task.scopeId&&(!task.attemptId||r.requestId===task.attemptId));
      if(!receipt||!['succeeded','failed'].includes(receipt.state)){if(!effects.some(r=>r.callId===callId))effects.push(receipt||{callId});}
    }
    const key = JSON.stringify([executionId, task.id]);
    runtime.unaccountedNative ??= new Set();
    if (inspection?.state === 'stopped') runtime.unaccountedNative.delete(key);
    else if (!runtime.executor?.hasQuarantined(executionId, task.id) && !runtime.recoveryQuarantine.has(key)) runtime.unaccountedNative.add(key);
    if (inspection?.state === 'stopped') {
      runtime.executor?.releaseQuarantined(executionId, task.id);
      runtime.recoveryQuarantine.get(key)?.permit.release(); runtime.recoveryQuarantine.delete(key);
    }
    if (inspection?.state !== 'stopped' || effects.length) {
      runtime.update(executionId, { kind: 'recovery.unknown' }, (s, emit) => {
        const t = s.tasks.find(t => t.id === task.id);
        if (t.status === 'done') { t.cleanupState = 'unknown'; s.execution.status = 'needs_attention'; }
        else { t.status = 'unknown'; t.held = true; t.leaseId = null; t.leaseExpiresAt = 0; }
        t.nativeStopConfirmed = inspection?.state === 'stopped'; t.pendingEffects = effects.map(e => e.callId);
        const a = s.agents.find(a => a.id === agent?.id); if (a) a.status = 'quarantined';
        for (const effect of s.toolReceipts.filter(r => effects.some(e => e.id === r.id))) effect.state = 'unknown';
        emit('recovery.unknown', { taskId: t.id, agentId: agent?.id || null, nativeStopConfirmed: t.nativeStopConfirmed, pendingEffects: t.pendingEffects, question: t.nativeStopConfirmed ? '请核实这些工具操作是否完成，再继续任务。' : '原执行进程尚未确认停止，需要先核实运行状态。' });
      }); report.unknown.push(task.id); continue;
    }
    if(task.pendingEffects?.length&&!['running','quiescing','unknown','done'].includes(task.status)){
      runtime.update(executionId,{kind:'native.effects_settled'},(s,emit)=>{const t=s.tasks.find(t=>t.id===task.id);t.pendingEffects=[];t.effectsReconciled=true;t.nativeStopConfirmed=true;emit('native.effects_settled',{taskId:t.id,callIds:task.pendingEffects,proof:'terminal-receipts-and-native-stop',statusPreserved:t.status});});report.cleaned.push(task.id);continue;
    }
    if (task.status === 'done') {
      runtime.update(executionId, { kind: 'recovery.delivery_cleanup' }, (s, emit) => {
        const t = s.tasks.find(t => t.id === task.id), a = s.agents.find(a => a.id === agent?.id);
        t.nativeStopConfirmed = true; t.cleanupState = 'settled';t.pendingEffects=[];t.effectsReconciled=true;
        if (a) { a.status = 'idle'; a.taskId = null; }
        if (s.execution.status === 'needs_attention') s.execution.status = s.tasks.every(t => ['done', 'cancelled'].includes(t.status)) ? 'completed' : 'running';
        emit('recovery.delivery_cleanup', { taskId: task.id, agentId: a?.id, deliveryPreserved: true });
      }); report.cleaned.push(task.id); continue;
    }
    let restored, replacement = false, permit, confirmed = false;
    try {
      permit = await processGate?.acquire('restore-' + agent.id, { runId: executionId, signal: runtime.recoveryAbort.signal });
      restored = await adapter.resume(ref);
      restored = await adapter.checkpoint(restored); confirmed = true;
    } catch (error) {
      let stopped;
      try { stopped = await adapter?.inspectSession?.(ref, { requestId: task.attemptId }); } catch {}
      confirmed = stopped?.state === 'stopped';
      replacement = confirmed && ['SESSION_MISSING', 'SESSION_CORRUPT'].includes(error.code);
      if (!replacement) {
        runtime.update(executionId, { kind: 'recovery.blocked' }, (s, emit) => { const t = s.tasks.find(t => t.id === task.id); t.status = 'unknown'; t.held = true; t.nativeStopConfirmed = confirmed; t.leaseId = null; t.leaseExpiresAt = 0; emit('recovery.blocked', { taskId: t.id, error: error.code || 'RESTORE_FAILED', confirmed }); }); report.unknown.push(task.id); continue;
      }
    } finally { if (confirmed) permit?.release(); else if (permit) runtime.recoveryQuarantine.set(key, { executionId, taskId: task.id, agentId: agent.id, permit }); }
    runtime.update(executionId, { kind: replacement ? 'agent.replaced' : 'session.native_restored' }, (s, emit) => {
      const t = s.tasks.find(t => t.id === task.id), old = s.agents.find(a => a.id === agent.id);
      if (replacement) {
        const successor = { id: newId('agent'), name: old.name, role: old.role, teamId: old.teamId, scopeId: old.scopeId, capabilities: old.capabilities, activationId: newId('activation'), predecessorId: old.id, status: 'idle', createdAt: runtime.clock() };
        old.status = 'lost'; old.successorId = successor.id; s.agents.push(successor);
        const team = s.teams.find(team => team.leadId === old.id); if (team) team.leadId = successor.id;
        for (const assigned of s.tasks) if (assigned.preferredAgentId === old.id) assigned.preferredAgentId = successor.id;
        emit('agent.replaced', { agentId: successor.id, predecessorId: old.id, teamId: old.teamId, taskId: t.id, reason: 'native_session_missing' });
      } else { old.status = 'idle'; old.taskId = null; old.sessionRef = restored; emit('session.native_restored', { agentId: old.id, taskId: t.id, nativeSessionId: restored.nativeSessionId }); }
      t.status = t.held ? 'paused' : t.dependencyIds.length ? 'waiting_dependencies' : 'ready'; t.ownerId = null; t.attemptId = null; t.leaseId = null; t.leaseExpiresAt = 0; t.nativeStopConfirmed = true;t.pendingEffects=[];t.effectsReconciled=true;
    });
    (replacement ? report.replaced : report.restored).push(task.id);
  }
  const pendingControls = runtime.snapshot(executionId).controls.filter(c => ['requested', 'quiescing', 'unknown'].includes(c.state) && !c.taskIds.some(id => runtime.executor?.hasActive(executionId, id)));
  if (pendingControls.length) runtime.update(executionId, { kind: 'control.recovered' }, (s, emit) => {
    for (const control of s.controls.filter(c => pendingControls.some(p => p.id === c.id))) {
      const tasks = s.tasks.filter(t => control.taskIds.includes(t.id));
      const unknown = tasks.some(t => t.status === 'unknown' || (control.runningTaskIds?.includes(t.id) && !t.nativeStopConfirmed));
      control.state = unknown ? 'unknown' : 'settled';
      if (!unknown) for (const task of tasks) {
        if (control.action === 'revise') { task.holds = (task.holds || []).filter(id => id !== control.id); task.held = Boolean(task.holds.length); task.status = task.held ? 'paused' : task.dependencyIds.length ? 'waiting_dependencies' : 'ready'; }
        else task.status = control.action === 'cancel' ? 'cancelled' : 'paused';
      }
      if (control.target.kind === 'execution') s.execution.status = unknown ? 'needs_attention' : control.action === 'cancel' ? 'cancelled' : control.action === 'revise' ? 'running' : 'paused';
      emit('control.recovered', { controlId: control.id, action: control.action, state: control.state });
    }
  });
  const observed=runtime.read(executionId).agents.filter(a=>a.observedNative&&['working','unknown'].includes(a.status)&&!runtime.executor?.hasActive(executionId,a.taskId));
  if(observed.length)runtime.update(executionId,{kind:'native.children_reconciled'},s=>{
    for(const child of observed){const oldTask=original.tasks.find(t=>t.id===child.taskId&&t.attemptId===child.nativeAttemptId),inspection=childStops.get(child.taskId);const confirmed=inspection?.attemptId===child.nativeAttemptId?inspection.confirmed:oldTask?.nativeStopConfirmed===true;settleNativeMembers(s,{agentId:child.nativeRootAgentId,attemptId:child.nativeAttemptId},{confirmed,at:runtime.clock()});}
  });
  if(['running','needs_attention'].includes(runtime.read(executionId).execution.status)&&(stalledWork(runtime.read(executionId))||settledBusinessStatus(runtime.read(executionId))))runtime.update(executionId,{kind:'execution.status_reconciled'},()=>{});
  return report;
}

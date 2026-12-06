/** Native observations plus committed replies; never another execution controller. */
export function conversationActivity(state, { active, queued, now = Date.now(), staleAfterMs = 60000, continuingWorkCount = 0 } = {}) {
  const users = state.messages.filter(m => m.role === 'user');
  const message = (active?.messageId && users.find(m => m.id === active.messageId)) || users.find(m => m.status === 'running') || users.at(-1);
  const observation = message?.activityObservation, current = Boolean(active && message?.status === 'running');
  const calls = current ? Object.values(observation?.modelCalls || {}) : [], tools = current ? Object.values(observation?.toolCalls || {}) : [], modelQueue = current ? Object.values(observation?.modelQueue || {}) : [];
  const related = item => item.requestId ? item.requestId === message?.attemptId : item.messageId === message?.id;
  const revision = state.conversation.permissions?.revision ?? state.conversation.permissionRevision ?? 0;
  const approvals = (state.approvals || []).filter(a => related(a) && (a.state === 'unknown' || a.state === 'pending' && a.permissionRevision === revision && (!a.expiresAt || a.expiresAt > now)));
  const question = (state.questions || []).find(q => q.status === 'pending' && related(q));
  const unknown = message?.status === 'unknown' || approvals.some(a => a.state === 'unknown') || (state.toolReceipts || []).some(r => r.receipt?.requestId === message?.attemptId && r.receipt.state === 'unknown');
  const queuedMessages = queued ?? users.filter(m => m.status === 'queued').length;
  let phase = 'idle';
  if (unknown) phase = 'unknown';
  else if (message?.status === 'failed') phase = 'failed';
  else if (message?.status === 'interrupted') phase = 'paused';
  else if (current) phase = active?.controller?.signal.aborted ? 'stopping' : approvals.length || question ? 'waiting_human' : tools.length ? 'tool' : calls.length || observation?.logicalModelActive ? 'model' : modelQueue.length || !message.nativeStarted ? 'queued' : 'waiting_team';
  else if (queuedMessages) phase = 'queued';
  else if (message?.status === 'completed') phase = 'completed';
  const operation = tools.at(-1), startedAt = operation?.at ?? calls.at(-1)?.at ?? modelQueue.at(-1)?.at ?? message?.startedAt ?? message?.createdAt;
  const lastProgressAt = observation?.at ?? message?.createdAt ?? 0;
  return { phase, reason: message?.error?.code || phase, messageId: message?.id, lastProgressAt, startedAt, stale: Boolean(current && lastProgressAt && now - lastProgressAt > staleAfterMs), operation, modelRequests: current && observation?.logicalModelActive ? null : calls.length, queuedMessages, continuingWorkCount };
}

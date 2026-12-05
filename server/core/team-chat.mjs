import { randomUUID } from 'node:crypto';
import { digest, fail } from './contracts.mjs';
export function businessComplete(snapshot) { const tasks=snapshot.tasks.filter(t=>!['team_chat','project_coordination'].includes(t.purpose));return tasks.length>0&&tasks.every(t=>['done','cancelled'].includes(t.status)||(t.successorTaskId&&tasks.some(n=>n.id===t.successorTaskId&&n.status==='done'))); }
export function retryChat(snapshot, messageId, emit) {
  const source=snapshot.messages.find(m=>m.id===messageId&&m.sender.kind==='human'),task=snapshot.tasks.find(t=>t.purpose==='team_chat'&&t.chatMessageId===messageId);
  if(!source||!task)fail('TASK_NOT_FOUND');
  if(source.replyHandled||['ready','queued','running'].includes(task.status))return {messageId,taskId:task.id,state:task.status};
  if(!task.nativeStopConfirmed||task.status==='unknown'||task.pendingEffects?.length)fail('RECONCILE_REQUIRED');
  if(task.held||task.holds?.length)fail('CONTROL_PENDING','请先恢复这个范围的沟通');
  task.taskVersion++;task.inputDigest=digest({goal:task.goal,messageId,revision:task.taskVersion});task.status='ready';task.reason=null;task.ownerId=null;task.attemptId=null;task.leaseId=null;task.leaseExpiresAt=null;
  emit('team.chat_retried',{taskId:task.id,messageId});return {messageId,taskId:task.id,state:task.status};
}
export function chatNeeded(snapshot) {
  return snapshot.messages.filter(m => m.sender?.kind === 'human' && m.replyRequested && !m.replyHandled && !snapshot.tasks.some(t => t.chatMessageId === m.id));
}
export function createChatWork(snapshot, emit, now) {
  for (const message of chatNeeded(snapshot)) {
    const team = snapshot.teams.find(t => t.id === message.teamId), goal = message.text;
    const task = { id: 'task_' + randomUUID(), title: message.locale==='en'?'Respond to team chat':'回应组内沟通', goal, purpose: 'team_chat', chatMessageId: message.id, ...(message.locale?{locale:message.locale}:{}), teamId: team.id, scopeId: team.scopeId, preferredAgentId: team.leadId, dependencyIds: [], inputs: [], acceptance: { kind: 'conversation', messageId: message.id }, capabilities: ['file.read','file.list'], writeHints: [], taskVersion: 1, inputDigest: digest({ goal, messageId: message.id }), status: 'ready', ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, createdAt: now };
    snapshot.tasks.push(task); emit('team.chat_queued', { taskId: task.id, messageId: message.id, teamId: team.id });
  }
}
export function settleChat(snapshot, task, text, emit, now) {
  const source = snapshot.messages.find(m => m.id === task.chatMessageId);
  if (!source || !text.trim()) { task.status = 'blocked'; task.reason = '模型没有返回可显示的组内回答'; return; }
  if (!source.replyHandled) {
    const agent = snapshot.agents.find(a => a.id === task.ownerId);
    const reply = { id: 'message_' + randomUUID(), channel: source.channel || 'team', teamId: task.teamId, sender: { kind: 'agent', id: agent.id, scopeId: agent.scopeId }, text, replyTo: source.id, createdAt: now };
    snapshot.messages.push(reply); source.replyHandled = true; task.completionReceipt = { messageId: reply.id, replyTo: source.id, verifiedBy: 'native-conversation-response' }; emit('team.message', reply);
  }
  task.status = 'done'; task.outputVerified = true; task.artifactRefs = []; task.finishedAt = now;
  if (snapshot.execution.status === 'running' && businessComplete(snapshot)) { snapshot.execution.status = 'completed'; snapshot.execution.finishedAt = now; emit('execution.completed', { executionId: snapshot.execution.id }); }
}

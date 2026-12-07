import { randomUUID } from 'node:crypto';
import { digest, fail } from './contracts.mjs';
const copyRefs=refs=>refs.map(({kind,id,version,digest})=>({kind,id,version,digest}));
export function businessComplete(snapshot) { const tasks=snapshot.tasks.filter(t=>!['team_chat','project_coordination'].includes(t.purpose));return tasks.length>0&&tasks.every(t=>['done','cancelled'].includes(t.status)||(t.successorTaskId&&tasks.some(n=>n.id===t.successorTaskId&&n.status==='done'))); }
export function settledBusinessStatus(snapshot){
 if(!businessComplete(snapshot)||snapshot.tasks.some(t=>t.cleanupState==='unknown'))return null;
 const business=snapshot.tasks.filter(t=>!['team_chat','project_coordination'].includes(t.purpose)),ids=new Set(business.map(t=>t.id)),roots=business.filter(t=>!t.parentTaskId||!ids.has(t.parentTaskId));
 return roots.some(t=>t.status==='cancelled')?'cancelled':'completed';
}
export function retryChat(snapshot, messageId, emit) {
  const source=snapshot.messages.find(m=>m.id===messageId&&m.sender.kind==='human'),tasks=snapshot.tasks.filter(t=>t.purpose==='team_chat'&&t.chatMessageId===messageId);
  if(!source||!tasks.length)fail('TASK_NOT_FOUND');if(source.replyCancelled)fail('CHAT_CANCELLED','Send a new message to restart cancelled communication');
  const pending=tasks.filter(t=>t.status!=='done');
  if(source.replyHandled||pending.some(t=>['ready','queued','running'].includes(t.status)))return {messageId,taskId:tasks[0].id,state:pending[0]?.status||'done'};
  if(pending.some(t=>!t.nativeStopConfirmed||t.status==='unknown'||t.pendingEffects?.length))fail('RECONCILE_REQUIRED');
  if(pending.some(t=>t.held||t.holds?.length))fail('CONTROL_PENDING','请先恢复这个范围的沟通');
  for(const task of pending){task.taskVersion++;task.inputDigest=digest({goal:task.goal,messageId,recipientId:task.chatRecipientId,refs:task.chatMaterialRefs,revision:task.taskVersion});task.status='ready';task.reason=null;task.ownerId=null;task.attemptId=null;task.leaseId=null;task.leaseExpiresAt=null;emit('team.chat_retried',{taskId:task.id,messageId});}
  return {messageId,taskId:tasks[0].id,state:pending[0]?.status||'done'};
}
export function cancelChat(snapshot,messageId,emit,now){
 const source=snapshot.messages.find(m=>m.id===messageId&&m.sender.kind==='human');if(!source)fail('SCOPE_DENIED');
 const tasks=snapshot.tasks.filter(t=>t.chatMessageId===messageId);
 if(tasks.some(t=>['running','queued','quiescing','unknown'].includes(t.status)))fail('CONTROL_PENDING','Stop the original task and confirm its receipt first');
 if(source.replyHandled)return {messageId,state:'replied'};
 source.replyCancelled=true;source.cancelledAt=now;
 for(const task of tasks.filter(t=>t.status!=='done')){task.status='cancelled';task.nativeStopConfirmed=true;task.finishedAt=now;}
 emit('team.chat_cancelled',{messageId,taskIds:tasks.map(t=>t.id)});return {messageId,state:'cancelled'};
}
export function chatNeeded(snapshot) {
  return snapshot.messages.filter(m => m.sender?.kind === 'human' && m.replyRequested && !m.replyHandled && !m.replyCancelled && !snapshot.tasks.some(t => t.chatMessageId === m.id));
}
export function createChatWork(snapshot, emit, now) {
  for (const message of chatNeeded(snapshot)) {
    const team = snapshot.teams.find(t => t.id === message.teamId), goal = message.text;
    for(const recipientId of message.recipientIds?.length?message.recipientIds:[team.leadId]){
      if(snapshot.agents.find(a=>a.id===recipientId)?.observedNative)continue;
      const task = { id: 'task_' + randomUUID(), title: message.locale==='en'?'Respond to team chat':'回应组内沟通', goal, purpose: 'team_chat', chatMessageId: message.id,chatRecipientId:recipientId,...(message.materialRefs!==undefined?{chatMaterialRefs:copyRefs(message.materialRefs)}:{}), ...(message.locale?{locale:message.locale}:{}), teamId: team.id, scopeId: team.scopeId, preferredAgentId: recipientId, dependencyIds: [], inputs: message.materialRefs?copyRefs(message.materialRefs):[], acceptance: { kind: 'conversation', messageId: message.id }, capabilities: ['file.read','file.list'], writeHints: [], taskVersion: 1, inputDigest: digest({ goal, messageId: message.id,recipientId,materialRefs:message.materialRefs }), status: 'ready', ownerId: null, attemptId: null, leaseId: null, leaseExpiresAt: null, createdAt: now };
      snapshot.tasks.push(task); emit('team.chat_queued', { taskId: task.id, messageId: message.id, teamId: team.id,agentId:recipientId });
    }
  }
}
export function settleChat(snapshot, task, text, emit, now) {
  const source = snapshot.messages.find(m => m.id === task.chatMessageId);
  if (!source || !text.trim()) { task.status = 'blocked'; task.reason = '模型没有返回可显示的组内回答'; return; }
  if(source.replyCancelled){task.status='cancelled';return;}
  if (!task.completionReceipt) {
    const agent = snapshot.agents.find(a => a.id === task.ownerId);
    const reply = { id: 'message_' + randomUUID(), channel: source.channel || 'team', teamId: task.teamId, sender: { kind: 'agent', id: agent.id, scopeId: agent.scopeId }, text, replyTo: source.id, createdAt: now };
    snapshot.messages.push(reply); task.completionReceipt = { messageId: reply.id, replyTo: source.id, verifiedBy: 'native-conversation-response' }; emit('team.message', reply);
  }
  task.status = 'done'; task.outputVerified = true; task.artifactRefs = []; task.finishedAt = now;
  source.repliedRecipientIds=[...new Set([...(source.repliedRecipientIds||[]),task.chatRecipientId||task.preferredAgentId])];
  source.replyHandled=snapshot.tasks.filter(t=>t.chatMessageId===source.id).every(t=>t.status==='done');
  if (snapshot.execution.status === 'running' && businessComplete(snapshot)) { snapshot.execution.status = 'completed'; snapshot.execution.finishedAt = now; emit('execution.completed', { executionId: snapshot.execution.id }); }
}

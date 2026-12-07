import {digest,fail} from '../core/contracts.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
import {recordNativeEffect,recordNativeStop} from './effects.mjs';
import {nativeEffectGroups,reviewNativeEffects} from './review.mjs';

const defaults={preset:'workspace-write',revision:0,state:'ready',applied:null};
const shipped=['read-only','workspace-write','danger-full-access'].map(value=>({value,name:value}));
const identity=c=>Object.fromEntries(['conversationId','executionId','taskId','agentId','activationId','scopeId','nativeSessionId','requestId','revision','preset'].filter(k=>c[k]!==undefined).map(k=>[k,c[k]]));
const outcomes=new Set(['allowed-once','rejected','cancelled']);
const activeApproval=a=>['pending','decided'].includes(a.state);

/** Durable conversation routing for the official runtime's one-operation approvals. */
export class ConversationPermissions {
 constructor({service,approvalTimeoutMs=3600000}){this.service=service;this.persistence=service.persistence;this.repository=service.repository;this.waiters=new Map();this.changes=new Map();this.approvalTimeoutMs=approvalTimeoutMs;}
 state(id){return {...defaults,...this.persistence.load(id).conversation.permissions};}
 settings(s){return {...defaults,...s.conversation.permissions,options:s.conversation.permissionCatalog?.options||shipped,catalogVerified:Boolean(s.conversation.permissionCatalog),pendingCount:s.approvals.filter(a=>a.state==='pending').length};}
 snapshot(id){return this.settings(this.persistence.load(id));}
 effects(id){return nativeEffectGroups(this.service,id);}
 reviewEffects(id,input){return reviewNativeEffects(this.service,id,input);}
 async recheckEffects(id){await this.service.reconcile(id);for(const executionId of this.persistence.load(id).conversation.executionIds){try{await this.service.runtime.reconcileExecution(executionId);}catch{}}return {groups:this.effects(id)};}
 assertReady(id){const p=this.state(id);if(p.state!=='ready')fail('PERMISSION_CHANGE_PENDING','权限切换尚未确认，请先查看权限设置。');return p;}
 assertContext(context){const p=this.assertReady(context.conversationId);if(p.revision!==context.revision)fail('APPROVAL_STALE','权限版本已经变化。');context.assertCurrent?.();return p;}
 host(resolveOwner){return {
  context:async session=>{const owner=await resolveOwner(session),p=this.assertReady(owner.conversationId);owner.assertCurrent?.();return {...owner,preset:owner.readOnly?'read-only':p.preset,revision:p.revision,assertModelCurrent:()=>{if(this.assertReady(owner.conversationId).revision!==p.revision)fail('APPROVAL_STALE');(owner.assertModelSourceCurrent||owner.assertCurrent)?.();}};},
  catalog:async(session,catalog)=>{const owner=await resolveOwner(session,{allowIdle:true});this.catalog(owner.conversationId,catalog);},
  applied:(context,receipt)=>this.applied(context,receipt),
  authorize:async(context,call)=>{this.assertContext(context);const decision=await context.authorizeNative?.(call)||{kind:'allow'};this.assertContext(context);return decision;},
  request:(context,request,options)=>this.request(context,request,options),
  question:(context,request,options)=>this.question(context,request,options),
  delivered:(context,id,receipt)=>this.delivered(context,id,receipt),
  nativeEffect:(context,call)=>this.nativeEffect(context,call),
  stopped:context=>{if(context.executionId||context.conversationId)recordNativeStop({runtime:this.service.runtime,persistence:this.persistence},context);},
 };}
 catalog(id,catalog){if(JSON.stringify(this.persistence.load(id).conversation.permissionCatalog)===JSON.stringify(catalog))return;this.persistence.mutate(id,'permissions.catalog',(s,emit)=>{s.conversation.permissionCatalog=structuredClone(catalog);emit('permissions.catalog',{count:catalog.options.length});});}
 applied(context,receipt){
  this.assertContext(context);if(receipt.verified!==true||receipt.preset!==context.preset)fail('PERMISSION_NOT_CONFIRMED');this.persistence.mutate(context.conversationId,'permissions.confirmed',(s,emit)=>{
   const confirmed={...identity(context),preset:receipt.preset,verified:receipt.verified===true,profile:receipt.profile,workingDirectory:receipt.workingDirectory,events:receipt.events||[],at:Date.now()};
   s.conversation.permissionSessions||={};s.conversation.permissionSessions[context.activationId]=confirmed;
   if(!context.executionId)s.conversation.permissions={...defaults,...s.conversation.permissions,applied:confirmed};
   if(receipt.catalog)s.conversation.permissionCatalog=receipt.catalog;
   emit('permissions.confirmed',{agentId:context.agentId,executionId:context.executionId,preset:receipt.preset,revision:context.revision});
  });
 }
 async change(id,input){
  clientIdentity(input.clientId);if(!Number.isSafeInteger(input.expectedRevision)||typeof input.preset!=='string'||input.preset==='custom')fail('INVALID_PERMISSION','请选择可用权限预设。');
  const requested=digest({preset:input.preset,expectedRevision:input.expectedRevision}),key=id+':'+input.clientId,s=this.persistence.load(id),prior=s.permissionChanges.find(o=>o.id===input.clientId);
  if(prior){if(prior.requestDigest!==requested)fail('IDEMPOTENCY_CONFLICT');if(prior.state==='complete')return prior.result;if(this.changes.has(key))return this.changes.get(key);fail(prior.errorCode||'PERMISSION_CHANGE_PENDING','这次切换没有得到完整确认，请重新检查权限状态。');}
  const p=this.state(id);if(p.revision!==input.expectedRevision)fail('PERMISSION_CONFLICT','权限已在其他窗口更新，请刷新后重试。');if(p.state==='changing')fail('PERMISSION_CHANGE_PENDING');
  if(!this.snapshot(id).options.some(o=>o.value===input.preset))fail('INVALID_PERMISSION','当前原生环境未提供这个权限预设。');
  this.persistence.mutate(id,'permissions.changing',(s,emit)=>{
   s.permissionChanges.push({id:input.clientId,requestDigest:requested,state:'pending',preset:input.preset,createdAt:Date.now()});
   s.conversation.permissions={...p,preset:input.preset,revision:p.revision+1,state:'changing'};
   for(const a of s.approvals.filter(activeApproval)){a.state='cancelled';a.outcome='cancelled';a.cancelReason='permission_changed';a.finishedAt=Date.now();}
   emit('permissions.changing',{preset:input.preset,revision:p.revision+1});
  });
  this.withdrawWaiters(id);const operation=this.finishChange(id,input).finally(()=>this.changes.delete(key));this.changes.set(key,operation);return operation;
 }
 async finishChange(id,input){
  let session;
  try{
   await this.service.interrupt(id);if(this.service.quarantined.has(id))fail('RECONCILE_REQUIRED','原执行进程的停止状态尚未确认。');
   const runtime=this.service.runtime,c=this.persistence.load(id).conversation,executions=c.executionIds.map(x=>{try{return runtime.read(x);}catch{return null;}}).filter(Boolean);
   for(const s of executions)if(!['done','cancelled','paused'].includes(s.execution.status))await runtime.requestControl({executionId:s.execution.id,target:{kind:'execution',id:s.execution.id},action:'pause',commandId:'permission-pause-'+input.clientId+'-'+s.execution.id,actor:{kind:'human',id:'local-user',scopeId:this.persistence.load(id).scope.id}});
   await Promise.allSettled([...(runtime.pendingControls||[])]);
   for(const s of executions){const receipts=await runtime.executor?.cancelTasks(s.execution.id,s.tasks.map(t=>t.id))||[];if(receipts.some(r=>r.state==='unknown'))fail('RECONCILE_REQUIRED','协作进程的停止状态尚未确认。');}
   for(const s of executions){const current=runtime.read(s.execution.id);if(current.tasks.some(t=>t.status==='unknown'||t.nativeStopConfirmed===false))fail('RECONCILE_REQUIRED','协作工作仍有未确认的执行结果。');}
   const master=this.persistence.load(id).conversation.master;if(!this.service.adapter.configurePermissions)fail('PERMISSIONS_NOT_CONNECTED','当前适配器未提供官方权限接口。');
   session=master.sessionRef?await this.service.adapter.resume(master.sessionRef):await this.service.adapter.openSession({agentId:master.agentId,activationId:master.activationId,scopeId:master.scopeId});
   const receipt=await this.service.adapter.configurePermissions({session,preset:input.preset});if(receipt.verified!==true||receipt.preset!==input.preset)fail('PERMISSION_NOT_CONFIRMED');
   const saved=await this.service.adapter.checkpoint(session);session=null;
   return this.persistence.mutate(id,'permissions.changed',(s,emit)=>{
    s.conversation.master.sessionRef=saved;s.conversation.permissions={...s.conversation.permissions,state:'ready',errorCode:null,applied:{preset:receipt.preset,revision:s.conversation.permissions.revision,nativeSessionId:receipt.nativeSessionId,profile:receipt.profile,verified:true,events:receipt.events||[],at:Date.now()}};
    if(receipt.catalog)s.conversation.permissionCatalog=receipt.catalog;
    const result=this.settings(s),op=s.permissionChanges.find(o=>o.id===input.clientId);op.state='complete';op.result=result;emit('permissions.changed',{preset:input.preset,revision:result.revision});return result;
   }).result;
  }catch(error){
   if(session)await this.service.adapter.checkpoint(session).catch(()=>{});
   this.persistence.mutate(id,'permissions.blocked',(s,emit)=>{s.conversation.permissions={...defaults,...s.conversation.permissions,state:'blocked',errorCode:error.code||'NATIVE_ERROR'};const op=s.permissionChanges.find(o=>o.id===input.clientId);op.state='failed';op.errorCode=error.code||'NATIVE_ERROR';emit('permissions.blocked',{code:op.errorCode});});throw error;
  }
 }
 request(context,request,{signal}={}){
  this.assertContext(context);if(signal?.aborted)return Promise.resolve({outcome:'cancelled'});
  if(request.rootSessionId!==context.nativeSessionId||request.requestId!==context.requestId||typeof request.approvalId!=='string'||typeof request.toolName!=='string')fail('APPROVAL_SCOPE_MISMATCH');
  if(request.cwd!==undefined&&typeof request.cwd!=='string')fail('APPROVAL_SCOPE_MISMATCH');
  const id=context.conversationId,requestDigest=digest({context:identity(context),sessionId:request.sessionId,toolName:request.toolName,kind:request.kind||'approval',questions:request.questions||null,callId:request.callId||null,arguments:request.arguments??null,reason:request.reason||null,...(request.cwd!==undefined?{cwd:request.cwd}:{})});
  const before=this.persistence.load(id).approvals.find(a=>a.id===request.approvalId);if(before){if(before.requestDigest!==requestDigest)fail('IDEMPOTENCY_CONFLICT');fail('APPROVAL_RESOLVED','同一原生请求不能重新获得批准。');}
  this.persistence.mutate(id,'approval.requested',(s,emit)=>{s.approvals.push({id:request.approvalId,...identity(context),kind:request.kind||'approval',questions:request.questions,permissionRevision:context.revision,nativeSessionId:request.sessionId,rootSessionId:request.rootSessionId,toolName:request.toolName,callId:request.callId,arguments:request.arguments,...(request.cwd!==undefined?{cwd:request.cwd}:{}),reason:request.reason,requestDigest,state:'pending',createdAt:Date.now(),expiresAt:Date.now()+this.approvalTimeoutMs});emit('approval.requested',{approvalId:request.approvalId,executionId:context.executionId,taskId:context.taskId,toolName:request.toolName});});
  return new Promise(resolve=>{
   const waiter={conversationId:id,resolve,timer:null,abort:null,signal},cancel=reason=>this.cancel(id,request.approvalId,reason);
   waiter.timer=setTimeout(()=>cancel('expired'),this.approvalTimeoutMs);waiter.timer.unref?.();waiter.abort=()=>cancel('interrupted');this.waiters.set(request.approvalId,waiter);signal?.addEventListener('abort',waiter.abort,{once:true});if(signal?.aborted)cancel('interrupted');
  });
 }
 question(context,request,options){return this.request(context,{...request,approvalId:request.questionId,kind:'question',toolName:'ask_user_question'},options);}
 resolveWaiter(id,outcome){const w=this.waiters.get(id);if(!w)return;clearTimeout(w.timer);w.signal?.removeEventListener('abort',w.abort);this.waiters.delete(id);w.resolve(typeof outcome==='string'?{outcome}:outcome);}
 withdrawWaiters(id){for(const [key,w]of this.waiters)if(w.conversationId===id)this.resolveWaiter(key,'cancelled');}
 cancel(id,approvalId,reason){const row=this.persistence.load(id).approvals.find(a=>a.id===approvalId);if(row&&activeApproval(row))this.persistence.mutate(id,'approval.cancelled',(s,emit)=>{const a=s.approvals.find(a=>a.id===approvalId);a.state='cancelled';a.outcome='cancelled';a.cancelReason=reason;a.finishedAt=Date.now();emit('approval.cancelled',{approvalId,reason});});this.resolveWaiter(approvalId,'cancelled');}
 decide(id,approvalId,input){
  clientIdentity(input.clientId);if(!outcomes.has(input.outcome)||!Number.isSafeInteger(input.expectedRevision))fail('INVALID_APPROVAL','请选择一次性批准、拒绝或取消。');
  const s=this.persistence.load(id),row=s.approvals.find(a=>a.id===approvalId);if(!row)fail('APPROVAL_NOT_FOUND');
  if(row.kind==='question')fail('INVALID_APPROVAL','这是一项问题，需要回答而不是批准工具。');
  const actor={kind:'human',id:'local-user',scopeId:s.scope.id},commandId='approval-'+input.clientId,requestDigest=digest({approvalId,outcome:input.outcome,revision:input.expectedRevision}),prior=this.repository.receipt(actor.scopeId,commandId,requestDigest);
  if(prior){if(row.state==='decided')this.resolveWaiter(approvalId,row.outcome);return prior.result;}
  if(row.state!=='pending')fail('APPROVAL_RESOLVED','该审批已经结束。');
  if(row.permissionRevision!==input.expectedRevision||this.state(id).revision!==input.expectedRevision||Date.now()>=row.expiresAt)fail('APPROVAL_STALE','这项审批已过期或权限已变化。');
  this.assertReady(id);if(!this.waiters.has(approvalId))fail('APPROVAL_UNAVAILABLE','原生请求已经不在线，请重新检查执行状态。');
  const receipt=this.persistence.mutate(id,'approval.decided',(s,emit)=>{const a=s.approvals.find(a=>a.id===approvalId);a.state='decided';a.outcome=input.outcome;a.decidedAt=Date.now();const result={approvalId,outcome:input.outcome,accepted:true};emit('approval.decided',result);return result;},{actor,commandId,requestDigest});this.resolveWaiter(approvalId,input.outcome);return receipt.result;
 }
 delivered(context,id,receipt){const row=this.persistence.load(context.conversationId).approvals.find(a=>a.id===id);if(!row||row.state!=='decided')return;this.persistence.mutate(context.conversationId,'approval.delivered',(s,emit)=>{const a=s.approvals.find(a=>a.id===id);a.state=receipt.delivered&&receipt.outcome===a.outcome?'delivered':'unknown';a.finishedAt=Date.now();emit('approval.delivered',{approvalId:id,state:a.state,outcome:a.outcome});});}
 answer(id,questionId,input){
  clientIdentity(input.clientId);const s=this.persistence.load(id),row=s.approvals.find(a=>a.id===questionId);if(!row)fail('APPROVAL_NOT_FOUND');if(row.kind!=='question')fail('INVALID_QUESTION_ANSWER');
  const response=input.cancelled===true?{cancelled:true}:{answers:input.answers};
  if(!response.cancelled){
   if(!Array.isArray(response.answers)||response.answers.length!==row.questions.length||new Set(response.answers.map(a=>a.id)).size!==row.questions.length)fail('INVALID_QUESTION_ANSWER');
   for(const answer of response.answers){const q=row.questions.find(q=>q.id===answer.id),labels=new Set((q?.options||[]).map(o=>typeof o==='string'?o:o.label));if(!q||!Array.isArray(answer.selected)||answer.selected.some(x=>typeof x!=='string'||!labels.has(x))||new Set(answer.selected).size!==answer.selected.length||answer.custom!==undefined&&(typeof answer.custom!=='string'||answer.custom.length>16000)||!answer.selected.length&&!answer.custom?.trim())fail('INVALID_QUESTION_ANSWER');}
  }
  const outcome=response.cancelled?'cancelled':'answered',actor={kind:'human',id:'local-user',scopeId:s.scope.id},commandId='question-'+input.clientId,requestDigest=digest({questionId,revision:input.expectedRevision,response});
  const prior=this.repository.receipt(actor.scopeId,commandId,requestDigest);if(prior)return prior.result;
  if(row.state!=='pending')fail('APPROVAL_RESOLVED');if(this.state(id).revision!==input.expectedRevision||row.permissionRevision!==input.expectedRevision||Date.now()>=row.expiresAt)fail('APPROVAL_STALE');this.assertReady(id);if(!this.waiters.has(questionId))fail('APPROVAL_UNAVAILABLE');
  const receipt=this.persistence.mutate(id,'question.answered',(s,emit)=>{const a=s.approvals.find(a=>a.id===questionId);a.state='decided';a.outcome=outcome;a.answers=response.answers;a.decidedAt=Date.now();const result={questionId,outcome,accepted:true};emit('question.answered',result);return result;},{actor,commandId,requestDigest});this.resolveWaiter(questionId,response);return receipt.result;
 }
 nativeEffect(context,call){const result=recordNativeEffect({runtime:this.service.runtime,persistence:this.persistence},context,call);if(result&&context.executionId&&context.conversationId)this.persistence.mutate(context.conversationId,'native.activity',(_s,emit)=>emit('native.activity',{executionId:context.executionId,taskId:context.taskId,tool:call.name,stage:call.op}));return result;}
 recover(){for(const c of this.repository.list('conversation')){const old=this.persistence.load(c.id);if(!old.approvals.some(activeApproval)&&old.conversation.permissions?.state!=='changing')continue;this.persistence.mutate(c.id,'permissions.recovered',(s,emit)=>{for(const a of s.approvals.filter(activeApproval)){a.state=a.state==='decided'?'unknown':'cancelled';a.cancelReason='server_restarted';a.finishedAt=Date.now();}if(s.conversation.permissions?.state==='changing'){s.conversation.permissions.state='blocked';s.conversation.permissions.errorCode='PERMISSION_CHANGE_INTERRUPTED';for(const op of s.permissionChanges.filter(o=>o.state==='pending')){op.state='failed';op.errorCode='PERMISSION_CHANGE_INTERRUPTED';}}emit('permissions.recovered',{});});}}
 close(){for(const [id,w]of [...this.waiters])this.cancel(w.conversationId,id,'server_stopped');}
}

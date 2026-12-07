import {digest,fail} from '../core/contracts.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
import {taskUncertainEffects,effectPending,requireEffectEvidence,auditTaskEffect,explicitTaskHolds,requiresTaskRevision,revisionRequiredReason} from '../core/effects.mjs';
import {businessComplete} from '../core/team-chat.mjs';

const token=(r,task)=>digest({id:r.id,callId:r.callId,requestId:r.requestId,scopeId:r.scopeId,activationId:r.activationId,argsDigest:r.argsDigest,digest:r.digest,native:r.native===true,missingReceipt:r.missingReceipt===true,state:r.state,...(r.nativeCall?.cwd!==undefined?{cwd:r.nativeCall.cwd}:{}),...(task?{taskId:task.id,taskVersion:task.taskVersion,inputDigest:task.inputDigest}: {})});
const visible=(r,task)=>({callId:r.callId,tool:r.tool,state:r.state,...(r.nativeCall?.cwd!==undefined?{cwd:r.nativeCall.cwd}:{}),arguments:r.nativeCall?.arguments??{...r.operationIdentity,callId:r.callId,operationDigest:r.digest??r.argsDigest},missingReceipt:r.missingReceipt===true,token:token(r,task)});

export function nativeEffectGroups(service,id){
 const c=service.persistence.load(id),groups=[],main=c.toolReceipts.map(r=>r.receipt).filter(r=>effectPending(r)&&c.messages.find(m=>m.attemptId===r.requestId)?.status==='unknown');
 if(main.length)groups.push({id:'conversation',stopConfirmed:main.every(r=>c.messages.find(m=>m.attemptId===r.requestId)?.nativeStopConfirmed===true),effects:main.map(r=>visible(r))});
 for(const executionId of c.conversation.executionIds){let s;try{s=service.runtime.read(executionId);}catch{continue;}
  for(const task of s.tasks){
   if(task.status!=='unknown'&&task.cleanupState!=='unknown')continue;
   const effects=taskUncertainEffects(s,task);if(!effects.length)continue;
   groups.push({id:'execution:'+executionId+':'+task.id,executionId,taskId:task.id,title:task.title,stopConfirmed:task.nativeStopConfirmed===true&&!service.runtime.executor?.hasQuarantined(executionId,task.id),effects:effects.map(r=>visible(r,task))});
  }
 }
 return groups;
}
export async function reviewNativeEffects(service,id,input){
 clientIdentity(input.clientId);const c=service.persistence.load(id),actor={kind:'human',id:'local-user',scopeId:c.scope.id},commandId='native-review-'+input.clientId,requestDigest=digest({groupId:input.groupId,effects:input.effects});
 const prior=service.repository.receipt(actor.scopeId,commandId,requestDigest);if(prior)return prior.result;
 if(service.active.has(id))fail('CONTROL_PENDING');
 const group=nativeEffectGroups(service,id).find(g=>g.id===input.groupId);if(!group)fail('NATIVE_EFFECTS_NOT_FOUND');if(!group.stopConfirmed)fail('RECONCILE_REQUIRED','请先确认原执行进程已停止。');
 requireEffectEvidence(group.effects,input.effects);
 for(const effect of group.effects)if(input.effects.find(e=>e.callId===effect.callId).token!==effect.token)fail('EVIDENCE_REQUIRED','请逐项核对真实结果，并填写核实依据。');
 const update=(effects,task)=>{
  const reviewedNative=[],reviewedTools=[];
  for(const r of effects){
   const answer=input.effects.find(e=>e.callId===r.callId);
   if(!answer||token(r,task)!==answer.token||!effectPending(r))fail('APPROVAL_STALE');
   if(task)auditTaskEffect(task,r,answer,actor.id,Date.now());
   r.state=answer.resolution;r.reconciledBy=actor.id;r.reconciliationEvidence=answer.evidence;
   r.reconciliationProof=r.missingReceipt?'human-reviewed-missing-effect':r.native?'human-reviewed-native-effect':'human-reviewed-mcp-effect';r.finishedAt=Date.now();
   if(r.native)reviewedNative.push({name:r.tool,argsDigest:r.argsDigest});
   else if(r.digest)reviewedTools.push({name:r.tool,digest:r.digest});
  }
  return {reviewedNative,reviewedTools};
 };
 if(group.executionId){
  return service.runtime.update(group.executionId,{actor,commandId,requestDigest,kind:'native.effects_reviewed'},(s,emit)=>{
   const task=s.tasks.find(t=>t.id===group.taskId);if(!task||!task.nativeStopConfirmed)fail('RECONCILE_REQUIRED');
   const effects=taskUncertainEffects(s,task);requireEffectEvidence(effects,input.effects);
   update(effects,task);
   task.effectsReconciled=true;task.pendingEffects=[];
   if(task.status==='done'){
    task.cleanupState='settled';
    if(s.tasks.some(t=>t.cleanupState==='unknown')&&['running','completed','needs_attention'].includes(s.execution.status))s.execution.status='needs_attention';
    else if(s.execution.status==='needs_attention')s.execution.status=businessComplete(s)?'completed':'running';
   }else{
    task.status='paused';if(requiresTaskRevision(task))task.reason=revisionRequiredReason;task.holds=[...new Set([...explicitTaskHolds(s,task),commandId])];task.held=true;task.leaseId=null;task.leaseExpiresAt=0;
    s.controls.push({id:commandId,target:{kind:'task',id:task.id},action:'pause',state:'settled',taskIds:[task.id],createdAt:Date.now()});
   }
   emit('native.effects_reviewed',{taskId:task.id,callIds:input.effects.map(e=>e.callId)});return {reviewed:true,taskId:task.id,status:task.status};
  }).result;
 }
 const result=service.persistence.mutate(id,'native.effects_reviewed',(s,emit)=>{
  const effects=s.toolReceipts.map(r=>r.receipt).filter(r=>group.effects.some(e=>e.callId===r.callId&&e.token===token(r)));
  requireEffectEvidence(effects,input.effects);
  for(const message of s.messages.filter(m=>effects.some(r=>r.requestId===m.attemptId))){
   const {reviewedNative,reviewedTools}=update(effects.filter(r=>r.requestId===message.attemptId));
   message.reviewedNativeCalls=[...(message.reviewedNativeCalls||[]),...reviewedNative];
   message.reviewedToolCalls=[...(message.reviewedToolCalls||[]),...reviewedTools];
   message.status='failed';message.error={code:'NATIVE_EFFECTS_REVIEWED',message:'操作结果已人工核实；不会自动重放旧操作。'};
  }
  emit('native.effects_reviewed',{callIds:input.effects.map(e=>e.callId)});return {reviewed:true};
 },{actor,commandId,requestDigest}).result;
 await service.reconcile(id);return result;
}

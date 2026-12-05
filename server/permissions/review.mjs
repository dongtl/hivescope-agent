import {digest,fail} from '../core/contracts.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
const pending=r=>['started','unknown'].includes(r.state);
const token=r=>digest({id:r.id,callId:r.callId,requestId:r.requestId,argsDigest:r.argsDigest,state:r.state});
const visible=r=>({callId:r.callId,tool:r.tool,state:r.state,arguments:r.nativeCall?.arguments,token:token(r)});

export function nativeEffectGroups(service,id){
 const c=service.persistence.load(id),groups=[],main=c.toolReceipts.map(r=>r.receipt).filter(r=>pending(r)&&c.messages.find(m=>m.attemptId===r.requestId)?.status==='unknown');
 if(main.some(r=>r.native))groups.push({id:'conversation',stopConfirmed:main.every(r=>c.messages.find(m=>m.attemptId===r.requestId)?.nativeStopConfirmed===true),effects:main.map(visible)});
 for(const executionId of c.conversation.executionIds){let s;try{s=service.runtime.read(executionId);}catch{continue;}
  for(const task of s.tasks){if(task.status!=='unknown'&&task.cleanupState!=='unknown')continue;const effects=s.toolReceipts.filter(r=>r.requestId===task.attemptId&&pending(r));if(!effects.some(r=>r.native))continue;
   groups.push({id:'execution:'+executionId+':'+task.id,executionId,taskId:task.id,title:task.title,stopConfirmed:task.nativeStopConfirmed===true&&!service.runtime.executor?.hasQuarantined(executionId,task.id),effects:effects.map(visible)});
  }
 }
 return groups;
}
export async function reviewNativeEffects(service,id,input){
 clientIdentity(input.clientId);const c=service.persistence.load(id),actor={kind:'human',id:'local-user',scopeId:c.scope.id},commandId='native-review-'+input.clientId,requestDigest=digest({groupId:input.groupId,effects:input.effects});
 const prior=service.repository.receipt(actor.scopeId,commandId,requestDigest);if(prior)return prior.result;
 if(service.active.has(id))fail('CONTROL_PENDING');
 const group=nativeEffectGroups(service,id).find(g=>g.id===input.groupId);if(!group)fail('NATIVE_EFFECTS_NOT_FOUND');if(!group.stopConfirmed)fail('RECONCILE_REQUIRED','请先确认原执行进程已停止。');
 if(!Array.isArray(input.effects)||input.effects.length!==group.effects.length||new Set(input.effects.map(e=>e.callId)).size!==group.effects.length)fail('EVIDENCE_REQUIRED');
 for(const effect of group.effects){const answer=input.effects.find(e=>e.callId===effect.callId);if(!answer||answer.token!==effect.token||!['succeeded','failed'].includes(answer.resolution)||typeof answer.evidence!=='string'||!answer.evidence.trim()||answer.evidence.length>16000)fail('EVIDENCE_REQUIRED','请逐项核对真实结果，并填写核实依据。');}
 const update=(rows)=>{const reviewed=[];for(const row of rows){const r=row.receipt||row,a=input.effects.find(e=>e.callId===r.callId);if(!a)continue;if(token(r)!==a.token||!pending(r))fail('APPROVAL_STALE');r.state=a.resolution;r.reconciledBy=actor.id;r.reconciliationEvidence=a.evidence;r.reconciliationProof='human-reviewed-native-effect';r.finishedAt=Date.now();if(r.native)reviewed.push({name:r.tool,argsDigest:r.argsDigest});}return reviewed;};
 if(group.executionId){
  return service.runtime.update(group.executionId,{actor,commandId,requestDigest,kind:'native.effects_reviewed'},(s,emit)=>{
   const task=s.tasks.find(t=>t.id===group.taskId);if(!task||!task.nativeStopConfirmed)fail('RECONCILE_REQUIRED');
   const reviewed=update(s.toolReceipts.filter(r=>r.requestId===task.attemptId));task.reviewedNativeCalls=[...(task.reviewedNativeCalls||[]),...reviewed.map(r=>({...r,taskVersion:task.taskVersion}))];
   task.effectsReconciled=true;task.pendingEffects=[];
   if(task.status==='done')task.cleanupState='settled';else{task.status='paused';task.held=true;task.holds=[...(task.holds||[]),commandId];task.leaseId=null;task.leaseExpiresAt=0;s.controls.push({id:commandId,target:{kind:'task',id:task.id},action:'pause',state:'settled',taskIds:[task.id],createdAt:Date.now()});}
   emit('native.effects_reviewed',{taskId:task.id,callIds:input.effects.map(e=>e.callId)});return {reviewed:true,taskId:task.id,status:task.status};
  }).result;
 }
 const result=service.persistence.mutate(id,'native.effects_reviewed',(s,emit)=>{
  const reviewed=update(s.toolReceipts);for(const m of s.messages.filter(m=>group.effects.some(e=>c.toolReceipts.some(r=>r.receipt.callId===e.callId&&r.receipt.requestId===m.attemptId)))){m.reviewedNativeCalls=[...(m.reviewedNativeCalls||[]),...reviewed];m.status='failed';m.error={code:'NATIVE_EFFECTS_REVIEWED',message:'操作结果已人工核实；不会自动重放旧操作。'};}
  emit('native.effects_reviewed',{callIds:input.effects.map(e=>e.callId)});return {reviewed:true};
 },{actor,commandId,requestDigest}).result;
 await service.reconcile(id);return result;
}

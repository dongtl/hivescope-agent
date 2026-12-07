import {fail} from './contracts.mjs';

export const effectPending=row=>['started','unknown'].includes(row.state);

/** Persisted pending IDs are evidence too, even when their receipt row was lost. */
export function taskUncertainEffects(snapshot,task){
 const pendingIds=new Set(task.pendingEffects||[]);
 const receipts=snapshot.toolReceipts.filter(row=>(row.scopeId===undefined||row.scopeId===task.scopeId)&&(task.attemptId?row.requestId===task.attemptId:pendingIds.has(row.callId)));
 const byCall=new Map(receipts.map(row=>[row.callId,row]));
 const ids=new Set([...receipts.filter(effectPending).map(row=>row.callId),...pendingIds]);
 return [...ids].flatMap(callId=>{
  const row=byCall.get(callId);
  if(row&&!effectPending(row))return [];
  return [row||{id:'missing:'+task.id+':'+callId,callId,requestId:task.attemptId,scopeId:task.scopeId,taskVersion:task.taskVersion,inputDigest:task.inputDigest,tool:'unrecorded.operation',state:'unknown',missingReceipt:true}];
 });
}

export function requireEffectEvidence(effects,answers){
 if(!Array.isArray(answers)||answers.length!==effects.length||new Set(answers.map(a=>a?.callId)).size!==effects.length)fail('EVIDENCE_REQUIRED');
 for(const effect of effects){
  const answer=answers.find(a=>a?.callId===effect.callId);
  if(!answer||!['succeeded','failed'].includes(answer.resolution)||typeof answer.evidence!=='string'||!answer.evidence.trim()||answer.evidence.length>16000)fail('EVIDENCE_REQUIRED');
 }
}

export function auditTaskEffect(task,effect,answer,actorId,now){
 if(effect.native){task.reviewedNativeCalls??=[];if(!task.reviewedNativeCalls.some(r=>r.taskVersion===task.taskVersion&&r.name===effect.tool&&r.argsDigest===effect.argsDigest))task.reviewedNativeCalls.push({name:effect.tool,argsDigest:effect.argsDigest,taskVersion:task.taskVersion});}
 else if(effect.digest){task.reviewedToolCalls??=[];if(!task.reviewedToolCalls.some(r=>r.taskVersion===task.taskVersion&&r.name===effect.tool&&r.digest===effect.digest))task.reviewedToolCalls.push({name:effect.tool,digest:effect.digest,taskVersion:task.taskVersion});}
 task.effectReconciliations??=[];
 task.effectReconciliations.push({callId:effect.callId,requestId:effect.requestId??task.attemptId,scopeId:effect.scopeId??task.scopeId,activationId:effect.activationId,taskVersion:task.taskVersion,inputDigest:task.inputDigest,digest:effect.digest??effect.argsDigest,missingReceipt:effect.missingReceipt===true,resolution:answer.resolution,evidence:answer.evidence,actorId,at:now});
}

/** Migrate explicit controls without retaining recovery's uncertainty-only held flag. */
export function explicitTaskHolds(snapshot,task){
 const holds=new Set(task.holds||[]),resumedTargets=new Set();
 for(const control of [...snapshot.controls].reverse()){
  const target=JSON.stringify(control.target);
  if(control.action==='resume'&&control.state==='settled'){resumedTargets.add(target);continue;}
  if(['pause','cancel'].includes(control.action)&&['requested','quiescing','unknown','settled'].includes(control.state)&&control.taskIds?.includes(task.id)&&!resumedTargets.has(target))holds.add(control.id);
 }
 return [...holds];
}

export const revisionRequiredReason='The original operation identity is missing. Revise this task before resuming.';
export const requiresTaskRevision=task=>!['done','cancelled'].includes(task?.status)&&task?.effectReconciliations?.some(r=>r.missingReceipt&&r.taskVersion===task.taskVersion)===true;

import {digest,fail} from '../core/contracts.mjs';

async function waiting(operation,signal){
 signal?.throwIfAborted();if(!signal)return operation();let abort;
 try{return await Promise.race([Promise.resolve().then(operation),new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]);}
 finally{signal.removeEventListener('abort',abort);}
}

/** Explicit host callbacks; these cannot override a worker's outer scope/fence. */
export function embeddedPermissionHost({runtime,resolveOwner,provider={},preset='workspace-write',approvalTimeoutMs=3600000,turnTimeoutMs=180000}){
 if(!Number.isSafeInteger(approvalTimeoutMs)||approvalTimeoutMs<1)fail('INVALID_HARNESS_CONFIGURATION');
 const state=owner=>{const value=provider.state?.(owner)||{preset,revision:0};if(value?.then||typeof value.preset!=='string'||!Number.isSafeInteger(value.revision)||value.revision<0)fail('PERMISSION_CONTEXT_INVALID');return {preset:owner.readOnly?'read-only':value.preset,revision:value.revision};};
 function current(context){context.assertCurrent();const now=state(context);if(now.revision!==context.revision||now.preset!==context.preset)fail('PERMISSION_CHANGED');}
 const save=(context,kind,body)=>runtime.update(context.executionId,{kind},(s,emit)=>{const task=s.tasks.find(t=>t.id===context.taskId);if(!task)fail('APPROVAL_SCOPE_MISMATCH');task.nativePermissionEvents||=[];task.nativePermissionEvents.push(body);emit(kind,{taskId:task.id,...body});});
 return {
  async context(session){const owner=await resolveOwner(session);owner.assertCurrent();const value=state(owner);return {...owner,...value,assertModelCurrent(){owner.assertModelSourceCurrent();if(state(owner).revision!==value.revision||state(owner).preset!==value.preset)fail('PERMISSION_CHANGED');}};},
  async catalog(session,catalog){await provider.catalog?.(session,catalog);},
  async applied(context,receipt){current(context);if(receipt.verified!==true||receipt.preset!==context.preset||receipt.profile!=='sdk'||receipt.workingDirectory!==context.workingDirectory)fail('PERMISSION_NOT_CONFIRMED');await provider.applied?.(context,receipt);current(context);save(context,'permissions.confirmed',{revision:context.revision,preset:context.preset,verified:true,profile:receipt.profile,workingDirectory:receipt.workingDirectory});},
  async authorize(context,call){current(context);const outer=await context.authorizeNative(call);current(context);if(outer.kind==='deny')return outer;const decision=await provider.authorize?.(context,call,outer)||outer;current(context);if(!['allow','ask','deny'].includes(decision.kind))fail('INVALID_APPROVAL');return outer.kind==='ask'&&decision.kind==='allow'?outer:{...decision,...(outer.resourceDigest?{resourceDigest:outer.resourceDigest}:{})};},
  async request(context,request,{signal}={}){
   signal?.throwIfAborted();current(context);if(request.rootSessionId!==context.nativeSessionId||request.requestId!==context.requestId||typeof request.approvalId!=='string'||typeof request.toolName!=='string')fail('APPROVAL_SCOPE_MISMATCH');
   const requestDigest=digest({request,revision:context.revision,requestId:context.requestId}),task=runtime.read(context.executionId).tasks.find(t=>t.id===context.taskId),prior=task.nativePermissionEvents?.find(e=>e.approvalId===request.approvalId&&e.requestDigest);if(prior)fail(prior.requestDigest===requestDigest?'APPROVAL_RESOLVED':'IDEMPOTENCY_CONFLICT');
   const outer=await context.authorizeNative({name:request.toolName,args:request.arguments,cwd:request.cwd??context.workingDirectory});current(context);if(outer.kind==='deny')return {outcome:'rejected'};
   runtime.update(context.executionId,{kind:'approval.lease_extended'},(s,emit)=>{const t=runtime.assertFence(s,context.fence);t.leaseExpiresAt=Math.max(t.leaseExpiresAt,runtime.clock()+approvalTimeoutMs+turnTimeoutMs+60000);emit('approval.lease_extended',{taskId:t.id});});
   save(context,'approval.requested',{approvalId:request.approvalId,requestDigest,revision:context.revision,...(request.cwd!==undefined?{cwd:request.cwd}:{}),state:'pending'});
   const combined=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(approvalTimeoutMs)]);
   try{const result=await waiting(()=>provider.request?.(context,request,{signal:combined})||{outcome:'rejected'},combined);combined.throwIfAborted();current(context);if(!['allowed-once','rejected','cancelled'].includes(result.outcome))fail('INVALID_APPROVAL');save(context,'approval.decided',{approvalId:request.approvalId,revision:context.revision,outcome:result.outcome});return result;}
   catch(error){save(context,'approval.cancelled',{approvalId:request.approvalId,state:'cancelled'});throw error;}
  },
  async question(context,request,{signal}={}){
   signal?.throwIfAborted();current(context);if(request.rootSessionId!==context.nativeSessionId||request.requestId!==context.requestId||typeof request.questionId!=='string'||!Array.isArray(request.questions))fail('APPROVAL_SCOPE_MISMATCH');
   const requestDigest=digest({request,revision:context.revision}),task=runtime.read(context.executionId).tasks.find(t=>t.id===context.taskId);if(task.nativePermissionEvents?.some(e=>e.approvalId===request.questionId))fail('APPROVAL_RESOLVED');
   runtime.update(context.executionId,{kind:'approval.lease_extended'},(s,emit)=>{const t=runtime.assertFence(s,context.fence);t.leaseExpiresAt=Math.max(t.leaseExpiresAt,runtime.clock()+approvalTimeoutMs+turnTimeoutMs+60000);emit('approval.lease_extended',{taskId:t.id});});
   save(context,'question.requested',{approvalId:request.questionId,requestDigest,revision:context.revision,state:'pending'});const combined=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(approvalTimeoutMs)]);
   try{const result=await waiting(()=>provider.question?.(context,request,{signal:combined})||{cancelled:true},combined);combined.throwIfAborted();current(context);
    if(result.cancelled!==true){if(!Array.isArray(result.answers)||result.answers.length!==request.questions.length||new Set(result.answers.map(a=>a.id)).size!==request.questions.length)fail('INVALID_QUESTION_ANSWER');for(const a of result.answers){const q=request.questions.find(q=>q.id===a.id),labels=new Set((q?.options||[]).map(o=>typeof o==='string'?o:o.label));if(!q||!Array.isArray(a.selected)||a.selected.some(x=>!labels.has(x))||new Set(a.selected).size!==a.selected.length||a.custom!==undefined&&(typeof a.custom!=='string'||a.custom.length>16000)||!a.selected.length&&!a.custom?.trim())fail('INVALID_QUESTION_ANSWER');}}
    save(context,'question.answered',{approvalId:request.questionId,state:result.cancelled?'cancelled':'answered'});return result;
   }catch(error){save(context,'question.cancelled',{approvalId:request.questionId,state:'cancelled'});throw error;}
  },
  async delivered(context,id,receipt){current(context);await provider.delivered?.(context,id,receipt);current(context);save(context,'approval.delivered',{approvalId:id,delivered:receipt.delivered===true,...(receipt.outcome?{outcome:receipt.outcome}:{})});},
 };
}

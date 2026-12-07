import {digest} from '../core/contracts.mjs';

export const nativeMutations=new Set(['write','edit','apply_patch','pwsh','bash','exec_command','plugin_manager','schedule_create','schedule_edit']);
export const nativeReceiptCallId=(requestId,sessionId,callId)=>'native_'+digest([requestId,sessionId,callId]);
function mutate({runtime,persistence},context,kind,change){
 if(context.executionId)return runtime.update(context.executionId,{kind},(s,emit)=>change(s.toolReceipts,emit));
 return persistence.mutate(context.conversationId,kind,(s,emit)=>change(s.toolReceipts,emit,true));
}
export function recordNativeEffect(services,context,call){
 if(call.name.startsWith('mcp__hive__'))return;
 if(['job_output','job_kill'].includes(call.name)&&call.op==='finish'){
  const summary=call.summary||{},jobId=summary.jobId||call.args.job_id||call.args.jobId||call.args.id;
  if(jobId&&(summary.exitCode!==undefined||['completed','exited','killed','failed','stopped'].includes(summary.status)))mutate(services,context,'native.job_settled',(rows,emit,wrapped)=>{for(const row of rows){const r=wrapped?row.receipt:row;if(r.activationId===context.activationId&&r.nativeJobId===jobId&&r.state==='started'){r.state=['killed','failed','stopped'].includes(summary.status)||summary.exitCode!==undefined&&summary.exitCode!==0?'failed':'succeeded';r.finishedAt=Date.now();r.resultSummary={...r.resultSummary,jobSettled:true,jobStatus:summary.status,...(summary.exitCode!==undefined?{exitCode:summary.exitCode}:{})};}}emit('native.job_settled',{jobId});});
  return;
 }
 if(!nativeMutations.has(call.name))return;
 const callId=nativeReceiptCallId(context.requestId,call.sessionId||context.nativeSessionId,call.callId),receiptKey=JSON.stringify([context.scopeId,context.activationId,callId]),id=digest(receiptKey);
 const background=['background','promoted'].includes(call.summary?.kind),state=call.op==='start'||background?'started':call.op==='unknown'?'unknown':call.failed?'failed':'succeeded';
 const receipt={id,receiptKey,callId,tool:call.name,scopeId:context.scopeId,activationId:context.activationId,requestId:context.requestId,argsDigest:digest(call.args),state,native:true,nativeJobId:call.summary?.jobId,nativeCall:{name:call.name,arguments:call.args,callId:call.callId,...(call.cwd!==undefined?{cwd:call.cwd}:{})},resultSummary:{native:true,callId:call.callId,state,...call.summary}};
 return mutate(services,context,'native.tool_receipt',(rows,emit,wrapped)=>{const old=rows.find(r=>r.id===id);if(old){const current=wrapped?old.receipt:old;Object.assign(current,receipt);}else rows.push(wrapped?{id,receipt}:receipt);emit('native.tool_receipt',{taskId:context.taskId,callId,tool:call.name,state});});
}
export function recordNativeStop(services,context){
 const existing=context.executionId?services.runtime.read(context.executionId).toolReceipts:services.persistence.load(context.conversationId).toolReceipts.map(r=>r.receipt);
 if(!existing.some(r=>r.activationId===context.activationId&&r.nativeJobId&&r.state==='started'))return;
 mutate(services,context,'native.jobs_stopped',(rows,emit,wrapped)=>{let count=0;for(const row of rows){const r=wrapped?row.receipt:row;if(r.activationId===context.activationId&&r.nativeJobId&&r.state==='started'){r.state='failed';r.resultSummary={...r.resultSummary,state:'failed',stopConfirmed:true,code:'NATIVE_JOB_STOPPED'};r.finishedAt=Date.now();count++;}}if(count)emit('native.jobs_stopped',{activationId:context.activationId,count});});
}

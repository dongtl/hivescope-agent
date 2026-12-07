import {digest,fail} from '../core/contracts.mjs';
import {messageRegistration} from './routing.mjs';

/** Re-enter a durably registered original message through its owning work, not another model implementation. */
export async function registeredMessageHandoff(service,item){
 const state=service.persistence.load(item.conversationId),message=state.messages.find(m=>m.id===item.messageId),works=service.works(item.conversationId);
 const marked=message.startedExecutionId&&works.find(s=>s.execution.id===message.startedExecutionId);
 if(message.startedExecutionId&&(!marked||marked.execution.triggerMessageId!==message.id))fail('SCOPE_DENIED','The original work registration does not belong to this message');
 const work=marked||works.find(s=>s.execution.triggerMessageId===message.id);if(!work||work.execution.mode==='discussion')return false;
 const registration=messageRegistration(service,state,message);if(!registration||registration.executionId!==work.execution.id)fail('SCOPE_DENIED','The original message has no owning domain registration receipt');
 const unsafe=work.tasks.some(t=>t.status==='unknown'||t.cleanupState==='unknown'||t.pendingEffects?.length&&!t.effectsReconciled);
 if(unsafe)fail('RECONCILE_REQUIRED','The registered work has uncertain effects; reconcile them before continuing');
 item.startedExecutionId=work.execution.id;item.domainYield='execution';
 const controls=[];
 if(work.execution.status==='needs_attention'){
  const failed=work.tasks.filter(t=>t.status==='blocked'&&t.reason==='NATIVE_TURN_FAILED');
  if(failed.some(t=>t.nativeStopConfirmed!==true||service.runtime.executor?.hasActive(work.execution.id,t.id)||service.runtime.executor?.hasQuarantined(work.execution.id,t.id)||work.toolReceipts.some(r=>r.requestId===t.attemptId&&['started','unknown'].includes(r.state))))fail('RECONCILE_REQUIRED','Native stop must be confirmed before retrying registered work');
  for(const task of failed.filter(t=>!t.held&&!(t.holds||[]).length&&work.teams.find(team=>team.id===t.teamId)?.status==='active')){
   const commandId='message-work-retry-'+digest([message.id,item.attemptId,task.id]),actor={kind:'system',id:'conversation-main',scopeId:state.scope.id};
   const receipt=await service.runtime.command({commandId,actor,kind:'control.resume',payload:{executionId:work.execution.id,target:{kind:'task',id:task.id,exact:true}}});controls.push(receipt.result.controlId);
  }
 }
 service.persistence.mutate(item.conversationId,'message.work_handoff',(s,emit)=>{const m=s.messages.find(m=>m.id===message.id);m.startedExecutionId=work.execution.id;m.boundExecutionId=work.execution.id;m.workHandoff={executionId:work.execution.id,attemptId:item.attemptId,controlIds:controls,at:Date.now()};emit('message.work_handoff',{messageId:m.id,...m.workHandoff});});
 return true;
}

export function registeredWorkText(status,locale){
 const en={completed:'This work is already completed. Its verified deliveries and records remain available.',cancelled:'This work was cancelled. The registration has not restarted it.',paused:'This work is paused. Its records remain available; resume it explicitly to continue.',needs_attention:'This work is registered and needs attention. Inspect its recorded blocking reason before continuing.'};
 const zh={completed:'这项工作已经完成，可以查看已有交付和记录。',cancelled:'这项工作已取消，本次登记没有重新启动它。',paused:'这项工作已暂停；记录已保留，明确恢复后才能继续。',needs_attention:'这项工作已登记，目前存在阻塞，请先查看记录中的具体原因。'};
 return locale==='en'?(en[status]||'The swarm work is registered and has started. Teams will coordinate and deliver here after verification. You can keep chatting and follow the hive, team messages and logs.'):(zh[status]||'蜂群工作已登记并开始。团队将协作执行，验收后在这里交付；你可以继续聊天，并查看蜂巢、组沟通和日志。');
}

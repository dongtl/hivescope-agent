import {digest,stream} from '../core/contracts.mjs';
import {queueVisibleCorrection} from './context.mjs';
import {stagedExecution} from '../projects/transactions.mjs';
const communication=new Set(['team_chat','coordination','project_coordination']);
function delivery(snapshot,conversation,sourceRef){
 const {execution}=snapshot;if(execution.mode==='discussion'||execution.status!=='completed')return null;
 const business=snapshot.tasks.filter(t=>!communication.has(t.purpose));if(!business.length||business.some(t=>!['done','cancelled'].includes(t.status)&&!business.some(next=>next.id===t.successorTaskId&&next.status==='done')))return null;
 const published=snapshot.artifacts.filter(a=>a.verified&&a.status==='published'),artifactRefs=published.map(a=>({kind:'artifact',id:a.id,version:a.version,digest:a.digest}));
 const receiptKey=digest({executionId:execution.id,tasks:business.map(t=>({id:t.id,version:t.taskVersion,status:t.status})).sort((a,b)=>a.id.localeCompare(b.id)),artifactRefs:artifactRefs.slice().sort((a,b)=>a.id.localeCompare(b.id))}),id='work_delivery_'+receiptKey.slice(0,28),files=published.filter(a=>!a.workspaceDelta),en=(execution.locale||conversation.locale)==='en';
 const text=en?`Work “${execution.goal}” has finished. ${files.length} published files passed their agreed checks.${files.length?'\n'+files.map(f=>`• ${f.path} · v${f.version}`).join('\n'): '\nInspect the work record for accepted changes and delivery evidence.'}\nLocal-directory writeback has its own review and receipt.`:`工作“${execution.goal}”已结算。${files.length} 个已发布文件通过了约定检查。${files.length?'\n'+files.map(f=>`• ${f.path} · v${f.version}`).join('\n'):'\n可在工作记录中查看已验收改动与交付依据。'}\n原目录写回仍以独立的审阅和写回收据为准。`;
 return {id,role:'assistant',text,displayName:en?'Work result':'工作结果',executionId:execution.id,workDelivery:true,deliveryReceipt:{id:receiptKey,executionId:execution.id,artifactRefs,sourceRef},createdAt:Date.now()};
}
/** Add the result notice to the very same publication transaction. No model or retry. */
export function prepareWorkDeliveries(service,tx){
 const ids=new Set(tx.changes.filter(c=>c.kind==='execution'&&c.body?.status==='completed').map(c=>c.id));
 for(const id of ids){
  const s=stagedExecution(service.projects,tx,id),conversationId=s.execution.conversationId;
  if(service.workspace?.isDeleted('conversation',conversationId)||service.workspace?.isDeleted('execution',id))continue;
  const conversation=service.persistence.load(conversationId).conversation,source=stream('execution',id),events=tx.events.filter(e=>e.streamId===source),event=events.findLastIndex(e=>['execution.completed','artifact.published'].includes(e.kind));
  const message=delivery(s,conversation,{streamId:source,seq:(tx.expected[source]??s.headSeq)+(event>=0?event+1:events.length),coverage:event>=0?'event':'state-cut'});if(!message)continue;
  const target=stream('conversation',conversationId);if(service.repository.entity(target,'message',message.id)||tx.changes.some(c=>c.streamId===target&&c.kind==='message'&&c.id===message.id))continue;
  service.projects.channels.appendConversation(tx,conversationId,message);
 }
 return tx;
}
/** Startup repair for a committed completion whose old product did not deliver a chat notice. */
export async function reconcileWorkDeliveries(service){
 for(const execution of service.repository.list('execution').filter(e=>e.status==='completed'&&e.mode!=='discussion')){
  if(service.workspace?.isDeleted('conversation',execution.conversationId)||service.workspace?.isDeleted('execution',execution.id))continue;
  const snapshot=service.runtime.read(execution.id),state=service.persistence.load(execution.conversationId),message=delivery(snapshot,state.conversation,{streamId:stream('execution',execution.id),seq:snapshot.headSeq,coverage:'state-cut'});
  if(!message||state.messages.some(m=>m.id===message.id))continue;
  service.persistence.mutate(execution.conversationId,'conversation.work_delivered',(s,emit)=>{if(s.messages.some(m=>m.id===message.id))return;s.messages.push(message);queueVisibleCorrection(s.conversation.master,message.id);emit('conversation.work_delivered',{messageId:message.id,executionId:execution.id,sourceRef:message.deliveryReceipt.sourceRef});});
 }
}

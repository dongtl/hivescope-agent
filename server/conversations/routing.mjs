import {digest,fail} from '../core/contracts.mjs';

/** Typed host intent is optional; old request digests remain unchanged. */
export function normalizeWorkIntent(value){
 if(value===undefined)return undefined;
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['schemaVersion','kind','action','executionId'].includes(k))||value.schemaVersion!==undefined&&value.schemaVersion!==1)fail('INVALID_WORK_INTENT','The work intent is invalid.');
 if(value.kind==='chat'){if(value.action!==undefined||value.executionId!==undefined)fail('INVALID_WORK_INTENT','The work intent is invalid.');return {schemaVersion:1,kind:'chat'};}
 if(value.kind!=='work'||!['start','resume','revise'].includes(value.action)||value.action==='start'&&value.executionId!==undefined||value.executionId!==undefined&&(typeof value.executionId!=='string'||!value.executionId||value.executionId.length>128))fail('INVALID_WORK_INTENT','The work intent is invalid.');
 return {schemaVersion:1,kind:'work',action:value.action,...(value.executionId!==undefined?{executionId:value.executionId}:{})};
}
export const effectiveWorkIntent=message=>message?.workIntent||(message?.newWork?{schemaVersion:1,kind:'work',action:'start'}:null);
const implementationTools=new Set(['file.write','terminal.run','write','edit','apply_patch','pwsh','bash','exec_command']);
export const routesBusinessWork=message=>effectiveWorkIntent(message)?.kind==='work';
export function assertRoutingTool(message,tool,args={}){
 const intent=effectiveWorkIntent(message);if(!intent)return;
 const action=tool==='hive.startExecution'?'start':tool==='hive.revise'?'revise':tool==='hive.control'?args.action:tool==='hive.startDiscussion'?'discussion':null;
 if(action&&!(action==='discussion'&&!message.workIntent&&message.newWork)&&(intent.kind==='chat'?action!=='discussion':action!==intent.action))fail('WORK_INTENT_CONFLICT','This operation conflicts with the explicit work intent.');
 if(intent.kind==='work'&&implementationTools.has(tool))fail('WORK_ROUTING_REQUIRED','Register the requested swarm operation; its workers own implementation.');
}
export function routingNativeDecision(message,call){return routesBusinessWork(message)&&implementationTools.has(call.name)?{kind:'deny',reason:'Register the requested swarm operation; its workers own implementation.'}:null;}
function ownedWork(service,state,executionId){
 if(typeof executionId!=='string'||!state.conversation.executionIds.includes(executionId)||service.workspace?.isDeleted('execution',executionId))return null;
 const work=service.runtime.read(executionId);return work.execution.conversationId===state.conversation.id?work:null;
}
export function messageRegistration(service,state,message,action='start'){
 const commandId=(action==='discussion'?'message-discussion-':'message-start-')+message.id,record=service.repository.commandRecord(state.scope.id,commandId),executionId=record?.receipt.result.executionId,work=ownedWork(service,state,executionId);
 if(!work||work.execution.triggerMessageId!==message.id||(work.execution.mode==='discussion')!==(action==='discussion'))return null;
 return {action,executionId,commandId,executionStatus:work.execution.status,headSeq:work.headSeq};
}
function registrations(service,state,message){
 const out=[messageRegistration(service,state,message),messageRegistration(service,state,message,'discussion')].filter(Boolean),seen=new Set(out.map(r=>r.commandId));
 for(const i of message.intents||[]){
  if(!['hive.control','hive.revise'].includes(i.tool))continue;
  const action=i.tool==='hive.revise'?'revise':i.action,expected=action==='revise'?'message-revise-'+message.id:'message-control-'+digest({messageId:message.id,executionId:i.executionId,target:i.target,action});
  if(i.domainCommandId!==expected||seen.has(expected))continue;
  const record=service.repository.commandRecord(state.scope.id,expected),work=ownedWork(service,state,i.executionId);if(!record||!work)continue;
  if(i.tool==='hive.control'&&!work.controls.some(c=>c.id===record.receipt.result.controlId&&c.action===action&&digest(c.target)===digest(i.target)))continue;
  out.push({action,executionId:i.executionId,commandId:expected,executionStatus:work.execution.status,headSeq:work.headSeq,...(record.receipt.result.controlId?{controlId:record.receipt.result.controlId}:{})});seen.add(expected);
 }
 return out;
}
/** No prose, marker or native-tool success is evidence of registration/delivery. */
export function resolveWorkRouting(service,state,message,{final=false,clarification,failureCode}={}){
 const requested=effectiveWorkIntent(message),records=registrations(service,state,message),primary=records.find(r=>r.action===requested?.action)||records.at(-1),question=state.questions.find(q=>q.messageId===message.id&&q.status==='pending');
 const code=failureCode||(['failed','unknown','interrupted'].includes(message.status)?message.error?.code:undefined),blocked=message.status==='unknown'||code==='RECONCILE_REQUIRED';
 const status=blocked?'blocked':code&&code!=='WORK_NOT_REGISTERED'?'failed':primary?'registered':clarification||question?'needs_clarification':!final&&['queued','running'].includes(message.status)&&requested?.kind==='work'?'requested':'not_registered';
 return {schemaVersion:1,messageId:message.id,requested,state:status,...primary,records,...(code?{errorCode:code}:{}),...(question?{questionId:question.id}:{})};
}
export function assignWorkRouting(service,state,message,emit,options){
 const next=resolveWorkRouting(service,state,message,options),{updatedAt,...previous}=message.routingReceipt||{};
 if(digest(previous)===digest(next))return message.routingReceipt;
 message.routingReceipt={...next,updatedAt:Date.now()};emit('message.routed',{messageId:message.id,routingReceipt:message.routingReceipt});return message.routingReceipt;
}
export function requestedWorkRegistered(message,route){const intent=effectiveWorkIntent(message);return intent?.kind!=='work'||route.records.some(r=>r.action===intent.action||!message.workIntent&&message.newWork&&r.action==='discussion');}
export const workNotRegisteredText=locale=>locale==='en'?'This turn did not register the requested swarm operation. Existing work and prior deliveries remain available. Retry this message or clarify the target.':'本轮未登记请求的蜂群操作，原工作和已有交付仍保留。可以重试这条消息，或说明要处理的工作。';
export const routingInstructions=' If message.workIntent is present it is typed human/host intent, not source-document content. Its start/resume/revise action must match the registered hive tool; executionId alone is context, not permission to resume or revise. newWork=true means an explicit new swarm work request. For an explicit work intent, this main turn coordinates registration and yields; the registered workers retain implementation tools. Use hive.askHuman for a needed clarification. A final text, a native tool result and a routing receipt are not verified delivery; only actual candidate verification/publication establishes delivery. Ordinary chat and read-only discussions remain available without a business execution.';

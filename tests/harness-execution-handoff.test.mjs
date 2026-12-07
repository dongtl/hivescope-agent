import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationApp} from './helpers/conversation-app.mjs';

test('registered_swarm_work_yields_the_main_turn_without_cancelling_workers_or_claiming_delivery',async t=>{
 let continued=false;
 const f=await conversationApp(t,{adapterFactory:({toolHost})=>({supportsApprovals:true,async openSession(ref){return {...ref,nativeSessionId:'handoff-'+ref.activationId};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async close(){},async cancel(){return {state:'interrupted',pendingEffects:[]};},async *sendInput({session,requestId,signal}){
  const receipt=await toolHost.invoke({...session,requestId,signal,callId:'register-one-work',tool:'hive.startExecution',args:{goal:'A real long project with independently delegated work',attachmentIds:[],acceptance:{kind:'draft'}}});assert.equal(receipt.state,'succeeded');
  yield {kind:'tool.finished',data:{tool:'hive.startExecution',outcome:'succeeded'}};
  if(signal.aborted)throw Object.assign(Error('native handoff stop'),{code:'INTERRUPTED'});
  continued=true;yield {kind:'message.completed',data:{text:'I kept working in the main turn instead of handing off.'}};
 }})});
 const id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'handoff-input-one',text:'Build and deliver a project'});await f.service.whenIdle(id);
 const s=f.service.snapshot(id);assert.equal(continued,false,'Once independent work is registered, the main turn must yield instead of executing a duplicate branch');assert.equal(s.messages[0].status,'completed');assert.equal(s.conversation.executionIds.length,1);assert.equal(s.activity,'idle');
 assert.match(s.messages.at(-1).text,/已开始|已登记|registered|started/i);assert.doesNotMatch(s.messages.at(-1).text,/已完成|completed|delivered/i);
 assert.notEqual(f.runtime.read(s.conversation.executionIds[0]).execution.status,'cancelled');
 await f.service.sendMessage(id,{clientId:'handoff-input-one',text:'Build and deliver a project'});assert.equal(f.repository.list('execution').length,1);
});


test('retrying_the_same_committed_start_receipt_still_yields_and_reports_existing_cancelled_work',async t=>{
 let attempt=0,continued=false;
 const f=await conversationApp(t,{adapterFactory:({toolHost})=>({supportsApprovals:true,async openSession(ref){return {...ref,nativeSessionId:'retry-'+ref.activationId};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async close(){},async cancel(){return {state:'interrupted',pendingEffects:[]};},async *sendInput({session,requestId,signal}){
  attempt++;const receipt=await toolHost.invoke({...session,requestId,signal,callId:'stable-work-operation',tool:'hive.startExecution',args:{goal:'The original work',attachmentIds:[],acceptance:{kind:'draft'}}});assert.equal(receipt.state,'succeeded');if(attempt===1)throw Object.assign(Error('response was lost'),{code:'NATIVE_TIMEOUT'});yield {kind:'tool.finished',data:{tool:'hive.startExecution',outcome:'succeeded'}};if(signal.aborted)throw Object.assign(Error('handoff'),{code:'INTERRUPTED'});continued=true;yield {kind:'message.completed',data:{text:'continued duplicate work'}};
 }})});const id=(await f.create()).conversation.id,input={clientId:'retry-existing-start',text:'Deliver original work'};await f.service.sendMessage(id,input);await f.service.whenIdle(id);const executionId=f.service.snapshot(id).conversation.executionIds[0];await f.runtime.requestControl({executionId,target:{kind:'execution',id:executionId},action:'cancel',commandId:'cancel-prior-work',actor:{kind:'human',id:'user',scopeId:'local'}});await Promise.all(f.runtime.pendingControls||[]);await f.service.sendMessage(id,input);await f.service.whenIdle(id);assert.equal(continued,false,'A receipt replay still belongs to the original work and must yield');assert.match(f.service.snapshot(id).messages.at(-1).text,/已取消|cancelled/i);assert.equal(f.repository.list('execution').length,1);
});


test('a_committed_revision_yields_main_work_to_the_revised_swarm',async t=>{
 let first=true,continued=false;
 const f=await conversationApp(t,{adapterFactory:({toolHost})=>({supportsApprovals:true,async openSession(r){return {...r,nativeSessionId:'revision-'+r.activationId};},async resume(r){return r;},async checkpoint(r){return r;},async close(){},async cancel(){return {state:'interrupted',pendingEffects:[]};},async *sendInput({session,requestId,signal}){
  if(first){first=false;yield {kind:'message.completed',data:{text:'ready'}};return;}
  const receipt=await toolHost.invoke({...session,requestId,signal,callId:'revise-once',tool:'hive.revise',args:{goal:'Use the changed business rule',acceptance:{kind:'draft'}}});assert.equal(receipt.state,'succeeded');yield {kind:'tool.finished',data:{tool:'hive.revise',outcome:'succeeded'}};if(signal.aborted)throw Object.assign(Error('handoff'),{code:'INTERRUPTED'});continued=true;yield {kind:'message.completed',data:{text:'duplicate implementation'}};
 }})});const id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'prepare-revision',text:'hello'});await f.service.whenIdle(id);const executionId=(await f.runtime.command({commandId:'existing-work',actor:{kind:'human',id:'user',scopeId:'fixture'},kind:'execution.start',payload:{conversationId:id,goal:'Original rule',inputs:[],acceptance:{kind:'draft'}}})).result.executionId;
 await f.service.sendMessage(id,{clientId:'revise-existing',executionId,text:'Change the business rule'});await f.service.whenIdle(id);assert.equal(continued,false);assert.equal(f.runtime.read(executionId).tasks[0].taskVersion,2);assert.match(f.service.snapshot(id).messages.at(-1).text,/新要求|变更|revis/i);
});

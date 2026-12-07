import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationApp} from './helpers/conversation-app.mjs';
import {ConversationPermissions} from '../server/permissions/service.mjs';

const catalog={options:['read-only','workspace-write','danger-full-access'].map(value=>({value,name:value})),defaultPreset:'workspace-write'};
async function fixture(t,{failApply=false,beforeApply,coreOptions={}}={}){
 const f=await conversationApp(t,{coreOptions,capability:()=>({ready:true,model:'fixture',profile:'sdk'}),adapterFactory:({permissionHost,toolHost})=>({
  supportsApprovals:true,
  async openSession(ref){return {...ref,nativeSessionId:'fixture-'+ref.activationId,homeRef:ref.activationId+'/native',profile:'sdk'};},
  async resume(ref){return ref;},async checkpoint(ref){return ref;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},
  async configurePermissions({session,preset}){await beforeApply?.();if(failApply)throw Object.assign(Error('native unavailable'),{code:'NATIVE_ERROR'});return {preset,verified:true,profile:'sdk',catalog,nativeSessionId:session.nativeSessionId};},
  async *sendInput({session,requestId,input,signal}){
   const value=JSON.parse(input);
   if(value.message.text==='start-worker')await toolHost.invoke({...session,requestId,callId:'start-'+requestId,tool:'hive.startExecution',args:{goal:'Check worker permission ownership',attachmentIds:[],acceptance:{verifierId:'human',description:'Check ownership'}},signal});
   if(value.message.text==='approval'){
    const context=await permissionHost.context(session),approvalId='approval-'+requestId;
    const decision=await permissionHost.request({...context,...session,requestId},{approvalId,requestId,rootSessionId:session.nativeSessionId,sessionId:session.nativeSessionId,callId:'call-'+requestId,toolName:'exec_command',cwd:context.workingDirectory,arguments:{command:'echo approval-fixture'}},{signal});
    await permissionHost.delivered(context,approvalId,{outcome:decision.outcome,delivered:true});
    if(signal.aborted)throw Object.assign(Error('stopped'),{code:'INTERRUPTED'});
   }
   if(value.message.text==='question'){
    const context=await permissionHost.context(session),questionId='question-'+requestId;
    const answer=await permissionHost.question({...context,...session,requestId},{questionId,requestId,rootSessionId:session.nativeSessionId,sessionId:session.nativeSessionId,questions:[{id:'choice',question:'Which version?',options:[{label:'One'},{label:'Two'}]}]},{signal});
    await permissionHost.delivered(context,questionId,{outcome:answer.cancelled?'cancelled':'answered',delivered:true});
    if(signal.aborted)throw Object.assign(Error('stopped'),{code:'INTERRUPTED'});
   }
   yield {kind:'message.completed',data:{text:'done'}};
  },
 })});
 const created=await f.create(),id=created.conversation.id;
 return {...f,id};
}
async function pending(f){for(let i=0;i<200;i++){const row=f.service.snapshot(f.id).approvals?.find(a=>a.state==='pending');if(row)return row;await new Promise(r=>setTimeout(r,5));}assert.fail('A real durable approval must appear while the main input is waiting');}

test('permission_menu_changes_a_plain_chat_with_native_receipt_and_optimistic_idempotency',async t=>{
 const f=await fixture(t);
 const before=await f.request('/api/conversations/'+f.id+'/permissions');
 assert.equal(before.res.status,200,'Expose actual permission settings without creating a team task');
 assert.equal(before.data.preset,'workspace-write');assert.equal(before.data.revision,0);
 const change={clientId:'permission-change-one',expectedRevision:0,preset:'read-only'};
 const first=await f.request('/api/conversations/'+f.id+'/permissions',change);
 assert.equal(first.res.status,200);assert.equal(first.data.state,'ready');assert.equal(first.data.preset,'read-only');assert.equal(first.data.revision,1);assert.equal(first.data.applied.verified,true);
 assert.deepEqual((await f.request('/api/conversations/'+f.id+'/permissions',change)).data,first.data);
 const conflict=await f.request('/api/conversations/'+f.id+'/permissions',{...change,clientId:'permission-change-stale',preset:'danger-full-access'});
 assert.equal(conflict.data.code,'PERMISSION_CONFLICT');
 assert.equal(f.repository.list('execution').length,0);assert.equal(f.service.snapshot(f.id).messages.length,0);
});

test('approval_cards_persist_and_answers_cannot_cross_chats_or_repeat_a_grant',async t=>{
 const f=await fixture(t);assert.ok(f.service.permissions,'Connect the durable permission service');
 await f.service.sendMessage(f.id,{clientId:'approval-message-one',text:'approval'});const row=await pending(f);
 assert.equal(typeof row.cwd,'string');assert.ok(row.cwd.length>0);assert.equal(row.toolName,'exec_command');assert.deepEqual(row.arguments,{command:'echo approval-fixture'});
 const other=await f.create(),path='/api/conversations/'+f.id+'/approvals/'+row.id+'/decision';
 const answer={clientId:'approval-answer-one',expectedRevision:row.permissionRevision,outcome:'allowed-once'};
 assert.equal((await f.request('/api/conversations/'+other.conversation.id+'/approvals/'+row.id+'/decision',answer)).data.code,'APPROVAL_NOT_FOUND');
 const first=await f.request(path,answer);assert.equal(first.res.status,200);assert.equal(first.data.outcome,'allowed-once');
 assert.deepEqual((await f.request(path,answer)).data,first.data);
 assert.equal((await f.request(path,{...answer,clientId:'approval-answer-conflict',outcome:'rejected'})).data.code,'APPROVAL_RESOLVED');
 await f.service.whenIdle(f.id);const saved=f.service.snapshot(f.id).approvals.find(a=>a.id===row.id);assert.equal(saved.state,'delivered');assert.equal(saved.outcome,'allowed-once');
});

test('permission_change_withdraws_waiting_approvals_and_late_answers_stay_closed',async t=>{
 const f=await fixture(t);assert.ok(f.service.permissions,'Connect the durable permission service');
 await f.service.sendMessage(f.id,{clientId:'approval-message-stop',text:'approval'});const row=await pending(f);
 const response=await f.request('/api/conversations/'+f.id+'/permissions',{clientId:'permission-change-stop',expectedRevision:0,preset:'read-only'});
 assert.equal(response.res.status,200);assert.equal(response.data.state,'ready');
 const saved=f.service.snapshot(f.id).approvals.find(a=>a.id===row.id);assert.equal(saved.state,'cancelled');
 const late=await f.request('/api/conversations/'+f.id+'/approvals/'+row.id+'/decision',{clientId:'approval-answer-late',expectedRevision:0,outcome:'allowed-once'});
 assert.ok(late.res.status>=400);assert.equal(f.service.snapshot(f.id).messages.find(m=>m.role==='user').status,'interrupted');
});

test('unconfirmed_native_permission_change_blocks_new_work_instead_of_claiming_success',async t=>{
 const f=await fixture(t,{failApply:true});assert.ok(f.service.permissions,'Connect the durable permission service');
 const response=await f.request('/api/conversations/'+f.id+'/permissions',{clientId:'permission-native-failure',expectedRevision:0,preset:'read-only'});
 assert.ok(response.res.status>=400);assert.equal(f.service.snapshot(f.id).permissions.state,'blocked');
 await assert.rejects(f.service.sendMessage(f.id,{clientId:'blocked-new-message',text:'run now'}),{code:'PERMISSION_CHANGE_PENDING'});
 assert.equal(f.service.snapshot(f.id).messages.length,0);
});

test('native_human_questions_keep_original_ids_and_cannot_be_approved_as_tool_operations',async t=>{
 const f=await fixture(t);assert.ok(f.service.permissions);
 await f.service.sendMessage(f.id,{clientId:'native-question-message',text:'question'});const row=await pending(f);
 assert.equal(row.kind,'question');assert.equal(row.questions[0].id,'choice');
 const base='/api/conversations/'+f.id+'/approvals/'+row.id;
 assert.equal((await f.request(base+'/decision',{clientId:'wrong-question-action',expectedRevision:0,outcome:'allowed-once'})).data.code,'INVALID_APPROVAL');
 assert.equal((await f.request(base+'/answer',{clientId:'wrong-question-id',expectedRevision:0,answers:[{id:'other',selected:['One']}]})).data.code,'INVALID_QUESTION_ANSWER');
 const payload={clientId:'native-question-answer',expectedRevision:0,answers:[{id:'choice',selected:['Two']}]};
 const first=await f.request(base+'/answer',payload);assert.equal(first.res.status,200);assert.equal(first.data.outcome,'answered');
 assert.deepEqual((await f.request(base+'/answer',payload)).data,first.data);
 await f.service.whenIdle(f.id);assert.equal(f.service.snapshot(f.id).approvals.find(a=>a.id===row.id).state,'delivered');
});

test('concurrent_permission_change_joins_one_operation_and_blocks_startup_races',async t=>{
 let release,started;const entered=new Promise(r=>started=r),barrier=new Promise(r=>release=r);
 const f=await fixture(t,{beforeApply:()=>{started();return barrier;}});
 const payload={clientId:'permission-concurrent-one',expectedRevision:0,preset:'read-only'};
 const one=f.service.permissions.change(f.id,payload);await entered;
 const two=f.service.permissions.change(f.id,payload);
 await assert.rejects(f.service.sendMessage(f.id,{clientId:'permission-racing-message',text:'work'}),{code:'PERMISSION_CHANGE_PENDING'});
 assert.equal(f.service.persistence.load(f.id).permissionChanges.length,1);release();
 assert.deepEqual(await one,await two);assert.equal(f.service.snapshot(f.id).messages.length,0);
});

test('cold_start_invalidates_pending_native_requests',async t=>{
 const f=await fixture(t);await f.service.sendMessage(f.id,{clientId:'cold-approval-message',text:'approval'});const row=await pending(f);
 const fresh=new ConversationPermissions({service:f.service});fresh.recover();
 assert.equal(f.service.snapshot(f.id).approvals.find(a=>a.id===row.id).state,'cancelled');
 assert.throws(()=>fresh.decide(f.id,row.id,{clientId:'cold-late-answer',expectedRevision:0,outcome:'allowed-once'}),{code:'APPROVAL_RESOLVED'});
 await f.service.interrupt(f.id);
});

test('permission_revocation_during_async_native_scope_check_cannot_admit_the_old_call',async t=>{
 const f=await fixture(t);let entered,release;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r),context={conversationId:f.id,revision:0,assertCurrent(){},authorizeNative:async()=>{entered();await gate;return {kind:'allow'};}};
 const pending=f.service.permissions.host(()=>context).authorize(context,{name:'write'});await waiting;
 f.service.persistence.mutate(f.id,'test.permission_revoked',s=>{s.conversation.permissions={preset:'read-only',revision:1,state:'changing'};});release();await assert.rejects(pending,{code:'PERMISSION_CHANGE_PENDING'});
});

test('worker_requests_inherit_policy_route_to_the_owner_and_keep_a_live_lease_during_human_wait',async t=>{
 const coreOptions={adapterFactory:({permissionHost})=>({supportsApprovals:true,async openSession(ref){return {...ref,nativeSessionId:'worker-'+ref.activationId,profile:'sdk'};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},async *sendInput({session,requestId,signal}){
  const context=await permissionHost.context(session),approvalId='worker-'+requestId;
  const result=await permissionHost.request({...context,...session,requestId},{approvalId,requestId,sessionId:session.nativeSessionId,rootSessionId:session.nativeSessionId,toolName:'mcp__hive__hive_delegate',callId:'worker-call',arguments:{purpose:'coordinate'},reason:'Confirm coordination'},{signal});
  await permissionHost.delivered(context,approvalId,{outcome:result.outcome,delivered:true});yield {kind:'message.completed',data:{text:'worker returned'}};
 }})};
 const f=await fixture(t,{coreOptions});await f.service.permissions.change(f.id,{clientId:'worker-inherited-policy',expectedRevision:0,preset:'read-only'});
 await f.service.sendMessage(f.id,{clientId:'worker-start-message',text:'start-worker'});await f.service.whenIdle(f.id);const row=await pending(f);
 assert.ok(row.executionId);assert.ok(row.taskId);assert.equal(row.permissionRevision,1);assert.equal(row.preset,'read-only');
 const task=f.runtime.read(row.executionId).tasks.find(t=>t.id===row.taskId);assert.ok(task.leaseExpiresAt>Date.now()+50*60*1000);
 await f.service.permissions.change(f.id,{clientId:'worker-stop-policy',expectedRevision:1,preset:'workspace-write'});
 assert.equal(f.runtime.read(row.executionId).execution.status,'paused');assert.equal(f.service.snapshot(f.id).approvals.find(a=>a.id===row.id).state,'cancelled');
});

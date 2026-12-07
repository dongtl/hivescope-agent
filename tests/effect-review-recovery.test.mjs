import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {conversationApp} from './helpers/conversation-app.mjs';
import {CoreToolReceipts} from '../server/tools/core-receipts.mjs';

const evidence=group=>group.effects.map(effect=>({callId:effect.callId,token:effect.token,resolution:'succeeded',evidence:'Inspected the exact owned file and operation log; recorded result matches.'}));
async function lostWrite(t){
 let turns=0;
 const f=await conversationApp(t,{respond:async({value,invoke})=>{
  if(value.message.text!=='write')return 'Continuing after reviewed operations.';
  try{const r=await invoke('file.write',{path:'candidate/result.txt',content:'written-once'},'alias-'+(++turns));return r.state;}
  catch(error){return 'Operation refused: '+error.code;}
 }});
 const id=(await f.create()).conversation.id,payload={clientId:'lost-write-message',text:'write',attachmentIds:[]};
 f.repository.db.exec("CREATE TRIGGER fail_review_write BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected write receipt failure'); END;");
 try{await f.service.sendMessage(id,payload);await f.service.whenIdle(id);}finally{f.repository.db.exec('DROP TRIGGER fail_review_write');}
 const message=f.service.persistence.load(id).messages.find(m=>m.clientId===payload.clientId);
 assert.equal(message.status,'unknown');
 assert.equal(await readFile(join(f.dataDir,'conversations/workspaces',message.attemptId,'candidate/result.txt'),'utf8'),'written-once');
 await assert.rejects(f.service.sendMessage(id,{clientId:'blocked-followup',text:'continue'}),{code:'RECONCILE_REQUIRED'});
 return {...f,id,payload,original:message};
}

test('actual_mcp_write_can_be_reviewed_and_old_message_retry_cannot_repeat_it',async t=>{
 const f=await lostWrite(t),group=(await f.request('/api/conversations/'+f.id+'/native-effects')).data.groups[0];
 assert.ok(group,'uncertain MCP writes must have a supported review path');
 assert.equal(group.stopConfirmed,true);assert.equal(group.effects[0].arguments.path,'candidate/result.txt');
 const body={clientId:'review-mcp-write',groupId:group.id,effects:evidence(group)};
 const blank={...body,clientId:'review-no-evidence',effects:body.effects.map(e=>({...e,evidence:''}))};
 assert.equal((await f.request('/api/conversations/'+f.id+'/native-effects/review',blank)).data.code,'EVIDENCE_REQUIRED');
 const accepted=await f.request('/api/conversations/'+f.id+'/native-effects/review',body);assert.equal(accepted.res.status,200);
 assert.deepEqual((await f.request('/api/conversations/'+f.id+'/native-effects/review',body)).data,accepted.data);
 let saved=f.service.persistence.load(f.id),reviewed=saved.messages.find(m=>m.id===f.original.id);
 assert.equal(saved.toolReceipts[0].receipt.reconciliationProof,'human-reviewed-mcp-effect');
 assert.equal(reviewed.reviewedToolCalls.length,1);
 await f.service.sendMessage(f.id,f.payload);await f.service.whenIdle(f.id);
 saved=f.service.persistence.load(f.id);const retried=saved.messages.find(m=>m.id===f.original.id);
 assert.notEqual(retried.attemptId,f.original.attemptId);assert.equal(retried.status,'completed');
 await assert.rejects(stat(join(f.dataDir,'conversations/workspaces',retried.attemptId,'candidate/result.txt')),{code:'ENOENT'});
 assert.ok(saved.messages.some(m=>m.role==='assistant'&&m.text.includes('OPERATION_ALREADY_REVIEWED')));
 await f.service.sendMessage(f.id,{...f.payload,clientId:'new-explicit-write'});await f.service.whenIdle(f.id);
 const fresh=f.service.persistence.load(f.id).messages.find(m=>m.clientId==='new-explicit-write');assert.equal(fresh.status,'completed');
 assert.equal(await readFile(join(f.dataDir,'conversations/workspaces',fresh.attemptId,'candidate/result.txt'),'utf8'),'written-once');
});

test('mcp_review_token_is_bound_to_the_operation_digest_and_only_one_review_wins',async t=>{
 const f=await lostWrite(t),group=(await f.request('/api/conversations/'+f.id+'/native-effects')).data.groups[0];assert.ok(group);
 const body={clientId:'stale-mcp-review',groupId:group.id,effects:evidence(group)};
 f.service.persistence.mutate(f.id,'fixture.changed_digest',s=>{s.toolReceipts[0].receipt.digest='changed-operation-digest';});
 assert.equal((await f.request('/api/conversations/'+f.id+'/native-effects/review',body)).data.code,'EVIDENCE_REQUIRED');
 const fresh=(await f.request('/api/conversations/'+f.id+'/native-effects')).data.groups[0];assert.notEqual(fresh.effects[0].token,group.effects[0].token);
 const result=await Promise.all(['first-proof','second-proof'].map(clientId=>f.request('/api/conversations/'+f.id+'/native-effects/review',{clientId,groupId:fresh.id,effects:evidence(fresh)})));
 assert.equal(result.filter(r=>r.res.status===200).length,1);
 const row=f.service.persistence.load(f.id).toolReceipts[0].receipt;assert.equal(row.reconciliationProof,'human-reviewed-mcp-effect');
});

test('task_review_requires_existing_and_missing_effect_evidence_without_erasing_explicit_pause',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id;
 const actor={kind:'human',id:'local-user',scopeId:'review-fixture'};
 const executionId=(await f.runtime.command({commandId:'review-work',actor,kind:'execution.start',payload:{conversationId:id,goal:'effect recovery',inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;
 await f.runtime.executor.close();
 const s=f.runtime.read(executionId),task=s.tasks[0],agent=s.agents[0],fence=f.runtime.leaseTask({executionId,taskId:task.id,agentId:agent.id});
 await new CoreToolReceipts(f.runtime).set(JSON.stringify([task.scopeId,agent.activationId,'known-mcp']),{callId:'known-mcp',requestId:fence.attemptId,scopeId:task.scopeId,activationId:agent.activationId,tool:'file.write',state:'unknown',digest:'known-digest'});
 f.runtime.update(executionId,{kind:'fixture.uncertainty'},s=>{Object.assign(s.tasks[0],{status:'unknown',held:true,nativeStopConfirmed:true,pendingEffects:['known-mcp','missing-call'],holds:['existing-pause']});s.controls.push({id:'existing-pause',target:{kind:'task',id:task.id},taskIds:[task.id],action:'pause',state:'settled'});});
 const group=(await f.request('/api/conversations/'+id+'/native-effects')).data.groups.find(g=>g.taskId===task.id);assert.ok(group);assert.equal(group.effects.length,2);assert.ok(group.effects.some(e=>e.missingReceipt));
 const body={clientId:'review-both-effects',groupId:group.id,effects:evidence(group)};
 assert.equal((await f.request('/api/conversations/'+id+'/native-effects/review',{...body,clientId:'partial-review',effects:body.effects.slice(0,1)})).data.code,'EVIDENCE_REQUIRED');
 assert.equal((await f.request('/api/conversations/'+id+'/native-effects/review',body)).res.status,200);
 const after=f.runtime.read(executionId).tasks[0];assert.deepEqual(after.pendingEffects,[]);assert.equal(after.status,'paused');assert.ok(after.holds.includes('existing-pause'));assert.equal(after.effectReconciliations.length,2);assert.ok(after.effectReconciliations.some(e=>e.missingReceipt&&e.callId==='missing-call'));
 await assert.rejects(f.runtime.command({commandId:'resume-missing-review',actor,kind:'control.resume',payload:{executionId,target:{kind:'task',id:task.id}}}),{code:'REVISION_REQUIRED'});
});


for(const coreGateway of [false,true])test('reviewed_worker_mcp_write_is_not_repeated_with_a_new_operation_alias_'+coreGateway,async t=>{
 let f,turns=0;
 f=await conversationApp(t,{coreOptions:{adapterFactory:({toolHost})=>({
  async openSession(ref){return ref;},async resume(ref){return ref;},async checkpoint(ref){return ref;},async inspectSession(){return {state:'stopped'};},async close(){},
  async *sendInput({session,requestId}){
   const receipt=await toolHost.invoke({...session,requestId,tool:'file.write',callId:'worker-alias-'+(++turns),args:{path:'candidate/result.txt',content:'worker-write'}});
   yield {kind:'message.completed',data:{text:receipt.state}};
  },
 })}});
 const id=(await f.create()).conversation.id,actor={kind:'human',id:'local-user',scopeId:'worker-review'},wait=async predicate=>{for(let i=0;i<300;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw Error('worker state did not converge');};
 f.repository.db.exec("CREATE TRIGGER lose_worker_write BEFORE UPDATE ON core_entities WHEN NEW.kind='toolReceipt' AND json_extract(NEW.body,'$.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected worker receipt failure'); END;");
 let executionId;
 try{executionId=(await f.runtime.command({commandId:'worker-review-work',actor,kind:'execution.start',payload:{conversationId:id,goal:'write and deliver',inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;await wait(()=>f.runtime.read(executionId).tasks[0].status==='unknown'&&!f.runtime.executor.active.size);}
 finally{f.repository.db.exec('DROP TRIGGER lose_worker_write');}
 const old=f.runtime.read(executionId).tasks[0];assert.equal(await readFile(join(f.dataDir,'core/workspaces',old.attemptId,'candidate/result.txt'),'utf8'),'worker-write');
 const group=(await f.request('/api/conversations/'+id+'/native-effects')).data.groups.find(g=>g.taskId===old.id);assert.ok(group);
 if(coreGateway)await f.runtime.command({commandId:'core-review-worker-write',actor,kind:'human.answer',payload:{executionId,taskId:old.id,effects:evidence(group)}});
 else assert.equal((await f.request('/api/conversations/'+id+'/native-effects/review',{clientId:'review-worker-write',groupId:group.id,effects:evidence(group)})).res.status,200);
 await f.runtime.command({commandId:'resume-reviewed-worker',actor,kind:'control.resume',payload:{executionId,target:{kind:'task',id:old.id}}});
 await wait(()=>turns===2&&!f.runtime.executor.active.size);
 const next=f.runtime.read(executionId).tasks[0];assert.notEqual(next.attemptId,old.attemptId);
 await assert.rejects(stat(join(f.dataDir,'core/workspaces',next.attemptId,'candidate/result.txt')),{code:'ENOENT'});
 assert.ok(f.runtime.read(executionId).toolReceipts.some(r=>r.state==='failed'&&r.resultSummary?.error?.code==='OPERATION_ALREADY_REVIEWED'));
});


test('mcp_unknown_write_and_review_guards_survive_two_service_restarts',async t=>{
 const f=await lostWrite(t);await f.app.close();
 const {createApp}=await import('../server/main.mjs');
 const open=()=>createApp({dataDir:f.dataDir,harness:false,conversationOptions:{capability:()=>({ready:true,model:'fixture',profile:'fixture'}),adapterFactory:({toolHost})=>({
  async openSession(ref){return {...ref,nativeSessionId:'fixture-reopened'};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async close(){},async inspectSession(){return {state:'stopped'};},
  async *sendInput({session,requestId,input}){
   let text='continued';try{await toolHost.invoke({...session,requestId,tool:'file.write',callId:'new-alias-after-restart',args:{path:'candidate/result.txt',content:'written-once'}});}catch(error){text=error.code;}yield {kind:'message.completed',data:{text}};
  },
 })},coreOptions:{adapterFactory:()=>({async close(){}})}});
 let reopened=open(),body,accepted;
 try{
  await reopened.ready;
  const service=reopened.coordinator.conversations,group=service.permissions.effects(f.id)[0];
  assert.ok(group,'the unresolved write remains reviewable after restart');
  assert.equal(service.persistence.load(f.id).messages.find(m=>m.id===f.original.id).status,'unknown');
  body={clientId:'restart-reviewed-write',groupId:group.id,effects:evidence(group)};
  accepted=await service.permissions.reviewEffects(f.id,body);assert.equal(accepted.reviewed,true);
  await service.sendMessage(f.id,f.payload);await service.whenIdle(f.id);
  const saved=service.persistence.load(f.id),message=saved.messages.find(m=>m.id===f.original.id);
  assert.equal(message.status,'completed');assert.equal(message.reviewedToolCalls.length,1);
  assert.ok(saved.messages.some(m=>m.role==='assistant'&&m.text==='OPERATION_ALREADY_REVIEWED'));
  await assert.rejects(stat(join(f.dataDir,'conversations/workspaces',message.attemptId,'candidate/result.txt')),{code:'ENOENT'});
 }finally{await reopened.close();}
 reopened=open();
 try{
  await reopened.ready;const service=reopened.coordinator.conversations;
  assert.deepEqual(await service.permissions.reviewEffects(f.id,body),accepted);
  const saved=service.persistence.load(f.id),message=saved.messages.find(m=>m.id===f.original.id);
  assert.equal(message.status,'completed');assert.equal(message.reviewedToolCalls.length,1);assert.equal(saved.toolReceipts[0].receipt.reconciliationProof,'human-reviewed-mcp-effect');assert.equal(service.permissions.effects(f.id).length,0);
 }finally{await reopened.close();}
});

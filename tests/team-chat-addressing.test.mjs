import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {conversationApp} from './helpers/conversation-app.mjs';
import {projectApp,until} from './helpers/project-app.mjs';
import {createChatWork,settleChat} from '../server/core/team-chat.mjs';
import {planDispatch} from '../server/core/scheduler.mjs';
const actor={kind:'human',id:'local-user',scopeId:'chat-address-fixture'};
async function setup(t){const f=await conversationApp(t);await f.runtime.executor.close();const conversationId=(await f.create()).conversation.id;const file=await f.service.uploadAttachment(conversationId,{clientId:'chat-material',name:'private-note.txt',stream:Readable.from(['owned material'])});const refs=f.service.attachments.resolve(conversationId,[file.id]);const executionId=(await f.runtime.command({commandId:'chat-work',actor,kind:'execution.start',payload:{conversationId,goal:'Addressed chat',inputs:refs,acceptance:{verifierId:'human'}}})).result.executionId;const root=f.runtime.read(executionId).teams[0];const team=(await f.runtime.command({commandId:'chat-team',actor,kind:'team.create',payload:{executionId,parentId:root.id,name:'Target',inputs:[]}})).result;return {...f,conversationId,executionId,root,team,refs};}
const send=(f,input)=>f.request('/api/executions/'+f.executionId+'/messages',{clientId:crypto.randomUUID(),channel:'team',teamId:f.team.teamId,text:'Please review this source',...input});
test('explicit stable member IDs route one scoped reply and never wake every registered member',async t=>{
 const f=await setup(t),sent=await send(f,{recipientIds:[f.team.leadId]});assert.equal(sent.res.status,201);
 const messageId=sent.data.result.messageId;assert.deepEqual(f.runtime.read(f.executionId).messages.find(m=>m.id===messageId).recipientIds,[f.team.leadId]);
 f.runtime.update(f.executionId,{kind:'team.chat_scheduled'},(s,emit)=>createChatWork(s,emit,Date.now()));const s=f.runtime.read(f.executionId),tasks=s.tasks.filter(t=>t.chatMessageId===messageId);assert.equal(tasks.length,1);assert.equal(tasks[0].preferredAgentId,f.team.leadId);
 const decisions=planDispatch(s,{processes:{limit:16,active:0,queued:0}},Date.now()).filter(d=>d.resultingChange.taskId===tasks[0].id);assert.equal(decisions[0].resultingChange.agentId,f.team.leadId);
});
test('foreign or non-array recipients are refused instead of silently sending to the team lead',async t=>{
 const f=await setup(t);assert.equal((await send(f,{recipientIds:[f.root.leadId]})).res.status,403);assert.equal((await send(f,{recipientIds:'a display name'})).res.status,400);assert.equal(f.runtime.read(f.executionId).messages.length,0);
});
test('quoted private messages remain private and explicit references receive only a target-team grant receipt',async t=>{
 const f=await setup(t),source=(await f.runtime.command({commandId:'private-message',actor,kind:'team.message',payload:{executionId:f.executionId,teamId:f.root.id,text:'private-root-message'}})).result.messageId;
 assert.equal((await send(f,{replyTo:source})).res.status,403);
 const sent=await send(f,{materialRefs:f.refs,recipientIds:[f.team.leadId]});assert.equal(sent.res.status,201);const s=f.runtime.read(f.executionId),target=s.scopes.find(s=>s.id===f.team.scopeId);assert.deepEqual(target.readRefs,f.refs);assert.equal(s.scopes.filter(s=>s.readRefs.some(r=>r.id===f.refs[0].id)).length,2);
 assert.deepEqual(s.messages.find(m=>m.id===sent.data.result.messageId).materialRefs,f.refs);assert.ok(f.repository.listEvents({streamId:'execution:'+f.executionId,after:0,limit:500}).some(e=>e.kind==='team.message_materials_granted'));
});
test('message identity covers reference and quote fields and cancellation before scheduling retains the record',async t=>{
 const f=await setup(t),input={clientId:'chat-retry-digest',materialRefs:f.refs},sent=await send(f,input),messageId=sent.data.result.messageId;
 assert.equal((await send(f,input)).data.result.messageId,messageId);assert.equal((await send(f,{...input,materialRefs:[]})).res.status,409);
 const cancelled=await f.request('/api/executions/'+f.executionId+'/messages/'+messageId+'/cancel',{clientId:'cancel-before-dispatch'});assert.equal(cancelled.res.status,202);
 f.runtime.update(f.executionId,{kind:'team.chat_scheduled'},(s,emit)=>createChatWork(s,emit,Date.now()));const s=f.runtime.read(f.executionId);assert.equal(s.tasks.filter(t=>t.chatMessageId===messageId).length,0);assert.equal(s.messages.find(m=>m.id===messageId).replyCancelled,true);
});
test('scheduled attachment chat copies version references from the real transactional draft',async t=>{
 const f=await setup(t),sent=await send(f,{materialRefs:f.refs}),messageId=sent.data.result.messageId;
 f.runtime.update(f.executionId,{kind:'team.chat_scheduled'},(s,emit)=>createChatWork(s,emit,Date.now()));
 const task=f.runtime.read(f.executionId).tasks.find(t=>t.chatMessageId===messageId);assert.deepEqual(task.inputs,f.refs);assert.deepEqual(task.chatMaterialRefs,f.refs);
});
test('two explicit recipients keep separate replies and settle the source only after both reply',async t=>{
 const f=await setup(t),extra='registered-fixture-peer';f.runtime.update(f.executionId,{kind:'fixture.member_registered'},s=>{const lead=s.agents.find(a=>a.id===f.team.leadId);s.agents.push({...lead,id:extra,name:'Another actual identity',activationId:'second-address-activation',status:'idle'});});
 const sent=await send(f,{recipientIds:[f.team.leadId,extra]}),messageId=sent.data.result.messageId;f.runtime.update(f.executionId,{kind:'team.chat_scheduled'},(s,emit)=>createChatWork(s,emit,Date.now()));
 const tasks=f.runtime.read(f.executionId).tasks.filter(t=>t.chatMessageId===messageId);assert.equal(tasks.length,2);
 for(const [index,task] of tasks.entries()){const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:task.preferredAgentId});f.runtime.update(f.executionId,{kind:'fixture.native_reply_settled'},(s,emit)=>{const current=f.runtime.assertFence(s,fence);settleChat(s,current,'Reply '+index,emit,Date.now());});assert.equal(f.runtime.read(f.executionId).messages.find(m=>m.id===messageId).replyHandled,index===1);}
 assert.equal(f.runtime.read(f.executionId).messages.filter(m=>m.replyTo===messageId).length,2);
});
test('a running addressed reply stops through its original task-control receipt',async t=>{
 let entered;const active=new Promise(r=>entered=r),f=await projectApp(t,{worker:async({value,signal})=>{if(value.task.purpose==='team_chat'){entered();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}return 'fixture';}});
 const conversationId=(await f.create()).conversation.id,executionId=(await f.runtime.command({commandId:'running-chat-work',actor,kind:'execution.start',payload:{conversationId,goal:'work',inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;
 await until(()=>!f.runtime.executor.active.size,'business turn settled');await f.runtime.command({commandId:'running-chat-pause',actor,kind:'control.pause',payload:{executionId,target:{kind:'execution',id:executionId}}});await Promise.all([...f.runtime.pendingControls]);
 const root=f.runtime.read(executionId).teams[0],sent=await f.request('/api/executions/'+executionId+'/messages',{clientId:'running-chat-source',channel:'team',teamId:root.id,text:'Reply until stopped',recipientIds:[root.leadId]});await active;
 const messageId=sent.data.result.messageId,stopped=await f.request('/api/executions/'+executionId+'/messages/'+messageId+'/cancel',{clientId:'running-chat-stop'});assert.equal(stopped.res.status,202);
 await until(()=>!f.runtime.executor.active.size,'chat stopped');const s=f.runtime.read(executionId),task=s.tasks.find(t=>t.chatMessageId===messageId);assert.equal(task.status,'cancelled');assert.equal(task.nativeStopConfirmed,true);assert.ok(s.controls.some(c=>c.action==='cancel'&&c.taskIds.includes(task.id)));assert.ok(s.messages.some(m=>m.id===messageId));
});

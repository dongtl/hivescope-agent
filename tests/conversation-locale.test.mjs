import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {conversationApp} from './helpers/conversation-app.mjs';
import {digest} from '../server/core/contracts.mjs';

test('new English conversation titles are generated separately from explicit user titles',async t=>{
 const f=await conversationApp(t),automatic=await f.service.create({clientId:'english-create',locale:'en'});
 assert.equal(automatic.conversation.title,'New chat');
 await f.service.sendMessage(automatic.conversation.id,{clientId:'english-first-message',text:'A real goal',attachmentIds:[],locale:'en'});await f.service.whenIdle(automatic.conversation.id);assert.equal(f.service.snapshot(automatic.conversation.id).conversation.title,'A real goal');
 const named=await f.service.create({clientId:'explicit-chinese-title',title:'新对话',locale:'en'});await f.service.sendMessage(named.conversation.id,{clientId:'explicit-first-message',text:'Keep my chosen title',attachmentIds:[],locale:'en'});await f.service.whenIdle(named.conversation.id);assert.equal(f.service.snapshot(named.conversation.id).conversation.title,'新对话');
});

test('message locale supplies a default reply-language hint without changing original text or native history',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,text='用户原文 / original user text';
 await f.service.sendMessage(id,{clientId:'locale-first',text,attachmentIds:[],locale:'en'});await f.service.whenIdle(id);
 assert.equal(f.seen[0].message.text,text);assert.equal(f.seen[0].message.locale,'en');assert.match(f.seen[0].instructions,/default.*English/i);assert.match(f.seen[0].instructions,/explicit.*user.*language/i);
 await f.service.sendMessage(id,{clientId:'locale-second',text:'保留正文',attachmentIds:[],locale:'zh-CN'});await f.service.whenIdle(id);
 assert.match(f.seen[1].instructions,/Simplified Chinese/);assert.equal(f.sessions[0].nativeSessionId,f.sessions[1].nativeSessionId);
 assert.equal(f.service.snapshot(id).messages[0].text,text);
});
test('locale is frozen in new message identity while legacy messages keep their exact digest and absent locale',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,input={clientId:'locale-idempotent',text:'hello',attachmentIds:[],locale:'en'};
 await f.service.sendMessage(id,input);await f.service.whenIdle(id);await f.service.sendMessage(id,input);assert.equal(f.seen.length,1);
 await assert.rejects(f.service.sendMessage(id,{...input,locale:'zh-CN'}),{code:'IDEMPOTENCY_CONFLICT'});
 const legacy={clientId:'legacy-locale-absent',text:'legacy original',attachmentIds:[]};await f.service.sendMessage(id,legacy);await f.service.whenIdle(id);
 const stored=f.service.persistence.load(id).messages.find(m=>m.clientId===legacy.clientId);
 assert.equal(stored.locale,undefined);assert.equal(stored.requestDigest,digest({text:legacy.text,attachmentIds:[],executionId:null,newWork:false}));
 await assert.rejects(f.service.sendMessage(id,{clientId:'bad-locale',text:'invalid',attachmentIds:[],locale:'fr'}),{code:'INVALID_LOCALE'});
});
test('API errors honor the requested language without translating stored messages, and picker captures its launch locale',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,head=f.service.snapshot(id).headSeq;
 const en=await f.request('/api/conversations/'+id+'/messages',{clientId:'invalid-text',text:17,attachmentIds:[]},{headers:{'accept-language':'en-US'}});
 assert.equal(en.data.code,'INVALID_COMMAND');assert.equal(en.data.error,'Invalid message length or format');assert.equal(f.service.snapshot(id).headSeq,head);
 const zh=await f.request('/api/conversations/'+id+'/messages',{clientId:'invalid-text',text:17,attachmentIds:[]},{headers:{'accept-language':'zh-CN'}});assert.equal(zh.data.error,'消息长度或格式无效');
 const unspecified=await f.request('/api/conversations/'+id+'/messages',{clientId:'invalid-text-star',text:17,attachmentIds:[]},{headers:{'accept-language':'*'}});assert.equal(unspecified.data.error,'消息长度或格式无效');
 let captured;f.service.local.picker=async input=>{captured=input.locale;return {paths:[]};};await f.request('/api/conversations/'+id+'/local/pick',{clientId:'pick-language',kind:'file'},{headers:{'accept-language':'en'}});assert.equal(captured,'en');
});
test('English team chat retains its submitted locale through task creation and model input',async t=>{
 const inputs=[];const f=await conversationApp(t,{coreOptions:{adapterFactory:()=>({async openSession(ref){return ref;},async resume(ref){return ref;},async checkpoint(ref){return ref;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},async *sendInput({input}){inputs.push(JSON.parse(input));yield {kind:'message.completed',data:{text:'Original team reply / 保留组回复'}};}})},respond:async({invoke})=>{const r=await invoke('hive.startExecution',{goal:'scope locale test',attachmentIds:[],acceptance:{verifierId:'human',description:'Human review'}});assert.equal(r.state,'succeeded');return 'registered';}}),id=(await f.create()).conversation.id;
 await f.service.sendMessage(id,{clientId:'start-locale-work',text:'start',attachmentIds:[],locale:'en'});await f.service.whenIdle(id);const executionId=f.service.snapshot(id).conversation.executionIds[0];
 await f.request('/api/executions/'+executionId+'/control',{clientId:'pause-locale-work',action:'pause'});await Promise.all(f.runtime.pendingControls||[]);
 const initial=f.runtime.read(executionId);assert.equal(initial.execution.locale,'en');assert.equal(initial.agents[0].name,'Queen');assert.equal(initial.teams[0].name,'Coordination team');
 const teamId=initial.teams[0].id,request={clientId:'english-team-message',channel:'team',teamId,text:'保持这个问题原文',locale:'en'};
 const result=await f.request('/api/executions/'+executionId+'/messages',request);assert.equal(result.res.status,201);const messageId=result.data.result.messageId;
 for(let i=0;i<100&&!f.runtime.read(executionId).tasks.some(t=>t.chatMessageId===messageId);i++)await delay(10);
 const state=f.runtime.read(executionId),message=state.messages.find(m=>m.id===messageId),task=state.tasks.find(t=>t.chatMessageId===messageId);
 assert.equal(message.locale,'en');assert.equal(message.text,request.text);assert.equal(task.locale,'en');for(let i=0;i<100&&!inputs.some(v=>v.task.purpose==='team_chat');i++)await delay(10);const chatInput=inputs.find(v=>v.task.purpose==='team_chat');assert.ok(chatInput);assert.match(chatInput.instructions,/default.*English/i);assert.doesNotMatch(chatInput.instructions,/naturally in Chinese/i);assert.equal(chatInput.task.goal,request.text);
 const conflict=await f.request('/api/executions/'+executionId+'/messages',{...request,locale:'zh-CN'});assert.equal(conflict.data.code,'IDEMPOTENCY_CONFLICT');
});

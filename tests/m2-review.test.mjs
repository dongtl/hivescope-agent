import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { conversationApp } from './helpers/conversation-app.mjs';
import { publicChanges, publicEntity } from '../server/core/public.mjs';
import { ExecutionLog } from '../shared/core-projection.mjs';
import { work } from './helpers/core-runtime.mjs';

test('committed wrapper versions determine first and updated artifact download identities', () => {
  const log = new ExecutionLog();
  for (const [seq, version, body] of [[1,1,{id:'file',path:'answer.txt',digest:'A'}],[2,2,{id:'file',path:'answer.txt',digest:'B',version:1}]]) {
    log.append([{streamId:'execution:e',seq,timestamp:seq,kind:'artifact.published',data:{publicChanges:publicChanges([{kind:'artifact',id:'file',version,body}])}}]);
    assert.equal(log.view.artifacts.file.version,version);
  }
  log.seek(1);assert.equal(log.view.artifacts.file.digest,'A');assert.equal(log.view.artifacts.file.version,1);
  log.followLive();assert.equal(log.view.artifacts.file.digest,'B');assert.equal(log.view.artifacts.file.version,2);
});

test('public verification summaries exclude private diagnostics and arbitrary assertion values', () => {
  const value=publicEntity('verification',{id:'v',result:{passed:false,error:'TESTS_FAILED',output:'C:/private/checker secret-source',expected:{sum:40,count:4,secret:'secret-source'},actual:{sum:41,source:'secret-source'}}});
  assert.equal(JSON.stringify(value).includes('secret-source'),false);assert.equal(JSON.stringify(value).includes('C:/private'),false);
  assert.deepEqual(value.result.expected,{sum:40,count:4});assert.equal(value.result.actual.sum,41);
});

test('attachment-only failed messages retain their original request body for idempotent retry',async t=>{
  let ready=false;const f=await conversationApp(t,{capability:()=>({ready,code:'CAPABILITY_NOT_READY'})}),c=await f.create(),id=c.conversation.id;
  const a=await f.service.uploadAttachment(id,{clientId:'only-file',name:'notes.txt',stream:Readable.from(['notes'])});
  await assert.rejects(f.service.sendMessage(id,{clientId:'only-files-message',text:'',attachmentIds:[a.id]}));
  const m=f.service.snapshot(id).messages[0];assert.equal(m.text,'');ready=true;
  await f.service.sendMessage(id,{clientId:m.clientId,text:m.text,attachmentIds:m.attachmentIds});await f.service.whenIdle(id);
  assert.equal(f.service.snapshot(id).messages.filter(m=>m.role==='user').length,1);assert.equal(f.service.snapshot(id).messages[0].status,'completed');
});

test('queued master turns cannot pass an unresolved earlier tool effect',async t=>{
  let release;const gate=new Promise(r=>release=r);const f=await conversationApp(t,{respond:async({value,invoke})=>{if(value.message.text==='start'){await gate;await invoke('hive.startExecution',{goal:'work',attachmentIds:[],acceptance:{verifierId:'human'}});}return 'reply';}}),c=await f.create(),id=c.conversation.id;
  f.repository.db.exec("CREATE TRIGGER unknown_turn BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected missing receipt'); END;");
  try{await f.service.sendMessage(id,{clientId:'first-turn',text:'start'});await f.service.sendMessage(id,{clientId:'second-turn',text:'continue'});release();await f.service.whenIdle(id);assert.equal(f.seen.length,1);const m=f.service.snapshot(id).messages.find(m=>m.clientId==='second-turn');assert.equal(m.status,'failed');assert.equal(m.error.code,'RECONCILE_REQUIRED');}finally{release();f.repository.db.exec('DROP TRIGGER unknown_turn');}
  await f.service.reconcile(id);await f.service.sendMessage(id,{clientId:'second-turn',text:'continue'});await f.service.whenIdle(id);assert.equal(f.seen.length,2);
});

test('unreceipted control claims are replaced even when embedded in an ordinary sentence',async t=>{
  const f=await conversationApp(t,{respond:()=> '这项工作已暂停。'}),c=await f.create();await f.service.sendMessage(c.conversation.id,{clientId:'false-claim',text:'暂停一下'});await f.service.whenIdle(c.conversation.id);
  assert.match(f.service.snapshot(c.conversation.id).messages.at(-1).text,/未登记/);
});

test('reconciled cached control receipts still produce the real committed control result',async t=>{
  const f=await conversationApp(t,{respond:async({value,invoke})=>{await invoke(value.message.text==='start'?'hive.startExecution':'hive.control',value.message.text==='start'?{goal:'work',attachmentIds:[],acceptance:{verifierId:'human'}}:{action:'pause'},'stable-alias');return '已暂停。';}}),c=await f.create(),id=c.conversation.id;
  await f.service.sendMessage(id,{clientId:'start-first',text:'start'});await f.service.whenIdle(id);
  const payload={clientId:'pause-retry',text:'pause'};f.repository.db.exec("CREATE TRIGGER unknown_control BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected control terminal failure'); END;");
  try{await f.service.sendMessage(id,payload);await f.service.whenIdle(id);}finally{f.repository.db.exec('DROP TRIGGER unknown_control');}
  await f.service.reconcile(id);await f.service.sendMessage(id,payload);await f.service.whenIdle(id);
  assert.equal(f.runtime.read(f.service.snapshot(id).conversation.executionIds[0]).controls.length,1);assert.match(f.service.snapshot(id).messages.at(-1).text,/已暂停/);
});

test('a bound human answer settles its pending conversation question exactly once',async t=>{
  const f=await conversationApp(t,{respond:async({value,invoke})=>{if(value.message.text==='ask')await invoke('hive.askHuman',{question:'选择哪份资料？',options:['甲','乙']});return '收到';}}),c=await f.create(),id=c.conversation.id;
  await f.service.sendMessage(id,{clientId:'ask-turn-1',text:'ask'});await f.service.whenIdle(id);const q=f.service.snapshot(id).questions[0];
  const answer={clientId:'answer-turn-1',text:'甲',questionId:q.id};await f.service.sendMessage(id,answer);await f.service.whenIdle(id);await f.service.sendMessage(id,answer);
  const after=f.service.snapshot(id).questions[0];assert.equal(after.status,'answered');assert.equal(after.answer,'甲');assert.equal(f.service.snapshot(id).messages.filter(m=>m.clientId==='answer-turn-1').length,1);
});

async function revisionFixture(t){const f=await conversationApp(t);await f.runtime.executor.close();const c=await f.create(),conversationId=c.conversation.id,files=[];for(const[name,text]of[['math.cjs','exports.x=1;'],['quality.cjs','require("node:assert/strict").equal(1,1);']])files.push(await f.service.uploadAttachment(conversationId,{clientId:crypto.randomUUID(),name,stream:Readable.from([text])}));const refs=f.service.attachments.resolve(conversationId,files.map(a=>a.id)),command=(kind,payload)=>f.runtime.command({commandId:crypto.randomUUID(),actor:{kind:'human',id:'reviewer',scopeId:'review'},kind,payload}),executionId=(await command('execution.start',{conversationId,goal:'repair',inputs:refs,acceptance:{verifierId:'human'}})).result.executionId;return {...f,conversationId,files,refs,command,executionId};}

test('a revision containing only new uploaded material selects the unambiguous business root',async t=>{
 const f=await revisionFixture(t),extra=await f.service.uploadAttachment(f.conversationId,{clientId:'revision-extra',name:'new.txt',stream:Readable.from(['new information'])});
 const r=await f.request('/api/executions/'+f.executionId+'/revise',{clientId:'revise-new-input',attachmentIds:[...f.files.map(a=>a.id),extra.id]});
 assert.equal(r.res.status,202);assert.equal(f.runtime.read(f.executionId).tasks[0].inputs.length,3);
});

test('explicit child revision preserves exact registered test refs instead of rediscovering by filename',async t=>{
 const f=await revisionFixture(t);f.runtime.update(f.executionId,{kind:'fixture.root_inputs'},s=>{s.tasks[0].inputs=[f.refs[0]];});
 const child=(await f.command('task.delegate',work(f.executionId,f.runtime.read(f.executionId).teams[0].id,{inputs:f.refs}))).result.taskId;
 const r=await f.request('/api/executions/'+f.executionId+'/revise',{clientId:'revise-child-check',taskIds:[child],acceptance:{verifierId:'workspace-tests',testRefs:[f.refs[1]],description:'the selected original checker'}});
 assert.equal(r.res.status,202);assert.deepEqual(f.runtime.read(f.executionId).tasks.find(t=>t.id===child).acceptance.testRefs,[f.refs[1]]);
});

test('ambiguous revision leaves independent branches and completed chat turns untouched',async t=>{
 const f=await revisionFixture(t);await f.command('task.delegate',work(f.executionId,f.runtime.read(f.executionId).teams[0].id));
 f.runtime.update(f.executionId,{kind:'fixture.chat'},s=>{s.tasks.push({...s.tasks[0],id:'completed-chat',purpose:'team_chat',status:'done'});});const before=f.runtime.read(f.executionId).tasks;
 const r=await f.request('/api/executions/'+f.executionId+'/revise',{clientId:'ambiguous-revise',goal:'update requirements'});
 assert.equal(r.res.status,409);assert.equal(r.data.code,'AMBIGUOUS_TASK');assert.deepEqual(f.runtime.read(f.executionId).tasks,before);
});

test('SSE reconnection honors the last confirmed event rather than its original URL cursor',async t=>{
 const f=await conversationApp(t),c=await f.create(),id=c.conversation.id,head=f.service.snapshot(id).headSeq,controller=new AbortController();
 const response=await fetch(f.base+'/api/conversations/'+id+'/stream?after=0',{headers:{'Last-Event-ID':String(head-1)},signal:controller.signal});const reader=response.body.getReader();
 try{const{value}=await reader.read(),first=Buffer.from(value).toString().match(/id: (\d+)/);assert.equal(Number(first[1]),head);}finally{controller.abort();await reader.cancel().catch(()=>{});}
});

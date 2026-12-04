import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationApp} from './helpers/conversation-app.mjs';
import {stat,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {contextInstructions} from '../server/conversations/context.mjs';
const send=async(f,id,text,clientId=crypto.randomUUID())=>{await f.service.sendMessage(id,{clientId,text});await f.service.whenIdle(id);return f.service.snapshot(id);};
const sync=(f,id)=>f.service.persistence.load(id).conversation.master.contextSync;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

test('normal continuation keeps the native identity without replaying a twelve-message window',async t=>{
 const f=await conversationApp(t,{respond:()=> '确认要求'.repeat(250)}),id=(await f.create()).conversation.id;let previous;
 for(let n=0;n<8;n++){previous=f.service.snapshot(id);await send(f,id,'message-'+n+' '+ '输入资料'.repeat(250));}
 assert.equal(new Set(f.sessions.map(s=>s.nativeSessionId)).size,1);
 assert.ok(f.seen.every(input=>!Object.hasOwn(input,'history')));
 assert.ok(f.seen.every(input=>!input.applicationUpdates));
 assert.ok(f.seen.at(-1).message.text.startsWith('message-7 '));assert.equal(f.seen.at(-1).conversationRecord.path,'source/conversation.jsonl');
 assert.equal(sync(f,id).version,1);assert.equal(f.service.snapshot(id).conversation.master,undefined);
 const current=f.seen.at(-1),baseline={...current,instructions:current.instructions.replace(contextInstructions,''),history:previous.messages.slice(-12).map(({role,text})=>({role,text:text.slice(0,16000)}))};delete baseline.conversationRecord;delete baseline.applicationUpdates;
 const bytes=value=>Buffer.byteLength(JSON.stringify(value));const report={measurement:'application input JSON bytes, not provider token usage',fixture:'8 turns; each user and assistant has about 1000 Chinese characters',oldInputBytes:bytes(baseline),newInputBytes:bytes(current),repeatedHistoryMessages:baseline.history.length};assert.ok(report.newInputBytes<report.oldInputBytes);await mkdir('data/qa/conversation-context',{recursive:true});await writeFile('data/qa/conversation-context/input-size.json',JSON.stringify(report,null,2));
});
test('a corrected visible answer is synchronized once and the next new correction remains pending',async t=>{
 let call=0;const f=await conversationApp(t,{respond:()=>++call===1||call===2?'已经暂停工作':'普通回答'}),id=(await f.create()).conversation.id;
 const first=await send(f,id,'hello'),answer=first.messages.find(m=>m.role==='assistant');
 assert.notEqual(answer.text,'已经暂停工作');assert.deepEqual(sync(f,id).pendingReplyIds,[answer.id]);
 await send(f,id,'continue');const update=f.seen[1].applicationUpdates;
 assert.equal(update.length,1);assert.equal(update[0].messageId,answer.id);assert.equal(update[0].text,answer.text);
 const second=f.service.snapshot(id).messages.filter(m=>m.role==='assistant').at(-1);assert.deepEqual(sync(f,id).pendingReplyIds,[second.id]);
 await send(f,id,'continue again');assert.equal(f.seen[2].applicationUpdates[0].messageId,second.id);assert.deepEqual(sync(f,id).pendingReplyIds,[]);
 await send(f,id,'last');assert.equal(f.seen[3].applicationUpdates,undefined);
});
test('failed input does not acknowledge a pending correction and retry uses the same correction identity',async t=>{
 let call=0;const f=await conversationApp(t,{respond:()=>{call++;if(call===1)return '已经暂停工作';if(call===2)throw Error('fixture unavailable');return '普通回答';}}),id=(await f.create()).conversation.id;
 await send(f,id,'hello');const [replyId]=sync(f,id).pendingReplyIds;
 const failed=await send(f,id,'retry me','context-retry-id');assert.equal(failed.messages.find(m=>m.clientId==='context-retry-id').status,'failed');assert.deepEqual(sync(f,id).pendingReplyIds,[replyId]);
 await send(f,id,'retry me','context-retry-id');assert.equal(f.seen[1].applicationUpdates[0].messageId,f.seen[2].applicationUpdates[0].messageId);assert.deepEqual(sync(f,id).pendingReplyIds,[]);
});
test('unconfirmed checkpoint retains updates until reconciliation and a confirmed retry',async t=>{
 let call=0;const f=await conversationApp(t,{respond:()=>++call===1?'已经暂停工作':'普通回答'}),id=(await f.create()).conversation.id;await send(f,id,'hello');const [replyId]=sync(f,id).pendingReplyIds;
 const original=f.service.adapter.checkpoint;f.service.adapter.checkpoint=async()=>{throw Error('fixture unconfirmed checkpoint');};
 await send(f,id,'retry checkpoint','checkpoint-retry');assert.deepEqual(sync(f,id).pendingReplyIds,[replyId]);
 f.service.adapter.checkpoint=original;f.service.adapter.inspectSession=async()=>({state:'stopped'});await f.service.reconcile(id);
 await send(f,id,'retry checkpoint','checkpoint-retry');assert.equal(f.seen.at(-1).applicationUpdates[0].messageId,replyId);assert.deepEqual(sync(f,id).pendingReplyIds,[]);
});
test('an existing native conversation receives only one visible-answer upgrade checkpoint',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id;const prior=await send(f,id,'before upgrade'),answer=prior.messages.find(m=>m.role==='assistant');
 f.service.persistence.mutate(id,'fixture.old_context_format',s=>{delete s.conversation.master.contextSync;});
 await send(f,id,'after upgrade');assert.equal(f.seen[1].applicationUpdates.length,1);assert.equal(f.seen[1].applicationUpdates[0].messageId,answer.id);assert.equal(f.seen[1].applicationUpdates[0].reason,'existing_session_checkpoint');
 await send(f,id,'next');assert.equal(f.seen[2].applicationUpdates,undefined);
});
test('on-demand conversation records omit internal fields, another conversation and queued future input',async t=>{
 const records=[],reads=[];const f=await conversationApp(t,{respond:async({value,invoke})=>{if(value.message.text==='other-private-secret')return 'ordinary';const r=await invoke('file.read',{path:'source/conversation.jsonl'});reads.push(r);if(r.state==='succeeded')records.push(r.resultSummary);const write=await invoke('file.write',{path:'source/conversation.jsonl',content:'overwrite'});assert.equal(write.state,'failed');return 'ordinary';}});
 const other=(await f.create()).conversation.id;await send(f,other,'other-private-secret');const id=(await f.create()).conversation.id;
 const entered=deferred(),release=deferred(),prepare=f.service.prepare.bind(f.service);let first=true;
 f.service.prepare=async item=>{if(item.conversationId===id&&first){first=false;entered.resolve();await release.promise;}return prepare(item);};
 await f.service.sendMessage(id,{clientId:'record-current-input',text:'current prompt'});await entered.promise;
 await f.service.sendMessage(id,{clientId:'record-future-input',text:'queued-future-secret'});release.resolve();await f.service.whenIdle(id);
 assert.ok(reads.every(r=>r.state==='succeeded'));assert.equal(records.length,2);
 const initial=JSON.stringify(records[0]);assert.ok(!initial.includes('other-private-secret'));assert.ok(!initial.includes('queued-future-secret'));assert.ok(!initial.includes('nativeSessionId'));assert.ok(!initial.includes('requestDigest'));
 assert.ok(JSON.stringify(records[1]).includes('current prompt'));assert.equal(f.service.snapshot(id).messages.filter(m=>m.role==='user').length,2);
});
test('ordinary chat does not materialize a full copy of the application transcript for every turn',async t=>{
 const exists=[];let f;f=await conversationApp(t,{respond:async({session})=>{const source=f.service.grants.get(session.scopeId).grant.readRoots.source;exists.push(await stat(join(source,'conversation.jsonl')).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}));return 'ordinary';}});
 const id=(await f.create()).conversation.id;await send(f,id,'first');await send(f,id,'second');assert.deepEqual(exists,[false,false]);
});
test('an unresolved tool receipt cannot acknowledge corrections before reconciliation and retry',async t=>{
 let call=0;const f=await conversationApp(t,{respond:async({invoke})=>{if(++call===1)return '已经暂停工作';try{await invoke('hive.progress',{},'progress-context-check');}catch{}return 'ordinary';}}),id=(await f.create()).conversation.id;
 await send(f,id,'first');const [replyId]=sync(f,id).pendingReplyIds;const db=f.repository.db;
 db.exec("CREATE TRIGGER fail_context_terminal BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'fixture lost terminal receipt'); END;");
 try{const result=await send(f,id,'check facts','context-unknown-retry');assert.equal(result.messages.find(m=>m.clientId==='context-unknown-retry').status,'unknown');assert.deepEqual(sync(f,id).pendingReplyIds,[replyId]);}finally{db.exec('DROP TRIGGER fail_context_terminal');}
 await f.service.reconcile(id);await send(f,id,'check facts','context-unknown-retry');assert.equal(f.seen.at(-1).applicationUpdates[0].messageId,replyId);assert.deepEqual(sync(f,id).pendingReplyIds,[]);
});
test('a truncated native answer synchronizes exactly the prefix that was displayed',async t=>{
 let call=0;const raw='v'.repeat(32000)+'Ω',f=await conversationApp(t,{respond:()=>++call===1?raw:'ordinary'}),id=(await f.create()).conversation.id;
 const result=await send(f,id,'long answer'),reply=result.messages.find(m=>m.role==='assistant');assert.equal(reply.text.length,32000);assert.deepEqual(sync(f,id).pendingReplyIds,[reply.id]);
 await send(f,id,'follow up');const update=f.seen.at(-1).applicationUpdates[0];assert.equal(update.messageId,reply.id);assert.equal(update.text,reply.text);assert.equal(update.text.includes('Ω'),false);
});
test('authorized paged history reads stay virtual and preserve UTF-8 boundaries',async t=>{
 const prompt='界'.repeat(15000),answer='文'.repeat(12000),pieces=[];let f,materialized;
 f=await conversationApp(t,{respond:async({value,invoke,session})=>{if(value.message.text===prompt)return answer;let offset=0;for(let n=0;n<4;n++){const r=await invoke('file.read',{path:'source/conversation.jsonl',offset,length:65536},'history-page-'+offset);assert.equal(r.state,'succeeded');pieces.push(r.resultSummary.content);offset=r.resultSummary.nextOffset;if(r.resultSummary.eof)break;}const source=f.service.grants.get(session.scopeId).grant.readRoots.source;materialized=await stat(join(source,'conversation.jsonl')).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});return 'ordinary';}});
 const id=(await f.create()).conversation.id;await send(f,id,prompt);await send(f,id,'read original record');const rows=pieces.join('').trim().split('\n').map(line=>JSON.parse(line));assert.equal(rows[1].text,prompt);assert.equal(rows[2].text,answer);assert.ok(pieces.length>1);assert.equal(materialized,false);
});

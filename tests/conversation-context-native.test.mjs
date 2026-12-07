import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdir,writeFile,readdir} from 'node:fs/promises';
import {conversationApp} from './helpers/conversation-app.mjs';
import {modelResponse} from './helpers/model-response.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {createApp} from '../server/main.mjs';
function latestInput(request){
 for(const user of request.messages.filter(m=>m.role==='user').toReversed()){
 const content=typeof user.content==='string'?[user.content]:(user.content||[]).filter(c=>c.type==='text').map(c=>c.text);
 for(const text of content){try{const input=JSON.parse(text);if(input.instructions&&input.message)return input;}catch{}}}
 throw Error('No application input JSON in latest native user message');
}
test('real native sessions keep history beyond twelve messages and restore pending display corrections', {timeout:120000},async t=>{
 const requests=[],server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);requests.push(request);modelResponse(res,request,requests.length===8?[{type:'tool_use',id:'read-visible-record',name:'mcp__hive__file_read',input:{path:'source/conversation.jsonl'}}]:[{type:'text',text:requests.length===7?'已经暂停工作':'native-fixed-response'}]);});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));});
 const capability=()=>({ready:true,model:'deepseek-v4-flash',profile:'sdk-minimal'}),adapterFactory=({toolHost,dataDir})=>createDeepSeekAdapter({dataRoot:join(dataDir,'conversations/sessions'),toolHost,config:{apiKey:'local-context-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',turnTimeoutMs:20000}});
 const f=await conversationApp(t,{config:{permissions:false},capability,adapterFactory}),id=(await f.create()).conversation.id,marker='native-context-'+crypto.randomUUID();
 for(let n=0;n<7;n++){await f.service.sendMessage(id,{clientId:'native-context-input-'+n,text:n===0?marker:'ordinary turn '+n});await f.service.whenIdle(id);assert.equal(f.service.snapshot(id).messages.find(m=>m.clientId==='native-context-input-'+n).status,'completed');}
 const before=f.service.persistence.load(id),ref=before.conversation.master.sessionRef,reply=before.messages.filter(m=>m.role==='assistant').at(-1);assert.deepEqual(before.conversation.master.contextSync.pendingReplyIds,[reply.id]);await f.app.close();
 const reopened=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{config:{permissions:false},capability,adapterFactory:context=>adapterFactory({...context,dataDir:f.dataDir})},coreOptions:{adapterFactory:()=>({async close(){}})}});
 try{
  await reopened.ready;const service=reopened.coordinator.conversations;
  await service.sendMessage(id,{clientId:'native-context-after-restart',text:'continue after restart'});await service.whenIdle(id);
  assert.equal(service.snapshot(id).messages.find(m=>m.clientId==='native-context-after-restart').status,'completed');assert.equal(service.persistence.load(id).conversation.master.sessionRef.nativeSessionId,ref.nativeSessionId);
  assert.equal(requests.length,9);assert.ok(requests.every(r=>!Object.hasOwn(latestInput(r),'history')));
  const last=latestInput(requests.at(-1));assert.equal(last.applicationUpdates.length,1);assert.equal(last.applicationUpdates[0].messageId,reply.id);assert.equal(last.applicationUpdates[0].text,reply.text);
  const state=service.persistence.load(id);assert.deepEqual(state.conversation.master.contextSync.pendingReplyIds,[]);assert.ok(JSON.stringify(requests[7].messages).includes(marker),'the SDK retains first-turn content before reading the application record');assert.ok(state.toolReceipts.some(r=>r.receipt.tool==='file.read'&&r.receipt.state==='succeeded'));
  assert.equal((await readdir(join(f.dataDir,'conversations/workspaces'),{recursive:true})).some(path=>path.endsWith('conversation.jsonl')),false);
  const report={passed:true,mode:'real installed SDK and runtime; local fixed response only; no real model',turns:8,modelRequests:requests.length,nativeSessionUnchanged:true,firstTurnRetainedPastTwelveMessages:true,restoredCorrectionConsumed:true,virtualRecordReadSucceeded:true,materializedHistoryCopies:0,replayedHistoryFields:requests.filter(r=>Object.hasOwn(latestInput(r),'history')).length};
  await mkdir('data/qa/conversation-context',{recursive:true});await writeFile('data/qa/conversation-context/native-report.json',JSON.stringify(report,null,2));
 }finally{await reopened.close();}
});

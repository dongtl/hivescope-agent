import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { mkdir,writeFile } from 'node:fs/promises';
import { conversationApp } from './helpers/conversation-app.mjs';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { modelResponse } from './helpers/model-response.mjs';
import { until } from './helpers/project-app.mjs';
import { createDeepSeekAdapter } from '../server/harness/deepseek.mjs';

function latestInput(request){
  for(const user of request.messages.filter(m=>m.role==='user').toReversed()){
    const values=typeof user.content==='string'?[user.content]:(user.content||[]).filter(c=>c.type==='text').map(c=>c.text);
    for(const text of values)try{const value=JSON.parse(text);if(value.instructions&&(value.message||value.task))return value;}catch{}
  }throw Error('No scoped application input in native request');
}

test('native main yields after one progress poll and the real coordinator summary reaches its originating chat',{timeout:120000},async t=>{
 const {root}=await toolWorkspace(t);let mainCalls=0;const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body),value=latestInput(request);let blocks;
  if(value.message){mainCalls++;const registered=request.messages.some(m=>m.role==='assistant'&&Array.isArray(m.content)&&m.content.some(c=>c.type==='tool_use'&&c.name.endsWith('hive_startDiscussion')));blocks=mainCalls>=7?[{type:'text',text:'Fixture stopped repeated progress polling.'}]:[{type:'tool_use',id:'polling-main-'+mainCalls,name:registered?'mcp__hive__hive_progress':'mcp__hive__hive_startDiscussion',input:registered?{}:{question:'Collect independent views and summarize.',participants:[{name:'Perspective A'},{name:'Perspective B'}],operationId:'polling-discussion-once'}}];
  }else blocks=[{type:'text',text:value.task.purpose==='discussion_summary'?'ACTUAL-COORDINATOR-SUMMARY':'An actual scoped perspective.'}];modelResponse(res,request,blocks);
 });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const config={apiKey:'local-native-yield-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',turnTimeoutMs:30000},f=await conversationApp(t,{config:{permissions:false},capability:()=>({ready:true,model:'deepseek-v4-flash',profile:'sdk-minimal'}),adapterFactory:({toolHost,dataDir})=>createDeepSeekAdapter({dataRoot:join(dataDir,'native-main'),toolHost,config}),coreOptions:{config:{permissions:false},adapterFactory:({toolHost})=>createDeepSeekAdapter({dataRoot:join(root,'native-yield-workers'),toolHost,config})}}),id=(await f.create()).conversation.id;
 await f.service.sendMessage(id,{clientId:'native-main-poll-yield',text:'Start a team discussion and wait for the actual views.'});await f.service.whenIdle(id);assert.equal(f.service.snapshot(id).messages.find(m=>m.clientId==='native-main-poll-yield').status,'completed');assert.ok(mainCalls<=3,'main must release the model slot rather than poll: '+mainCalls);
 await until(()=>f.service.snapshot(id).messages.find(m=>m.discussionSummary&&m.text==='ACTUAL-COORDINATOR-SUMMARY'),'coordinator summary in main chat',90000);assert.equal(f.service.snapshot(id).messages.filter(m=>m.discussionSummary).length,1);
});
test('installed Harness calls the new discussion tool and runs only read-only participant profiles',{timeout:120000},async t=>{
  const {root}=await toolWorkspace(t),requests=[],fixtureErrors=[];
  const server=http.createServer(async(req,res)=>{
    try{
      let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body),value=latestInput(request);requests.push({request,value});
      const hasResult=request.messages.some(m=>m.role==='user'&&Array.isArray(m.content)&&m.content.some(c=>c.type==='tool_result'));
      const blocks=value.message&&!hasResult?[{type:'tool_use',id:'native-start-discussion',name:'mcp__hive__hive_startDiscussion',input:{question:'Review the native discussion workflow.',participants:[{name:'Native analysis',role:'Analyze the workflow'},{name:'Native review',role:'Independently review risks'}],operationId:'native-discussion-once'}}]:[{type:'text',text:value.task?.purpose==='discussion_summary'?'Native synthesis of the recorded participant replies.':value.task?'Native readonly participant response.':'The discussion has been registered.'}];
      modelResponse(res,request,blocks);
    }catch(error){fixtureErrors.push(error.message);res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'Controlled fixture request failed'}));}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const config={apiKey:'local-native-project-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',turnTimeoutMs:30000},capability=()=>({ready:true,model:'deepseek-v4-flash',profile:'sdk-minimal'});
  const f=await conversationApp(t,{config:{permissions:false},capability,adapterFactory:({toolHost,dataDir})=>createDeepSeekAdapter({dataRoot:join(dataDir,'native-main'),toolHost,config}),coreOptions:{config:{permissions:false},adapterFactory:({toolHost})=>createDeepSeekAdapter({dataRoot:join(root,'native-workers'),toolHost,config})}});
  try{
    const conversationId=(await f.create()).conversation.id;
    await f.service.sendMessage(conversationId,{clientId:'native-project-discussion',text:'Ask two perspectives to discuss the workflow, without changing files.'});await f.service.whenIdle(conversationId);
    const message=f.service.snapshot(conversationId).messages.find(m=>m.clientId==='native-project-discussion');assert.equal(message.status,'completed',JSON.stringify({error:message.error,fixtureErrors}));
    const id=f.service.snapshot(conversationId).conversation.executionIds[0];assert.ok(id);
    const snapshot=await until(()=>{const s=f.runtime.read(id);return s.execution.status==='completed'&&s;},'native participant responses and summary',90000);
    assert.equal(snapshot.tasks.filter(t=>t.purpose==='discussion'&&t.status==='done').length,2);assert.equal(snapshot.candidates.length,0);assert.equal(snapshot.artifacts.length,0);
    assert.ok(requests.some(({request,value})=>value.message&&request.tools.some(tool=>tool.name==='mcp__hive__hive_startDiscussion')));
    for(const {request,value}of requests.filter(r=>r.value.task?.purpose==='discussion')){
      const names=request.tools.filter(tool=>tool.name.startsWith('mcp__hive__')).map(tool=>tool.name);
      assert.ok(names.includes('mcp__hive__file_read'));assert.ok(!names.includes('mcp__hive__file_write'));assert.ok(!names.includes('mcp__hive__terminal_run'));assert.ok(!names.includes('mcp__hive__hive_submitCandidate'));
      assert.equal(value.context.execution.mode,'discussion');
    }
    assert.deepEqual(fixtureErrors,[]);assert.equal(f.app.coordinator.gates.processes.counts().active,0);
    await mkdir('data/qa/project-workspace',{recursive:true});await writeFile('data/qa/project-workspace/native-discussion-report.json',JSON.stringify({passed:true,mode:'real installed SDK/runtime; local controlled provider; no real model API',modelRequests:requests.length,participantReplies:2,summary:true,writableMcpToolsAdvertised:false,candidates:0,artifacts:0},null,2));
  }finally{await f.app.close();}
});

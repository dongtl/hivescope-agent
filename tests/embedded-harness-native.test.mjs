import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {createEmbeddedHive} from '../examples/embedded-core.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {modelResponse} from './helpers/model-response.mjs';

test('official_embedded_sdk_keeps_native_tools_scoped_receipts_and_verified_delivery_without_web',{timeout:90000},async t=>{
 await mkdir('data/qa/embedded-native',{recursive:true});const dataDir=await mkdtemp('data/qa/embedded-native/case-');let hive,models,requests=0,profile,toolNames=[],providerError;const server=http.createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const value=JSON.parse(raw);requests++;toolNames=[...new Set([...toolNames,...(value.tools||[]).map(t=>t.name)])];assert.equal(models.counts().active,1,'Only the request proxy owns the single model slot');
  const blocks=requests===1?[{type:'tool_use',id:'embedded-write',name:'write',input:{file_path:'candidate/result.txt',content:'verified embedded result'}}]:requests===2?[{type:'tool_use',id:'embedded-submit',name:'mcp__hive__hive_submitCandidate',input:{paths:['result.txt'],operationId:'embedded-native-publish'}}]:[{type:'text',text:'Submitted through the verified publication tool'}];modelResponse(res,value,blocks);
 }catch(error){providerError=error;res.writeHead(500);res.end('{}');}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{try{await hive?.close();}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dataDir,{recursive:true,force:true,maxRetries:8,retryDelay:100});}});
 hive=await createEmbeddedHive({dataDir,modelSlots:1,config:{apiKey:'local-fixed-provider',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture-official'},capability:()=>({ready:true,profile:'sdk',sdkVersion:'0.2.2rc2',runtimeVersion:'0.2.2rc2'}),definitions:[{id:'embedded-check',version:'1',supports:()=>true,verify:async({readFile})=>({passed:(await readFile('result.txt')).toString()==='verified embedded result'})}],adapterFactory:({config,permissionHost,modelHost,toolHost,profile:actual})=>{profile=actual;return createDeepSeekAdapter({dataRoot:join(dataDir,'core/sessions'),config,permissionHost,modelHost,toolHost});}});
 models={counts:()=>hive.runtime.executor.observations().models};
 const cid=(await hive.command('conversation.create',{title:'Official embedded parity'})).result.conversationId,eid=(await hive.command('execution.start',{conversationId:cid,goal:'Deliver result.txt through the independent checker',inputs:[],acceptance:{verifierId:'embedded-check'}})).result.executionId;
 const until=Date.now()+60000;while(Date.now()<until){const s=hive.runtime.read(eid);if(!hive.runtime.executor.active.size&&['completed','needs_attention'].includes(s.execution.status))break;await sleep(20);}
 if(providerError)throw providerError;const s=hive.runtime.read(eid);assert.equal(s.execution.status,'completed',JSON.stringify(s.tasks.map(t=>({status:t.status,reason:t.reason}))));assert.equal(s.tasks[0].outputVerified,true);assert.equal(s.agents[0].sessionRef.profile,'sdk');assert.equal(profile,'sdk');for(const tool of ['write','edit','pwsh','subagent','subagent_fork','web_search','web_fetch','mcp__hive__hive_submitCandidate'])assert.ok(toolNames.includes(tool),tool);assert.ok(s.toolReceipts.some(r=>r.native&&r.tool==='write'&&r.state==='succeeded'));assert.ok(s.tasks[0].nativePermissionEvents.some(e=>e.verified));assert.equal(models.counts().active,0);assert.equal(requests,3);
});

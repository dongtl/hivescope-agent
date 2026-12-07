import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join,resolve} from 'node:path';
import {mkdir,mkdtemp,rm,readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {createEmbeddedHive} from '../examples/embedded-core.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {modelResponse} from './helpers/model-response.mjs';
const patch=(...lines)=>['*** Begin Patch',...lines,'*** End Patch'].join('\n');
test('official_patch_schema_executes_a_scoped_worker_patch_and_preserves_immutable_source',{timeout:90000},async t=>{
 await mkdir('data/qa/embedded-patch',{recursive:true});const dataDir=resolve(await mkdtemp('data/qa/embedded-patch/case-'));let hive,requests=0,schema,sourcePath,providerError;
 const server=http.createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;const value=JSON.parse(raw);requests++;schema||=value.tools?.find(t=>t.name==='apply_patch')?.input_schema;
  if(!schema){modelResponse(res,value,[{type:'text',text:'Official apply_patch was not advertised'}]);return;}
  sourcePath||=join(dataDir,'core/workspaces',hive.runtime.read(executionId).tasks[0].attemptId,'source/index.json');
  const blocks=requests===1?[{type:'tool_use',id:'native-patch-add',name:'apply_patch',input:{input:patch('*** Add File: candidate/result.txt','+verified native patch')}}]:requests===2?[{type:'tool_use',id:'native-patch-source',name:'apply_patch',input:{input:patch('*** Update File: '+sourcePath,'@@','-[]','+["corrupt"]')}}]:requests===3?[{type:'tool_use',id:'native-patch-publish',name:'mcp__hive__hive_submitCandidate',input:{paths:['result.txt'],operationId:'publish-native-patch'}}]:[{type:'text',text:'Verified patch delivered; immutable source remained intact'}];modelResponse(res,value,blocks);
 }catch(error){providerError=error;res.writeHead(500);res.end('{}');}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{try{await hive?.close();}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dataDir,{recursive:true,force:true,maxRetries:8,retryDelay:100});}});
 hive=await createEmbeddedHive({dataDir,modelSlots:1,config:{apiKey:'fixed-native-patch-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'},capability:()=>({ready:true,profile:'sdk',sdkVersion:'0.2.2rc2',runtimeVersion:'0.2.2rc2'}),definitions:[{id:'patch-check',version:'1',supports:()=>true,verify:async({readFile})=>({passed:(await readFile('result.txt')).toString()==='verified native patch\n'})}],adapterFactory:({config,toolHost,permissionHost,modelHost})=>createDeepSeekAdapter({dataRoot:join(dataDir,'core/sessions'),config,toolHost,permissionHost,modelHost})});
 const cid=(await hive.command('conversation.create',{title:'Native patch fixture'})).result.conversationId,executionId=(await hive.command('execution.start',{conversationId:cid,goal:'Patch and independently verify result.txt',inputs:[],acceptance:{verifierId:'patch-check'}})).result.executionId;
 const end=Date.now()+60000;while(Date.now()<end){const s=hive.runtime.read(executionId);if(!hive.runtime.executor.active.size&&['completed','needs_attention'].includes(s.execution.status))break;await sleep(20);}
 if(providerError)throw providerError;assert.equal(schema?.properties?.input?.type,'string','Actual official tool schema must advertise the input field');const s=hive.runtime.read(executionId);assert.equal(s.execution.status,'completed',JSON.stringify(s.tasks.map(t=>({status:t.status,reason:t.reason}))));assert.equal(await readFile(sourcePath,'utf8'),'[]');assert.equal(s.toolReceipts.filter(r=>r.native&&r.tool==='apply_patch'&&r.state==='succeeded').length,1);assert.equal(s.tasks[0].outputVerified,true);assert.equal(requests,4);
});

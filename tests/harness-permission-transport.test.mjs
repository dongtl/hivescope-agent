import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createMcpHost} from '../server/harness/mcp.mjs';
import {createToolHost} from '../server/tools/host.mjs';
import {apply} from '../server/harness/native-policy.mjs';
import {toolWorkspace} from './helpers/tool-workspace.mjs';

test('raw_MCP_token_cannot_bypass_the_bound_native_execution_permit',async t=>{
 const {grant}=await toolWorkspace(t);grant.toolIds=['file.write'];
 const host=createToolHost({scopeRepository:new Map([['scope-1',grant]]),receipts:new Map(),commands:{}});
 let current={requestId:'input-one'};
 const server=await createMcpHost({toolHost:host,session:{activationId:'activation-1',scopeId:'scope-1'},getRequest:()=>current,nativePolicy:async call=>{assert.equal(call.requestId,'input-one');}});
 try {
  let id=0;const rpc=async(method,params,secret)=>{const response=await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+server.token,...(secret?{'X-Hive-Policy':secret}:{})},body:JSON.stringify({jsonrpc:'2.0',id:++id,method,params})});return response.json();};
  const args={path:'candidate/permitted.txt',content:'once',operationId:'bound-write'};
  assert.ok((await rpc('tools/call',{name:'file_write',arguments:args})).error);
  assert.ok((await rpc('hive/native-policy',{op:'start',name:'mcp__hive__file_write',callId:'native-call',args})).error);
  await assert.rejects(readFile(join(grant.writeRoot,'permitted.txt')),{code:'ENOENT'});
  assert.equal((await rpc('hive/native-policy',{op:'start',name:'mcp__hive__file_write',callId:'native-call',args},server.policyToken)).result.accepted,true);
  assert.ok((await rpc('tools/call',{name:'file_write',arguments:{...args,content:'tampered'}})).error);
  assert.equal((await rpc('tools/call',{name:'file_write',arguments:args})).result.isError,false);
  assert.equal(await readFile(join(grant.writeRoot,'permitted.txt'),'utf8'),'once');
  assert.ok((await rpc('tools/call',{name:'file_write',arguments:args})).error);
  current={requestId:'input-two'};
  assert.ok((await rpc('tools/call',{name:'file_write',arguments:args})).error);
 }finally{await server.close();}
});

test('native_policy_plugin_rejects_external_credentials_and_redirectable_URL_forms_before_network_use',()=>{
 for(const url of ['https://example.com/mcp','http://localhost:1234/mcp','http://127.0.0.1:1234/other','http://secret@127.0.0.1:1234/mcp','http://127.0.0.1:1234/mcp?redirect=https://example.com'])assert.throws(()=>apply({}, {url}),/activation-owned loopback/);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {join,resolve} from 'node:path';
import {mkdir,symlink,unlink} from 'node:fs/promises';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {authorizeNativeScope} from '../server/permissions/native-scope.mjs';
for(const changed of [false,true])test('one_operation_approval_binds_the_original_native_cwd_'+changed,async t=>{
 const {root}=await toolWorkspace(t),before=join(root,'before'),after=changed?join(root,'after'):before;await mkdir(before);if(changed)await mkdir(after);let approvals=0;
 const adapter=createDeepSeekAdapter({dataRoot:join(root,'sessions'),config:{permissions:true,apiKey:'unused-local-wire-fixture'},toolHost:{describe:async()=>[],pending:()=>[]},permissionHost:{context:async()=>({preset:'workspace-write',revision:0,workingDirectory:before}),authorize:async()=>({kind:'ask'}),request:async()=>{approvals++;return {outcome:'allowed-once'};}}},{spawnProcess:(_file,_args,options)=>spawn(process.execPath,[resolve('tests/fixtures/cwd-approval-transport.mjs')],{...options,windowsHide:true})});
 try{const session=await adapter.openSession({agentId:'cwd-worker',activationId:'cwd-activation',scopeId:'cwd-scope'});let text;for await(const e of adapter.sendInput({session,requestId:'cwd-input',input:JSON.stringify({before,after})}))if(e.kind==='message.completed')text=e.data.text;const result=JSON.parse(text);assert.equal(approvals,1);assert.equal(result.started,!changed);if(changed)assert.equal(result.code,'APPROVAL_REQUIRED');}finally{await adapter.close();}
});

test('one_operation_approval_cannot_follow_a_replaced_link_to_a_different_physical_target',async t=>{
 const {root}=await toolWorkspace(t),cwd=join(root,'workspace'),a=join(root,'target-a'),b=join(root,'target-b');for(const path of [cwd,a,b])await mkdir(path);const link=join(cwd,'jump'),type=process.platform==='win32'?'junction':'dir';await symlink(a,link,type);
 const scope={main:true,preset:'workspace-write',workingDirectory:cwd,readRoots:[root],writeRoots:[],readOnlyRoots:[join(root,'source')]};let approvals=0;
 const adapter=createDeepSeekAdapter({dataRoot:join(root,'sessions'),config:{permissions:true,apiKey:'unused-local-wire-fixture'},toolHost:{describe:async()=>[],pending:()=>[]},permissionHost:{context:async()=>({preset:'workspace-write',revision:0,workingDirectory:cwd}),authorize:(_c,call)=>authorizeNativeScope(scope,call),request:async(_c,request)=>{assert.equal(request.cwd,cwd);approvals++;await unlink(link);await symlink(b,link,type);return {outcome:'allowed-once'};}}},{spawnProcess:(_file,_args,options)=>spawn(process.execPath,[resolve('tests/fixtures/cwd-approval-transport.mjs')],{...options,windowsHide:true})});
 try{const session=await adapter.openSession({agentId:'link-worker',activationId:'link-activation',scopeId:'link-scope'});let text;for await(const e of adapter.sendInput({session,requestId:'link-input',input:JSON.stringify({before:cwd,after:cwd,path:'jump/result.txt'})}))if(e.kind==='message.completed')text=e.data.text;const result=JSON.parse(text);assert.equal(approvals,1);assert.equal(result.started,false);assert.equal(result.code,'APPROVAL_REQUIRED');}finally{await adapter.close();}
});

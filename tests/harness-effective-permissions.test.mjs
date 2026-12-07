import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {conversationApp} from './helpers/conversation-app.mjs';

const catalog={options:['read-only','workspace-write','danger-full-access'].map(value=>({value,name:value}))};
async function fixture(t){
 const f=await conversationApp(t,{capability:()=>({ready:true,model:'fixture',profile:'sdk'}),adapterFactory:({toolHost,permissionHost})=>({
  supportsApprovals:true,async openSession(ref){return {...ref,nativeSessionId:'fixture-'+ref.activationId,profile:'sdk'};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},
  async configurePermissions({session,preset}){return {preset,verified:true,profile:'sdk',catalog,nativeSessionId:session.nativeSessionId};},
  async *sendInput({session,requestId,input,signal}){
   const value=JSON.parse(input);let result;
   if(value.message.text==='command')result=await toolHost.invoke({...session,requestId,callId:'execute-'+requestId,tool:'terminal.run',args:{command:process.platform==='win32'?"Write-Output 'effective-authority-ok'":"printf 'effective-authority-ok'"},signal});
   else {const context=await permissionHost.context({...session,requestId});result=await permissionHost.authorize(context,{op:'check',sessionId:session.nativeSessionId,callId:'native-write',cwd:context.workingDirectory,name:'write',args:{file_path:'created.py',content:'print(1)'}});}
   yield {kind:'message.completed',data:{text:JSON.stringify(result)}};
  }
 })});
 const id=(await f.create()).conversation.id,root=join(f.dataDir,'project');await mkdir(root);await writeFile(join(root,'original.txt'),'original');
 const c=await f.service.local.connect(id,{clientId:'effective-connect',path:root,mode:'read',allowCommands:false});
 async function preset(value,clientId){return f.service.permissions.change(id,{clientId,expectedRevision:f.service.permissions.state(id).revision,preset:value});}
 return {...f,id,root,c,preset};
}

test('verified_full_access_executes_commands_on_an_existing_connection_without_enabling_original_writeback',async t=>{
 const f=await fixture(t);await f.preset('danger-full-access','grant-full-access');
 await f.service.sendMessage(f.id,{clientId:'run-effective-command',text:'command'});await f.service.whenIdle(f.id);
 const response=f.service.snapshot(f.id).messages.find(m=>m.role==='assistant');assert.ok(response);
 const receipt=JSON.parse(response.text);assert.equal(receipt.state,'succeeded','A verified Full access choice must admit the connected project command');assert.match(receipt.resultSummary.stdout,/effective-authority-ok/);
 assert.equal(f.service.local.get(f.id,f.c.id).mode,'read','Full access never auto-applies changes to the original');assert.equal(await readFile(join(f.root,'original.txt'),'utf8'),'original');
});

test('native_file_edits_in_the_private_project_copy_do_not_require_original_writeback_permission',async t=>{
 const f=await fixture(t);await f.preset('danger-full-access','grant-private-copy');
 await f.service.sendMessage(f.id,{clientId:'native-private-copy',text:'native-write'});await f.service.whenIdle(f.id);
 assert.equal(JSON.parse(f.service.snapshot(f.id).messages.find(m=>m.role==='assistant').text).kind,'allow','Native and MCP tools must agree that the independent working copy is editable');
});

test('downgrade_and_disconnect_remove_effective_full_access_command_authority_without_changing_stored_grants',async t=>{
 const f=await fixture(t);await f.preset('danger-full-access','effective-upgrade');assert.equal(f.service.local.commandPermission(f.id,f.c.id).allowCommands,true);
 await f.preset('workspace-write','effective-downgrade');assert.throws(()=>f.service.local.commandPermission(f.id,f.c.id),{code:'TERMINAL_NOT_AUTHORIZED'});
 await f.preset('danger-full-access','effective-reupgrade');await f.service.local.revoke(f.id,{clientId:'effective-disconnect',connectionId:f.c.id});assert.throws(()=>f.service.local.commandPermission(f.id,f.c.id),{code:'LOCAL_CONNECTION_REVOKED'});
 const stored=f.service.persistence.load(f.id).connections.find(c=>c.id===f.c.id);assert.equal(stored.allowCommands,false);assert.equal(stored.mode,'read');
});

test('unconfirmed_full_access_does_not_create_a_command_grant',async t=>{
 const f=await fixture(t);f.service.persistence.mutate(f.id,'fixture.unconfirmed',s=>{s.conversation.permissions={preset:'danger-full-access',revision:1,state:'blocked',applied:null};});
 assert.throws(()=>f.service.local.commandPermission(f.id,f.c.id),{code:'TERMINAL_NOT_AUTHORIZED'});
});


test('full_access_requires_a_receipt_for_the_same_preset_and_permission_revision',async t=>{
 const f=await fixture(t);for(const applied of [{verified:true,preset:'read-only',revision:1},{verified:true,preset:'danger-full-access',revision:0}]){f.service.persistence.mutate(f.id,'fixture.mismatched_receipt',s=>{s.conversation.permissions={preset:'danger-full-access',revision:1,state:'ready',applied};});assert.throws(()=>f.service.local.commandPermission(f.id,f.c.id),{code:'TERMINAL_NOT_AUTHORIZED'});}
});

test('a_conversation_full_access_override_is_not_a_transferable_project_command_grant',async t=>{
 const f=await fixture(t);await f.preset('danger-full-access','nontransferable-full');const projects=f.app.coordinator.projects;
 assert.throws(()=>projects.connections.share('project_personal',{clientId:'share-derived-commands',conversationId:f.id,connectionId:f.c.id,allowCommands:true}),{code:'SCOPE_DENIED'});
});

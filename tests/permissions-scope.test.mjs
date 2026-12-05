import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
const scopeModule=await import('../server/permissions/native-scope.mjs').catch(()=>null);
async function fixture(t){
 const {root,grant}=await toolWorkspace(t),workspace=join(root,'workspace');await mkdir(workspace);
 return {root,grant,workspace,scope:{main:false,readOnly:false,preset:'workspace-write',toolIds:['file.read','file.write','terminal.run'],workingDirectory:workspace,readRoots:[join(root,'source'),join(root,'candidate'),workspace],writeRoots:[join(root,'candidate'),workspace],readOnlyRoots:[join(root,'source')],allowCommands:true}};
}
const check=async(scope,call)=>{assert.ok(scopeModule?.authorizeNativeScope,'Apply application scopes through the official native tool hooks');return scopeModule.authorizeNativeScope(scope,{op:'check',callId:'scope-check',cwd:scope.workingDirectory,...call});};

test('native_worker_files_keep_candidate_material_and_cross_team_boundaries',async t=>{
 const f=await fixture(t);
 assert.equal((await check(f.scope,{name:'write',args:{file_path:join(f.root,'candidate','new.txt'),content:'ok'}})).kind,'allow');
 assert.equal((await check(f.scope,{name:'read',args:{file_path:join(f.root,'outside','private.txt')}})).kind,'deny');
 assert.equal((await check(f.scope,{name:'write',args:{file_path:join(f.root,'source','input.txt'),content:'overwrite'}})).kind,'deny');
 assert.equal((await check({...f.scope,readOnly:true,preset:'danger-full-access'},{name:'write',args:{file_path:'result.txt',content:'no'}})).kind,'deny');
 assert.equal((await check({...f.scope,readOnly:true},{name:'pwsh',args:{command:'Write-Output ok'}})).kind,'deny');
});

test('native_commands_and_connected_read_only_copies_require_the_actual_connection_authority',async t=>{
 const f=await fixture(t);
 assert.equal((await check({...f.scope,allowCommands:false},{name:'pwsh',args:{command:'Write-Output ok'}})).kind,'deny');
 assert.equal((await check({...f.scope,writeRoots:[join(f.root,'candidate')],readOnlyRoots:[join(f.root,'source'),f.workspace]},{name:'edit',args:{file_path:'project.txt',old_string:'x',new_string:'y'}})).kind,'deny');
 assert.equal((await check({...f.scope,toolIds:['file.read']},{name:'write',args:{file_path:'project.txt',content:'no'}})).kind,'deny');
});

test('junctions_do_not_turn_a_native_candidate_path_into_another_team_file',async t=>{
 const f=await fixture(t);await symlink(join(f.root,'outside'),join(f.root,'candidate','jump'),process.platform==='win32'?'junction':'dir');
 assert.equal((await check(f.scope,{name:'write',args:{file_path:join(f.root,'candidate','jump','new.txt'),content:'no'}})).kind,'deny');
});

test('main_assistant_wider_file_access_uses_one_operation_approval_and_explicit_full_access',async t=>{
 const f=await fixture(t),scope={...f.scope,main:true};
 assert.equal((await check(scope,{name:'read',args:{file_path:join(f.root,'outside','private.txt')}})).kind,'ask');
 assert.equal((await check({...scope,preset:'danger-full-access'},{name:'read',args:{file_path:join(f.root,'outside','private.txt')}})).kind,'allow');
 assert.equal((await check(f.scope,{name:'plugin_manager',args:{action:'install'}})).kind,'deny');
});

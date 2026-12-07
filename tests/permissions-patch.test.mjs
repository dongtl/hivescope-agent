import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {authorizeNativeScope} from '../server/permissions/native-scope.mjs';
const patch=(...lines)=>['*** Begin Patch',...lines,'*** End Patch'].join('\n');
async function fixture(t){const {root}=await toolWorkspace(t),workspace=join(root,'workspace');await mkdir(workspace);const scope={main:false,readOnly:false,preset:'workspace-write',toolIds:['file.read','file.write'],workingDirectory:workspace,readRoots:[root],writeRoots:[workspace,join(root,'candidate')],readOnlyRoots:[join(root,'source')]};return {root,workspace,scope,check:input=>authorizeNativeScope(scope,{name:'apply_patch',args:{input},cwd:workspace})};}
test('worker_native_patch_supports_add_update_delete_and_move_in_its_writable_roots',async t=>{
 const f=await fixture(t);for(const input of [patch('*** Add File: nested/new.txt','+new'),patch('*** Update File: old.txt','@@','-old','+new'),patch('*** Delete File: old.txt'),patch('*** Update File: old.txt','*** Move to: nested/new.txt','@@','-old','+new')])assert.equal((await f.check(input)).kind,'allow');
});
for(const kind of ['add','update','delete','move-from','move-to'])test('full_main_patch_cannot_modify_immutable_sources_'+kind,async t=>{
 const f=await fixture(t),source=join(f.root,'source','input.txt');await writeFile(source,'original');f.scope.main=true;f.scope.preset='danger-full-access';
 const operations={add:['*** Add File: '+source,'+overwrite'],update:['*** Update File: '+source,'@@','-original','+changed'],delete:['*** Delete File: '+source],'move-from':['*** Update File: '+source,'*** Move to: moved.txt','@@','-original','+changed'],'move-to':['*** Update File: old.txt','*** Move to: '+source,'@@','-original','+changed']};assert.equal((await f.check(patch(...operations[kind]))).kind,'deny');
});
test('all_patch_targets_must_pass_before_worker_authorization',async t=>{
 const f=await fixture(t);assert.equal((await f.check(patch('*** Add File: safe.txt','+safe','*** Add File: ../outside/private.txt','+outside'))).kind,'deny');await symlink(join(f.root,'outside'),join(f.workspace,'jump'),process.platform==='win32'?'junction':'dir');assert.equal((await f.check(patch('*** Add File: jump/escape.txt','+escape'))).kind,'deny');await writeFile(join(f.workspace,'blocker'),'file');assert.equal((await f.check(patch('*** Add File: blocker/child.txt','+invalid'))).kind,'deny');
});
test('main_patch_outside_roots_uses_approval_and_full_access_for_ordinary_targets',async t=>{
 const f=await fixture(t);f.scope.main=true;const input=patch('*** Add File: ../outside/new.txt','+outside');assert.equal((await f.check(input)).kind,'ask');f.scope.preset='danger-full-access';assert.equal((await f.check(input)).kind,'allow');
});
test('readonly_and_missing_write_grants_cannot_gain_patch_authority',async t=>{
 const f=await fixture(t);f.scope.main=true;f.scope.readOnly=true;f.scope.preset='danger-full-access';assert.equal((await f.check(patch('*** Add File: new.txt','+new'))).kind,'deny');f.scope.main=false;f.scope.readOnly=false;f.scope.toolIds=['file.read'];assert.equal((await f.check(patch('*** Add File: new.txt','+new'))).kind,'deny');
});
test('malformed_patch_and_unverified_argument_aliases_fail_closed',async t=>{
 const f=await fixture(t);f.scope.main=true;f.scope.preset='danger-full-access';for(const input of ['not a patch',patch('*** Update File: old.txt','@@'),patch('*** Add File: new.txt','not plus-prefixed'),'*** Begin Patch\n*** End Patch\ntrailing'])assert.equal((await f.check(input)).kind,'deny');assert.equal((await authorizeNativeScope(f.scope,{name:'apply_patch',args:{patch:patch('*** Add File: new.txt','+new')},cwd:f.workspace})).kind,'deny');
});
test('header_like_added_content_does_not_create_a_false_extra_target',async t=>{
 const f=await fixture(t);assert.equal((await f.check(patch('*** Add File: note.txt','+*** Delete File: ../outside/private.txt','+literal content'))).kind,'allow');
});

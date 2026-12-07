import {structuralApp as setup} from './helpers/structural-app.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile,unlink,rmdir,readdir,lstat,symlink,rename,chmod} from 'node:fs/promises';
import {join,sep} from 'node:path';
import {conversationApp} from './helpers/conversation-app.mjs';
import {copyExclusive} from '../server/local/copy.mjs';
for(const kind of ['file','directory'])test('structural_writeback_'+kind+'_conversion_and_new_client_id_replay',async t=>{
 const f=await setup(t,kind),result=await f.apply('structural-first');assert.equal(result.status,'applied');assert.equal(await readFile(join(f.root,'untouched.txt'),'utf8'),'unrelated');
 if(kind==='file')assert.equal(await readFile(join(f.root,'entry','child.txt'),'utf8'),'new-child');else assert.equal(await readFile(join(f.root,'entry'),'utf8'),'new-file');
 const names=await readdir(f.root),again=await f.apply('structural-second');assert.equal(again.status,'applied');assert.deepEqual(await readdir(f.root),names,'A second client must not back up or reinstall the same final structure');
});
for(const kind of ['file','directory'])test('structural_writeback_rolls_back_'+kind+'_conversion_after_install_failure',async t=>{
 const f=await setup(t,kind);let failed=false;f.service.local.applier.copy=async(source,target,options)=>{if(!failed&&target===(kind==='file'?join(f.root,'entry','child.txt'):join(f.root,'entry'))){failed=true;throw Object.assign(Error('injected structural install failure'),{code:'STRUCTURAL_INSTALL_FAILED'});}return copyExclusive(source,target,options);};
 await assert.rejects(f.apply('structural-failure'),{code:'STRUCTURAL_INSTALL_FAILED'});assert.equal(failed,true);
 if(kind==='file')assert.equal(await readFile(join(f.root,'entry'),'utf8'),'original-file');else{assert.equal(await readFile(join(f.root,'entry','a.txt'),'utf8'),'original-a');assert.equal(await readFile(join(f.root,'entry','nested','b.txt'),'utf8'),'original-b');assert.equal((await lstat(join(f.root,'entry','empty'))).isDirectory(),true);for(const [path,mode] of Object.entries(f.originalModes))assert.equal((await lstat(join(f.root,path))).mode&0o777,mode,'Restored directory access mode: '+path);}
 assert.equal(await readFile(join(f.root,'untouched.txt'),'utf8'),'unrelated');
});
for(const name of ['extra.txt','.env'])test('directory_conversion_preserves_unselected_or_excluded_original_'+name,async t=>{
 const f=await setup(t,'directory');await writeFile(join(f.root,'entry',name),'external-inert-data');await assert.rejects(f.apply('structural-protected'),e=>['LOCAL_WRITE_CONFLICT','LOCAL_LINK_CHANGED'].includes(e.code));
 assert.equal(await readFile(join(f.root,'entry',name),'utf8'),'external-inert-data');assert.equal(await readFile(join(f.root,'entry','a.txt'),'utf8'),'original-a');
});
test('directory_conversion_never_follows_a_substituted_directory_link',async t=>{
 const f=await setup(t,'directory'),outside=join(f.dataDir,'outside-structural');await mkdir(outside);await writeFile(join(outside,'sentinel.txt'),'keep');await symlink(outside,join(f.root,'entry','foreign'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(f.apply('structural-link'),e=>['LOCAL_WRITE_CONFLICT','LOCAL_LINK_CHANGED'].includes(e.code));assert.equal(await readFile(join(outside,'sentinel.txt'),'utf8'),'keep');assert.equal(await readFile(join(f.root,'entry','a.txt'),'utf8'),'original-a');
});

for(const shape of ['empty','effective-present','effective-missing'])test('directory_conversion_discovers_'+shape+'_original_shape',async t=>{
 const f=await conversationApp(t),conversationId=(await f.create()).conversation.id,root=join(f.dataDir,'derived-original');await mkdir(root);await writeFile(join(root,'base.txt'),'base');if(shape==='empty')await mkdir(join(root,'d'));
 const c=await f.service.local.connect(conversationId,{clientId:'derived-connect',path:root,mode:'write'}),original=await f.service.local.manifest(c.manifestRef),old=await f.service.local.blobs.put('upstream'),next=await f.service.local.blobs.put('final-file');
 if(shape==='effective-present'){await mkdir(join(root,'d'));await writeFile(join(root,'d','a.txt'),'upstream');}
 const effective=shape==='empty'?original:{...original,files:[...original.files,{path:'d/a.txt',digest:old.digest,size:old.size}],inheritedChanges:[]};
 const changes=[{path:'d',action:'add',baseDigest:null,digest:next.digest,size:next.size},...(shape==='empty'?[]:[{path:'d/a.txt',action:'delete',baseDigest:old.digest,digest:null,size:0}])];
 const result=await f.service.local.applyChanges({conversationId,connectionId:c.id,ref:c.manifestRef,effectiveBaseline:effective,changes,clientId:'derived-apply'});assert.equal(result.status,'applied');assert.equal(await readFile(join(root,'d'),'utf8'),'final-file');
});
test('applied_structural_file_truncation_is_an_external_edit_and_survives_rollback',async t=>{
 const f=await setup(t,'file');await writeFile(join(f.w.root,'untouched.txt'),'replacement');const changes=await f.service.local.activations.changes(f.w);let injected=false;
 f.service.local.applier.copy=async(source,target,options)=>{if(!injected&&target===join(f.root,'untouched.txt')){injected=true;await writeFile(join(f.root,'entry','child.txt'),'new');throw Object.assign(Error('next operation failed'),{code:'NEXT_FAILED'});}return copyExclusive(source,target,options);};
 await assert.rejects(f.service.local.applyChanges({conversationId:f.conversationId,connectionId:f.connection.id,ref:f.ref,changes,clientId:'truncate-after-applied'}),{code:'LOCAL_APPLY_RECONCILE_REQUIRED'});assert.equal(await readFile(join(f.root,'entry','child.txt'),'utf8'),'new');
});
test('rollback_checks_parent_identity_before_moving_an_owned_file',async t=>{
 const f=await setup(t,'file');await writeFile(join(f.w.root,'untouched.txt'),'replacement');const changes=await f.service.local.activations.changes(f.w);let injected=false;
 f.service.local.applier.copy=async(source,target,options)=>{if(!injected&&target===join(f.root,'untouched.txt')){injected=true;const from=join(f.root,'entry'),to=join(f.root,'entry-owned');assert.ok(from.startsWith(f.root+sep)&&to.startsWith(f.root+sep));await rename(from,to);await mkdir(from);await rename(join(to,'child.txt'),join(from,'child.txt'));await writeFile(join(from,'external.txt'),'outside editor');throw Object.assign(Error('next operation failed'),{code:'NEXT_FAILED'});}return copyExclusive(source,target,options);};
 await assert.rejects(f.service.local.applyChanges({conversationId:f.conversationId,connectionId:f.connection.id,ref:f.ref,changes,clientId:'replaced-parent-rollback'}),{code:'LOCAL_APPLY_RECONCILE_REQUIRED'});assert.equal(await readFile(join(f.root,'entry','child.txt'),'utf8'),'new-child');assert.equal(await readFile(join(f.root,'entry','external.txt'),'utf8'),'outside editor');
});

test('structural_conversion_rejects_excluded_descendants_before_any_original_mutation',async t=>{
 const f=await setup(t,'file'),stored=await f.service.local.blobs.put('inert generated file'),changes=[f.changes.find(row=>row.path==='entry'),{path:'entry/node_modules/generated.txt',action:'add',baseDigest:null,digest:stored.digest,size:stored.size}];
 await assert.rejects(f.service.local.applyChanges({conversationId:f.conversationId,connectionId:f.connection.id,ref:f.ref,changes,clientId:'protected-structural-child'}),{code:'SCOPE_DENIED'});assert.equal(await readFile(join(f.root,'entry'),'utf8'),'original-file');assert.ok((await readdir(f.root)).every(name=>!name.startsWith('.hivescope-')),'Protected paths are rejected before backup or staging');
});
test('structural_final_proof_rejects_an_external_edit_after_last_install',async t=>{
 const f=await setup(t,'file'),record=f.service.local.applier.record.bind(f.service.local.applier);let changed=false;
 f.service.local.applier.record=async(file,journal)=>{await record(file,journal);if(!changed&&journal.schema===2&&journal.status==='applying'&&journal.ops.some(op=>op.kind==='install'&&op.phase==='applied')){changed=true;await writeFile(join(f.root,'entry','child.txt'),'external-final');}};
 await assert.rejects(f.apply('final-proof-edit'),{code:'LOCAL_APPLY_RECONCILE_REQUIRED'});assert.equal(await readFile(join(f.root,'entry','child.txt'),'utf8'),'external-final');
});
test('directory_restore_rechecks_its_created_parents_before_copying_more_files',async t=>{
 const f=await setup(t,'directory');let failed=false,replaced=false;
 f.service.local.applier.copy=async(source,target,options)=>{
  if(!failed&&!options.recovery&&target===join(f.root,'entry')){failed=true;throw Object.assign(Error('install fixture failure'),{code:'INSTALL_FAILED'});}
  const result=await copyExclusive(source,target,options);
  if(options.recovery&&!replaced&&target===join(f.root,'entry','a.txt')){replaced=true;const from=join(f.root,'entry','nested'),to=join(f.root,'entry','nested-owned');assert.ok(from.startsWith(f.root+sep)&&to.startsWith(f.root+sep));await rename(from,to);await mkdir(from);await writeFile(join(from,'external.txt'),'keep external parent');}
  return result;
 };
 await assert.rejects(f.apply('restore-parent-race'),{code:'LOCAL_APPLY_RECONCILE_REQUIRED'});assert.equal(replaced,true);await assert.rejects(readFile(join(f.root,'entry','nested','b.txt')),{code:'ENOENT'});assert.equal(await readFile(join(f.root,'entry','nested','external.txt'),'utf8'),'keep external parent');
});

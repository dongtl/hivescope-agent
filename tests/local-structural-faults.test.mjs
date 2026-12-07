import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile,open,lstat,mkdir,unlink,rmdir,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {structuralApp} from './helpers/structural-app.mjs';
import {copyExclusive} from '../server/local/copy.mjs';
async function original(f,kind){
 if(kind==='file')assert.equal(await readFile(join(f.root,'entry'),'utf8'),'original-file');
 else{assert.equal(await readFile(join(f.root,'entry','a.txt'),'utf8'),'original-a');assert.equal(await readFile(join(f.root,'entry','nested','b.txt'),'utf8'),'original-b');for(const [path,mode] of Object.entries(f.originalModes))assert.equal((await lstat(join(f.root,path))).mode&0o777,mode);}
 assert.equal(await readFile(join(f.root,'untouched.txt'),'utf8'),'unrelated');
}
for(const kind of ['file','directory']){
 test('structural_staging_disk_failure_keeps_original_'+kind,async t=>{
  const f=await structuralApp(t,kind),copy=f.service.local.blobs.copyToFile.bind(f.service.local.blobs);let hit=false;
  f.service.local.blobs.copyToFile=async(hash,path,options)=>{if(!hit&&path.endsWith('.new')){hit=true;await writeFile(path,'partial',{flag:'wx'});throw Object.assign(Error('stage disk full'),{code:'ENOSPC'});}return copy(hash,path,options);};
  await assert.rejects(f.apply('stage-disk-failure'),{code:'ENOSPC'});assert.equal(hit,true);await original(f,kind);
 });
 test('structural_partial_install_disk_failure_restores_'+kind,async t=>{
  const f=await structuralApp(t,kind);let hit=false;
  f.service.local.applier.copy=async(source,target,options)=>{if(!hit&&!options.recovery){hit=true;const handle=await open(target,'wx');try{await options.onCreate?.(await handle.stat());await handle.writeFile('new');}finally{await handle.close();}throw Object.assign(Error('install disk full'),{code:'ENOSPC'});}return copyExclusive(source,target,options);};
  await assert.rejects(f.apply('partial-disk-failure'),{code:'ENOSPC'});assert.equal(hit,true);await original(f,kind);
 });
 for(const action of ['abort','revoke'])test('structural_'+action+'_after_backup_restores_'+kind,async t=>{
  const f=await structuralApp(t,kind),controller=new AbortController(),record=f.service.local.applier.record.bind(f.service.local.applier);let hit=false,revoke;
  f.service.local.applier.record=async(file,journal)=>{await record(file,journal);if(!hit&&journal.schema===2&&journal.status==='applying'&&journal.ops.some(op=>op.kind==='backup'&&op.phase==='applied')){hit=true;if(action==='abort')controller.abort();else revoke=f.service.local.revoke(f.conversationId,{connectionId:f.connection.id,clientId:'revoke-writing'});}};
  await assert.rejects(f.service.local.applyChanges({conversationId:f.conversationId,connectionId:f.connection.id,ref:f.ref,changes:f.changes,clientId:'stopped-structural',signal:controller.signal}),e=>e.name==='AbortError'||e.code==='LOCAL_CONNECTION_REVOKED');await revoke;assert.equal(hit,true);await original(f,kind);
 });
 for(const boundary of kind==='file'?['backup','mkdir','install']:['backup','install'])test('structural_persistence_error_after_'+kind+'_'+boundary+'_rolls_back',async t=>{
  const f=await structuralApp(t,kind),record=f.service.local.applier.record.bind(f.service.local.applier);let hit=false;
  f.service.local.applier.record=async(file,journal)=>{await record(file,journal);if(!hit&&journal.schema===2&&journal.status==='applying'&&journal.ops.some(op=>op.kind===boundary&&op.phase==='applied')){hit=true;throw Object.assign(Error('journal boundary fixture'),{code:'JOURNAL_BOUNDARY_FAILED'});}};
  await assert.rejects(f.apply('journal-boundary-error'),{code:'JOURNAL_BOUNDARY_FAILED'});assert.equal(hit,true);await original(f,kind);
 });
}
test('unordered_mixed_structural_and_ordinary_changes_share_one_transaction',async t=>{
 const f=await structuralApp(t,'file');await mkdir(join(f.root,'second-dir'));await writeFile(join(f.root,'second-dir','inside.txt'),'second-original');const current=await f.service.local.refresh(f.conversationId,{connectionId:f.connection.id,clientId:'multi-refresh'}),ref=current.manifestRef,w=await f.service.local.activate({conversationId:f.conversationId,ref,activationId:'multiple-structures'});
 await unlink(join(w.root,'entry'));await mkdir(join(w.root,'entry'));await writeFile(join(w.root,'entry','child.txt'),'multi-child');await unlink(join(w.root,'second-dir','inside.txt'));await rmdir(join(w.root,'second-dir'));await writeFile(join(w.root,'second-dir'),'multi-file');await writeFile(join(w.root,'untouched.txt'),'ordinary-edit');const changes=(await f.service.local.activations.changes(w)).reverse();
 const apply=clientId=>f.service.local.applyChanges({conversationId:f.conversationId,connectionId:f.connection.id,ref,changes,clientId});assert.equal((await apply('multi-first')).status,'applied');assert.equal(await readFile(join(f.root,'entry','child.txt'),'utf8'),'multi-child');assert.equal(await readFile(join(f.root,'second-dir'),'utf8'),'multi-file');assert.equal(await readFile(join(f.root,'untouched.txt'),'utf8'),'ordinary-edit');const names=await readdir(f.root);assert.equal((await apply('multi-again')).status,'applied');assert.deepEqual(await readdir(f.root),names);
});

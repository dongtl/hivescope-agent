import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {join,resolve,dirname,sep} from 'node:path';
import {createApp} from '../server/main.mjs';
for(const [kind,boundary,variant] of [['file','backup'],['file','mkdir'],['file','install'],['directory','backup'],['directory','install'],['file','mkdir','lost-mkdir-identity'],['directory','backup','invalid-backup-path']])test('actual_structural_crash_'+kind+'_after_'+boundary+(variant?'_'+variant:''),async t=>{
 const child=fork(resolve('tests/fixtures/structural-crash.mjs'),[kind,boundary],{windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});let seed,stderr='',app;child.on('message',value=>seed=value);child.stderr.on('data',data=>{stderr+=data;});
 t.after(async()=>{await app?.close();if(seed){const expected=resolve('data/qa/conversation-tests');assert.equal(dirname(seed.dataDir),expected);assert.ok(seed.dataDir.startsWith(join(expected,'case-')));await rm(seed.dataDir,{recursive:true,force:true,maxRetries:8,retryDelay:100});}});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});assert.equal(code,86,stderr);assert.ok(seed);
 const before=JSON.parse(await readFile(seed.journal,'utf8'));assert.equal(before.schema,2);assert.equal(before.status,'applying');
 if(variant==='lost-mkdir-identity'){const made=before.ops.find(op=>op.kind==='mkdir');delete made.createdIdentity;made.phase='intent';await writeFile(seed.journal,JSON.stringify(before));}
 if(variant==='invalid-backup-path'){before.ops.find(op=>op.kind==='backup').backup=join(seed.dataDir,'outside-backup.txt');await writeFile(join(seed.dataDir,'outside-backup.txt'),'external sentinel');await writeFile(seed.journal,JSON.stringify(before));}
 const fake=()=>({async openSession(ref){throw Error('Recovery must not open a model session');},async close(){}});
 app=createApp({dataDir:seed.dataDir,harness:false,conversationOptions:{capability:()=>({ready:true,model:'fixture',profile:'fixture'}),adapterFactory:fake},coreOptions:{adapterFactory:fake}});await app.ready;
 const after=JSON.parse(await readFile(seed.journal,'utf8')),expected=variant?'needs_reconciliation':boundary==='install'?'applied':'rolled_back';assert.equal(after.status,expected);
 if(variant==='lost-mkdir-identity'){assert.equal((await lstat(join(seed.root,'entry'))).isDirectory(),true);assert.equal(await readFile(before.ops.find(op=>op.kind==='backup').backup,'utf8'),'original-file');return;}
 if(variant==='invalid-backup-path'){assert.equal(after.recoveryError,'LOCAL_RECOVERY_RECORD_INVALID');assert.equal(await readFile(join(seed.dataDir,'outside-backup.txt'),'utf8'),'external sentinel');return;}
 if(expected==='applied'){if(kind==='file')assert.equal(await readFile(join(seed.root,'entry','child.txt'),'utf8'),'new-child');else assert.equal(await readFile(join(seed.root,'entry'),'utf8'),'new-file');}
 else if(kind==='file')assert.equal(await readFile(join(seed.root,'entry'),'utf8'),'original-file');
 else{assert.equal(await readFile(join(seed.root,'entry','a.txt'),'utf8'),'original-a');assert.equal(await readFile(join(seed.root,'entry','nested','b.txt'),'utf8'),'original-b');}
});

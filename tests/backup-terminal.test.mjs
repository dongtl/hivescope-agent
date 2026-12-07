import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../server/store.mjs';
import {CoreStore} from '../server/core/repository.mjs';
import {ArtifactStore} from '../server/artifacts/store.mjs';
import {TerminalRunner} from '../server/tools/terminal.mjs';
import {harnessPython} from '../server/harness.mjs';
import {createBackup} from '../server/operations/backup.mjs';
test('readonly_terminal_inspection_and_backup_never_kill_an_active_owned_command',{timeout:30000},async()=>{
 await mkdir('data/qa/backup-terminal',{recursive:true});const root=resolve(await mkdtemp('data/qa/backup-terminal/case-')),dataDir=join(root,'source');await mkdir(dataDir);const store=new Store(join(dataDir,'hive.sqlite'));new CoreStore(store);store.close();const work=join(dataDir,'workspace');await mkdir(work);const blobs=new ArtifactStore(dataDir),runner=new TerminalRunner({dataDir,blobs});let run;
 try{const script='setTimeout(()=>console.log("continued-after-inspection"),2500)',command=process.platform==='win32'?`& '${process.execPath.replaceAll("'","''")}' -e '${script}'`:`'${process.execPath}' -e '${script}'`;run=runner.run({workspace:{root:work,connectionId:'test-connection',conversationId:'test-conversation',allowCommands:true,assertCurrent(){}},owner:'inspection-owner',operationId:'inspection-command',command,timeoutMs:15000});let meta;const end=Date.now()+8000;while(Date.now()<end){const names=await readdir(runner.logRoot('inspection-owner')).catch(()=>[]),name=names.find(n=>/^[a-f0-9]{64}\.json$/.test(n));if(name){meta=JSON.parse(await readFile(join(runner.logRoot('inspection-owner'),name),'utf8'));if(meta.pid)break;}await delay(20);}assert.ok(meta?.pid);await assert.rejects(createBackup({dataDir,destination:join(root,'active-backup')}),{code:'BACKUP_WRITER_UNCONFIRMED'});const proof=JSON.parse(execFileSync(harnessPython(),['-B',resolve('server/tools/terminal_worker.py')],{input:JSON.stringify({inspect:true,jobName:meta.jobName,pid:meta.pid,processStart:meta.processStart})+'\n',encoding:'utf8',windowsHide:true}));assert.equal(proof.stopConfirmed,false);assert.doesNotThrow(()=>process.kill(meta.pid,0));const result=await run;assert.equal(result.exitCode,0);assert.match(result.stdout,/continued-after-inspection/);await createBackup({dataDir,destination:join(root,'stopped-backup')});}
 finally{await runner.close();await run?.catch(()=>{});await blobs.documents.close();await blobs.transfers.close();await blobs.policy.close();await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});

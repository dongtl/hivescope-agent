import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createApp } from '../server/main.mjs';
import { runWorkbenchValidation } from '../tests/workbench-live.mjs';
const project=resolve(fileURLToPath(new URL('..',import.meta.url)));
export function summarizeValidation(value){return {...value,passed:['unit','build','ui','legacy','live'].every(key=>value[key]?.passed===true)&&value.live?.mode==='live'};}
async function command(args,path,env={}){const output=createWriteStream(path),started=Date.now();const proc=spawn(process.execPath,args,{cwd:project,env:{...process.env,...env},windowsHide:true,stdio:['ignore','pipe','pipe']});proc.stdout.pipe(output,{end:false});proc.stderr.pipe(output,{end:false});let error;proc.on('error',e=>{error=e;});const [code]=await once(proc,'close');await new Promise(r=>output.end(r));return {status:!error&&code===0?'passed':'failed',passed:!error&&code===0,exitCode:code,durationMs:Date.now()-started,logPath:path};}
async function legacyValidation(folder){let app;const dataDir=join(folder,'app'),options={dataDir,harness:false,pace:300,tickMs:20,recoverMs:75};const report={status:'running',passed:false,mode:'V1 local process fixture; no model'};try{
 app=createApp(options);await app.ready;const run=app.swarm.create({mode:'local',count:3,capacity:2});const deadline=Date.now()+20000;while(!run.tasks.some(t=>t.id==='contract'&&t.status==='running')){if(Date.now()>deadline)throw Error('Legacy start timeout');await sleep(20);}app.swarm.control(run,'hold','contract');const before=run.seq,id=run.id;await app.close();app=createApp(options);await app.ready;const restored=app.swarm.runs.get(id);assert.ok(restored.tasks.find(t=>t.id==='contract').held);app.swarm.control(restored,'release','contract');while(restored.status==='running'){if(Date.now()>deadline+30000)throw Error('Legacy restore timeout');await sleep(20);}assert.equal(restored.status,'completed');assert.ok(app.swarm.store.events(id,before).some(e=>e.kind==='run.recovered'));report.restart={id,before,after:restored.seq,completed:true};
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');report.browser=await command(['tests/browser-smoke.mjs'],join(folder,'legacy-browser.log'),{HIVE_URL:'http://127.0.0.1:'+app.server.address().port,HIVE_CAPTURE_DIR:join(folder,'captures')});report.passed=report.browser.passed;report.status=report.passed?'passed':'failed';
 }catch(error){report.status='failed';report.error=error.code||error.message;}finally{await app?.close();}await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2));return report;}
export async function verifyV2({live=false,maxModelCalls=64,runDir=join(project,'data/qa/v2-validation',new Date().toISOString().replaceAll(':','-')+'-'+randomUUID().slice(0,8))}={}){
 await mkdir(runDir,{recursive:true});const notRun={status:'not_run',passed:false};let report={configuration:{live,maxModelCalls,startedAt:new Date().toISOString()},unit:notRun,build:notRun,ui:notRun,legacy:notRun,live:{...notRun,mode:'not_run'},evidenceRefs:[],passed:false};
 const save=async()=>{report=summarizeValidation(report);await writeFile(join(runDir,'report.json'),JSON.stringify(report,null,2));return report;};if(!live)return save();
 const npmCli=resolve(process.execPath,'..','node_modules/npm/bin/npm-cli.js');
 report.unit=await command([npmCli,'test'],join(runDir,'unit.log'));await save();if(!report.unit.passed)return report;
 report.build=await command([npmCli,'run','build'],join(runDir,'build.log'));await save();if(!report.build.passed)return report;
 const chat=await command(['tests/conversation-browser.mjs'],join(runDir,'conversation-browser.log')),swarm=await command(['tests/swarm-view-browser.mjs'],join(runDir,'swarm-browser.log')),review=await command(['tests/workbench-review-browser.mjs'],join(runDir,'review-browser.log'));const uiPassed=chat.passed&&swarm.passed&&review.passed;report.ui={status:uiPassed?'passed':'failed',passed:uiPassed,conversation:chat,swarm,review};await save();
 const legacyDir=join(runDir,'legacy');await mkdir(legacyDir,{recursive:true});report.legacy=await legacyValidation(legacyDir);await save();
 if(report.ui.passed&&report.legacy.passed)report.live=await runWorkbenchValidation({live:true,maxModelCalls,dataDir:join(runDir,'live')});
 report.evidenceRefs=['unit.log','build.log','conversation-browser.log','swarm-browser.log','review-browser.log','legacy/report.json',...(report.live.reportPath?[report.live.reportPath]:[])];return save();
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const index=process.argv.indexOf('--max-model-calls');const report=await verifyV2({live:process.argv.includes('--live'),maxModelCalls:index>=0?Number(process.argv[index+1]):64});console.log(JSON.stringify(report));if(process.argv.includes('--live')&&!report.passed)process.exitCode=1;}

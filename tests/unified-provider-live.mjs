// Explicit bounded real-provider integration; never part of npm test or layout fixtures.
import assert from 'node:assert/strict';
import {loadEnvFile} from 'node:process';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';
import {createApp} from '../server/main.mjs';
import {createModelProxy} from '../server/harness/model-proxy.mjs';
import {harnessPython} from '../server/harness.mjs';
const root=fileURLToPath(new URL('..',import.meta.url)),folder=resolve('data/qa/unified-hive-development/live-'+Date.now());await mkdir(folder,{recursive:true});
const report={mode:'real-provider bounded integration, explicitly human-directed dependency handoff',maxProviderRequests:16,checks:{},failures:[],passed:false};
const manifest=()=>JSON.parse(execFileSync(harnessPython(),['-B','-c',`import json,hashlib
from importlib.metadata import distribution
out={};digest=hashlib.sha256();count=0
for name in ['deepseek-harness-sdk','deepseek-harness-runtime-bin']:
 d=distribution(name);out[name]=d.version
 for entry in sorted(d.files or [],key=str):
  if str(entry).endswith('.pyc') or '__pycache__' in str(entry):continue
  p=d.locate_file(entry)
  if p.is_file():digest.update(str(entry).encode());digest.update(hashlib.sha256(p.read_bytes()).digest());count+=1
out['files']=count;out['digest']=digest.hexdigest();print(json.dumps(out))`],{encoding:'utf8',windowsHide:true,maxBuffer:1048576}));
const wait=async(read,label,timeout=150000)=>{const until=Date.now()+timeout;while(Date.now()<until){if(proxy?.budgetHit)throw Object.assign(Error('The fixed provider budget was exhausted'),{code:'MODEL_BUDGET_EXHAUSTED'});const result=await read();if(result)return result;await new Promise(r=>setTimeout(r,100));}throw Object.assign(Error(label),{code:'LIVE_TIMEOUT'});};
let app,proxy,conversationId,oldURL;
try{
 if(!process.argv.includes('--live'))throw Object.assign(Error('Explicit --live required'),{code:'LIVE_NOT_REQUESTED'});
 loadEnvFile(process.env.HIVE_ENV_FILE||join(root,'.env'));assert.ok(process.env.DEEPSEEK_API_KEY?.trim(),'Configured provider is required');oldURL=process.env.DEEPSEEK_BASE_URL;
 report.installedBefore=manifest();proxy=await createModelProxy({upstreamBaseURL:oldURL||'https://api.deepseek.com/anthropic',maxRequests:16,allowNativeInventory:true,onLimit:()=>{if(conversationId)void app?.coordinator.conversations.interrupt(conversationId).catch(()=>{});}});process.env.DEEPSEEK_BASE_URL=proxy.url;
 const model=process.env.HIVE_MODEL||'deepseek-v4-flash',capability=()=>({ready:true,model,profile:'sdk'});report.readiness='This isolated integration injects readiness only; installed SDK permissions/history/cancel gates are separately tested. No native adapter, tool inventory or runtime is replaced.';
 const appDataDir=join(root,'data/qa/unified-live-'+crypto.randomUUID().slice(0,8));report.appDataDir=appDataDir;app=createApp({dataDir:appDataDir,harness:false,modelConcurrency:2,workerLimit:3,conversationOptions:{capability},coreOptions:{capability,pollMs:250}});await app.ready;const service=app.coordinator.conversations,runtime=app.coordinator.core;conversationId=(await service.create({locale:'en',title:'Isolated unified experience validation'})).conversation.id;
 const send=async text=>{const receipt=await service.sendMessage(conversationId,{clientId:crypto.randomUUID(),text,locale:'en'});await wait(()=>{const current=service.snapshot(conversationId).messages.find(m=>m.id===receipt.messageId);return ['completed','failed','unknown','interrupted'].includes(current?.status);},'main turn settlement');const message=service.snapshot(conversationId).messages.find(m=>m.id===receipt.messageId);assert.equal(message?.status,'completed');return message;};
 await send('We are validating ordinary conversation. Reply briefly. Do not start or control any work.');assert.equal(service.snapshot(conversationId).conversation.executionIds.length,0);report.checks.chatFirst=true;
 const file=await service.uploadAttachment(conversationId,{clientId:crypto.randomUUID(),name:'amounts.csv',stream:Readable.from(['item,amount\na,2.5\nb,3.5\nc,-1\n'])}),ref={kind:'attachment',id:file.id,version:file.materialVersion||file.version,digest:file.digest},actor={kind:'human',id:'local-user',scopeId:'bounded-live-user'},command=(kind,payload)=>runtime.command({commandId:crypto.randomUUID(),actor,kind,payload}),acceptance={verifierId:'csv-summary',sourceRef:ref,column:'amount',outputPath:'summary.json'};
 const executionId=(await command('execution.start',{conversationId,goal:'After the delegated numeric check is verified, read its source material, write candidate/summary.json with count and sum and candidate/report.md explaining the agreed check. Call hive.submitCandidate for those files. Do not create additional work or ask for human review.',inputs:[ref],acceptance,locale:'en'})).result.executionId,s=runtime.read(executionId),team=(await command('team.create',{executionId,parentId:s.teams[0].id,name:'Numeric evidence team',inputs:[ref]})).result;
 const child=(await command('task.delegate',{executionId,parentTaskId:s.tasks[0].id,teamId:team.teamId,title:'Check the original numeric column',goal:'Read source/index.json, locate the original amounts.csv and compute the data-row count and sum of amount. Write candidate/numeric-check.json containing numeric count and sum. Use hive.submitCandidate with paths:["numeric-check.json"] and a unique operationId. Do not delegate or ask for review.',inputs:[ref],dependencyIds:[],acceptance:{...acceptance,outputPath:'numeric-check.json'},capabilities:['file.read','file.list','file.write','hive.submitCandidate'],writeHints:['numeric-check.json']})).result;
 await send('While the numeric work runs, acknowledge that this is a separate conversation turn. Do not pause, revise or start any work.');report.checks.chatDuringWork=true;
 await wait(()=>{const state=runtime.read(executionId);const bad=state.tasks.find(t=>['blocked','unknown','unverified','awaiting_submission'].includes(t.status));if(bad)throw Object.assign(Error('Work stopped at '+bad.status+': '+bad.reason),{code:'WORK_NOT_DELIVERED'});return state.execution.status==='completed';},'real verified delivery');
 const done=runtime.read(executionId),childTask=done.tasks.find(t=>t.id===child.taskId);assert.equal(childTask.outputVerified,true);assert.ok(done.tasks[0].inputs.some(input=>input.kind==='artifact'&&childTask.artifactRefs.some(artifact=>artifact.id===input.id&&artifact.digest===input.digest)));report.checks.versionedHandoff=true;
 const artifact=done.artifacts.find(a=>a.path==='summary.json'&&a.verified&&a.status==='published'),value=JSON.parse((await runtime.artifacts.blobs.read(artifact.digest)).toString());assert.equal(value.count,3);assert.equal(value.sum,5);report.checks.independentOutputCheck=true;report.artifacts=done.artifacts.map(a=>({path:a.path,version:a.version,digest:a.digest,verified:a.verified}));
 assert.equal(service.snapshot(conversationId).messages.filter(m=>m.workDelivery&&m.executionId===executionId).length,1);report.checks.onceDelivery=true;
 const stopId=(await command('execution.start',{conversationId,goal:'Read only the authorized source catalog and explain the columns; do not write or publish.',inputs:[ref],acceptance:{kind:'draft'},locale:'en'})).result.executionId;
 await wait(()=>runtime.executor.hasActive(stopId,runtime.read(stopId).tasks[0].id),'activation to cancel',30000);const control=(await command('control.cancel',{executionId:stopId,target:{kind:'execution',id:stopId}})).result;
 await wait(()=>runtime.read(stopId).controls.find(c=>c.id===control.controlId)?.state==='settled','confirmed cancellation',30000);assert.equal(runtime.read(stopId).execution.status,'cancelled');assert.equal(runtime.read(stopId).artifacts.length,0);report.checks.confirmedCancellation=true;
 await runtime.reconcileExecution(stopId);assert.equal(runtime.read(stopId).execution.status,'cancelled');assert.equal(runtime.read(executionId).execution.status,'completed');assert.equal(service.snapshot(conversationId).messages.filter(m=>m.workDelivery&&m.executionId===executionId).length,1);report.checks.reconcilePreservesDeliveryAndStop=true;
 report.conversationId=conversationId;report.executionId=executionId;report.passed=Object.values(report.checks).every(Boolean);
}catch(error){report.failures.push({code:error.code||'REAL_INTEGRATION_FAILED',message:error.code?String(error.message).slice(0,500):'A real-provider assertion failed'});}
finally{
 if(app){try{await app.coordinator.conversations.interrupt(conversationId);for(const execution of app.coordinator.core.repository.list('execution').filter(e=>e.status==='running')){await app.coordinator.core.command({commandId:crypto.randomUUID(),actor:{kind:'human',id:'local-user',scopeId:'bounded-live-cleanup'},kind:'control.cancel',payload:{executionId:execution.id,target:{kind:'execution',id:execution.id}}});}await Promise.all(app.coordinator.core.pendingControls||[]);await app.close();}catch(error){report.failures.push({code:error.code||'CLEANUP_FAILED'});report.passed=false;}}
 if(proxy){report.providerRequests=proxy.requests.length;report.budgetHit=proxy.budgetHit;await writeFile(join(folder,'model-requests.json'),JSON.stringify(proxy.requests,null,2));await proxy.close();}
 if(report.installedBefore){report.installedAfter=manifest();try{assert.deepEqual(report.installedAfter,report.installedBefore);report.checks.installedSourcesUnchanged=true;}catch{report.passed=false;report.failures.push({code:'INSTALLED_SOURCES_CHANGED'});}}
 if(oldURL===undefined)delete process.env.DEEPSEEK_BASE_URL;else process.env.DEEPSEEK_BASE_URL=oldURL;
 await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({reportPath:join(folder,'report.json'),...report}));if(!report.passed)process.exitCode=1;
}

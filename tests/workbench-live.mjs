import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadEnvFile } from 'node:process';
import { createRequire } from 'node:module';
import { createApp } from '../server/main.mjs';
import { capabilityChecker } from '../server/harness/capability.mjs';
import { createModelProxy } from '../server/harness/model-proxy.mjs';
import { bytesDigest } from '../server/artifacts/store.mjs';
import { publicCoreEvent, publicExecution } from '../server/http/core.mjs';
import { ExecutionLog } from '../shared/core-projection.mjs';
const project=resolve(fileURLToPath(new URL('..',import.meta.url)));
const uid=()=>randomUUID();
async function until(fn,label,ms=180000){const deadline=Date.now()+ms;while(Date.now()<deadline){const value=await fn();if(value)return value;await sleep(35);}throw Object.assign(Error(label+' timed out'),{code:'VALIDATION_TIMEOUT'});}
async function openApp(options){const app=createApp(options);await app.ready;app.server.listen(0,'127.0.0.1');await once(app.server,'listening');return {app,base:'http://127.0.0.1:'+app.server.address().port};}
async function request(base,path,body){const res=await fetch(base+'/api'+path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await res.json();if(!res.ok)throw Object.assign(Error(data.error||'HTTP failed'),{code:data.code||'HTTP_'+res.status});return data;}
function events(repository,id){let after=0,out=[];for(;;){const page=repository.listEvents({streamId:'execution:'+id,after,limit:500});if(!page.length)return out;out.push(...page.map(publicCoreEvent));after=page.at(-1).seq;}}
export async function runWorkbenchValidation({live=false,dataDir=join(project,'data/qa/v2-live'),maxModelCalls=64,capture=true}={}){
 if(!Number.isSafeInteger(maxModelCalls)||maxModelCalls<1||maxModelCalls>64)throw Error('Model call limit must be1–64');
 const runDir=join(resolve(dataDir),new Date().toISOString().replaceAll(':','-')+'-'+uid().slice(0,8));await mkdir(runDir,{recursive:true});
 const names=['ordinary_chat','uploaded_code','partial_pause','requirements_revision','scoped_group_reply','chat_during_work','uploaded_csv','continuous_conversation','immutable_originals','reopen_and_replay'];
 const appDataDir=join(project,'data/qa/v2-native',uid().slice(0,12));
 const report={mode:live?'live':'not_run',status:live?'running':'not_run',runDir,reportPath:join(runDir,'report.json'),configuration:{maxModelCalls,appDataDir,organization:'model-discovered from natural user input; no preset teams or member counts'},checks:Object.fromEntries(names.map(n=>[n,{status:'not_run',passed:false}])),usage:{providerRequests:0},autonomy:[],artifacts:[],failures:[],evidenceRefs:[],passed:false};
 const save=async()=>{await writeFile(report.reportPath,JSON.stringify(report,null,2));return report;};
 if(!live){report.configuration.readiness=capabilityChecker({dataDir:join(runDir,'app')})();return save();}
 let app,proxy,browser,base,conversationId,originalURL=process.env.DEEPSEEK_BASE_URL;const originalFiles=[];
 const check=async(name,fn)=>{try{const evidence=await fn();report.checks[name]={status:'passed',passed:true,evidence};await save();return evidence;}catch(error){report.checks[name]={status:'failed',passed:false,error:error.code||error.message};throw error;}};
 try{
  try{loadEnvFile(process.env.HIVE_ENV_FILE||join(project,'.env'));}catch(e){if(e.code!=='ENOENT')throw e;}
  originalURL=process.env.DEEPSEEK_BASE_URL;
  const readiness=capabilityChecker({dataDir:appDataDir})({refresh:true});report.configuration={...report.configuration,...readiness};if(!readiness.ready)throw Object.assign(Error(readiness.issue),{code:readiness.code});
  proxy=await createModelProxy({upstreamBaseURL:originalURL||'https://api.deepseek.com/anthropic',maxRequests:maxModelCalls,onLimit:()=>{void app?.coordinator.core.executor.close().catch(()=>{});if(conversationId)void app?.coordinator.conversations.interrupt(conversationId).catch(()=>{});}});
  process.env.DEEPSEEK_BASE_URL=proxy.url;
  const options={dataDir:appDataDir,modelConcurrency:2,workerLimit:4};({app,base}=await openApp(options));
  const c=await request(base,'/conversations',{clientId:uid()});conversationId=c.conversation.id;report.conversationId=conversationId;
  const service=()=>app.coordinator.conversations,core=()=>app.coordinator.core;
  const send=async(text,attachmentIds=[],executionId)=>{const clientId=uid();const receipt=await request(base,'/conversations/'+conversationId+'/messages',{clientId,text,attachmentIds,...(executionId?{executionId}:{})});await until(()=>{if(proxy.budgetHit)throw Object.assign(Error('Model budget exhausted'),{code:'MODEL_BUDGET_EXHAUSTED'});const m=service().snapshot(conversationId).messages.find(m=>m.id===receipt.messageId);if(['failed','unknown','interrupted'].includes(m?.status))throw Object.assign(Error(m.error?.message||m.status),{code:m.error?.code||m.status});return m?.status==='completed'&&m;},'main reply');return receipt;};
  const upload=async(name,content)=>{const bytes=Buffer.from(content),res=await fetch(base+'/api/conversations/'+conversationId+'/attachments?clientId='+uid(),{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':encodeURIComponent(name)},body:bytes});assert.equal(res.status,201);const attachment=await res.json();originalFiles.push({id:attachment.id,name,digest:bytesDigest(bytes)});return attachment;};
  await check('ordinary_chat',async()=>{await send('我想让智能团队帮我检查一些代码和表格，先讨论一下可行性和交付方式，暂时不要开始任何工作。');assert.equal(service().snapshot(conversationId).conversation.executionIds.length,0);return {executions:0};});
  const codeFiles=[];
  for(const [name,content]of[
   ['pricing.cjs','exports.total = (price, quantity) => price + quantity;\n'],
   ['pricing.test.cjs',"const assert=require('node:assert/strict');const {total}=require('./pricing.cjs');assert.equal(total(12.5,4),50);assert.equal(total(0,9),0);assert.equal(total(-3,2),-6);\n"],
   ['labels.cjs','exports.normalize = values => values;\n'],
   ['labels.test.cjs',"const assert=require('node:assert/strict');const {normalize}=require('./labels.cjs');assert.deepEqual(normalize([' AI ','ai',' Agent ','']),['ai','agent']);assert.deepEqual(normalize([' NLP ','NLP']),['nlp']);\n"],
  ])codeFiles.push(await upload(name,content));
  let codeStartError;
  const startCode=send('请开始修复上传的 pricing 和 labels 两个模块，保留原测试内容并交付通过原测试的修改，以及说明文件。可以让负责修改和负责复核的成员协作；如何分工由你决定，不需要先问我人数。',codeFiles.map(f=>f.id)).catch(error=>{codeStartError=error;});
  const codeId=await until(()=>{if(codeStartError)throw codeStartError;return service().snapshot(conversationId).conversation.executionIds[0];},'code registration');report.codeExecutionId=codeId;
  await until(()=>events(core().repository,codeId).some(e=>e.kind==='worker.activity'&&e.data.activity?.kind==='model.started'),'code native turn',60000);
  const rootTeam=core().read(codeId).teams[0];
  await check('partial_pause',async()=>{const receipt=await request(base,'/executions/'+codeId+'/control',{clientId:uid(),action:'pause',target:{kind:'team',id:rootTeam.id}});const controlId=receipt.result.controlId;await until(()=>core().read(codeId).controls.find(c=>c.id===controlId)?.state==='settled','pause settled',60000);return {controlId,target:{kind:'team',id:rootTeam.id},state:'settled'};});await startCode;if(codeStartError)throw codeStartError;
  await check('requirements_revision',async()=>{const before=core().read(codeId).tasks[0].taskVersion;await send('补充要求：在原先修复和原始测试要求之外，说明文件还要列出每个模块修复的原因。请把这条要求登记到当前工作，保持原始测试作为验收。',[],codeId);assert.ok(core().read(codeId).tasks[0].taskVersion>before);return {before,after:core().read(codeId).tasks[0].taskVersion};});
  await check('scoped_group_reply',async()=>{const receipt=await request(base,'/executions/'+codeId+'/messages',{clientId:uid(),channel:'team',teamId:rootTeam.id,text:'请只说明当前分工与暂停状态，不要新增业务任务。'});const messageId=receipt.result.messageId;const reply=await until(()=>core().read(codeId).messages.find(m=>m.replyTo===messageId),'scoped native reply');return {messageId,replyId:reply.id,teamId:reply.teamId};});
  await request(base,'/executions/'+codeId+'/control',{clientId:uid(),action:'resume',target:{kind:'team',id:rootTeam.id}});
  await check('chat_during_work',async()=>{const count=service().snapshot(conversationId).conversation.executionIds.length;await send('你处理的时候，我能继续和你讨论吗？只解释协作方式，不要再创建工作。',[],codeId);assert.equal(service().snapshot(conversationId).conversation.executionIds.length,count);return {executionCount:count};});
  const complete=async id=>until(()=>{if(proxy.budgetHit)throw Object.assign(Error('Model budget exhausted'),{code:'MODEL_BUDGET_EXHAUSTED'});const s=core().read(id);if(s.execution.status==='completed')return s;const progressing=s.tasks.some(t=>['ready','queued','running','quiescing','waiting_dependencies','waiting_collaboration'].includes(t.status)||core().executor.hasActive(id,t.id));if(!progressing)throw Object.assign(Error('No runnable work and no verified completion'),{code:'WORK_INCOMPLETE'});return false;},'verified completion',240000);
  await check('uploaded_code',async()=>{const s=await complete(codeId);for(const path of ['pricing.cjs','labels.cjs'])assert.ok(s.artifacts.some(a=>a.path===path&&a.verified));assert.ok(s.verifications.some(v=>v.verifierId==='workspace-tests'&&v.status==='verified'));return {executionId:codeId,verifiedFiles:s.artifacts.filter(a=>a.verified).map(a=>a.path)};});
  await check('continuous_conversation',async()=>{await send('代码完成后我们继续聊。请简短说明已完成什么，接下来我会给你一张新表格；现在不要开始另一项工作。',[],codeId);assert.equal(service().snapshot(conversationId).conversation.executionIds.length,1);return {conversationId};});
  const csv=await upload('visits.csv','city,amount\n杭州,12.5\n上海,30\n北京,-2.5\n深圳,0\n');
  await send('请开始一项新工作：核对这次上传 CSV 的 amount 列，生成 summary.json（count 表示数据行数，sum 表示 amount 合计）及 report.md 说明数据来源。用原始 CSV 对数值独立验收；如何组织协作由你决定。',[csv.id]);
  const dataId=service().snapshot(conversationId).conversation.executionIds.find(id=>id!==codeId);assert.ok(dataId);report.dataExecutionId=dataId;
  await check('uploaded_csv',async()=>{const s=await complete(dataId),artifact=s.artifacts.find(a=>a.path==='summary.json'&&a.verified);assert.ok(artifact);const output=JSON.parse((await core().artifacts.blobs.read(artifact.digest)).toString());assert.equal(output.count,4);assert.equal(output.sum,40);assert.ok(s.artifacts.some(a=>a.path==='report.md'&&a.verified));return {executionId:dataId,summary:output};});
  await check('immutable_originals',async()=>{for(const original of originalFiles)assert.equal(bytesDigest(await service().attachments.readOriginal(conversationId,original.id)),original.digest);return originalFiles;});
  for(const id of [codeId,dataId]){const s=core().read(id);report.autonomy.push({executionId:id,teams:s.teams.map(t=>({id:t.id,name:t.name,parentId:t.parentId})),agents:s.agents.map(a=>({id:a.id,role:a.role,teamId:a.teamId,status:a.status})),taskCount:s.tasks.length});for(const a of s.artifacts.filter(a=>a.verified&&a.status==='published')){const response=await fetch(base+'/api/executions/'+id+'/artifacts/'+a.id+'?version='+a.version);assert.equal(response.status,200);const downloadDigest=bytesDigest(Buffer.from(await response.arrayBuffer()));assert.equal(downloadDigest,a.digest);report.artifacts.push({executionId:id,path:a.path,version:a.version,digest:a.digest,downloadDigest,size:a.size});}await writeFile(join(runDir,id+'-events.json'),JSON.stringify(events(core().repository,id)));}
  await app.close();app=null;({app,base}=await openApp(options));
  await check('reopen_and_replay',async()=>{const current=await request(base,'/conversations/'+conversationId);assert.equal(current.conversation.executionIds.length,2);assert.equal(current.attachments.length,originalFiles.length);for(const id of [codeId,dataId]){const snapshot=await request(base,'/executions/'+id);assert.equal(snapshot.execution.status,'completed');const log=new ExecutionLog();log.append(events(core().repository,id));assert.equal(Object.keys(log.view.agents).length,snapshot.agents.length);log.seek(0);assert.equal(Object.keys(log.view.agents).length,0);log.followLive();assert.equal(log.head,snapshot.headSeq);}return {conversationId,executionIds:[codeId,dataId]};});
  if(capture){const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});await page.goto(base+'/?conversation='+conversationId+'&execution='+dataId);await page.getByRole('heading',{name:'协作现场',exact:true}).waitFor();await page.getByRole('button',{name:'放大蜂群视图'}).click();await page.screenshot({path:join(runDir,'live-workbench.png'),animations:'disabled'});report.evidenceRefs.push('live-workbench.png');await browser.close();browser=null;}
  report.passed=Object.values(report.checks).every(c=>c.passed);report.status=report.passed?'passed':'failed';
 }catch(error){report.status='failed';report.failures.push({code:error.code||'LIVE_VALIDATION_FAILED',message:error.code?error.message:'Real workbench validation failed'});}
 finally{
  if(app){try{if(conversationId){await writeFile(join(runDir,'conversation.json'),JSON.stringify(app.coordinator.conversations.snapshot(conversationId),null,2));for(const id of app.coordinator.conversations.snapshot(conversationId).conversation.executionIds){await writeFile(join(runDir,id+'-snapshot.json'),JSON.stringify(publicExecution(app.coordinator.core.read(id)),null,2));await writeFile(join(runDir,id+'-events.json'),JSON.stringify(events(app.coordinator.core.repository,id)));}}await app.close();}catch(error){report.passed=false;report.status='failed';report.failures.push({code:error.code||'CLEANUP_FAILED'});}}
  await browser?.close();if(proxy){report.usage.providerRequests=proxy.requests.length;report.usage.budgetHit=proxy.budgetHit;await writeFile(join(runDir,'model-requests.json'),JSON.stringify(proxy.requests,null,2));await proxy.close();report.evidenceRefs.push('model-requests.json');}
  if(originalURL===undefined)delete process.env.DEEPSEEK_BASE_URL;else process.env.DEEPSEEK_BASE_URL=originalURL;
 }
 return save();
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const live=process.argv.includes('--live'),max=Number(process.argv[process.argv.indexOf('--max-model-calls')+1]||64);const report=await runWorkbenchValidation({live,maxModelCalls:process.argv.includes('--max-model-calls')?max:64});console.log(JSON.stringify(report));if(live&&!report.passed)process.exitCode=1;}

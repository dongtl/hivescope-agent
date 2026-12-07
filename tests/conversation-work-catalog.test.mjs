import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {digest} from '../server/core/contracts.mjs';
import {workCatalogApp} from './helpers/work-catalog-app.mjs';
const actor={kind:'human',id:'local-user',scopeId:'catalog-publication-fixture'};
async function publish(f,executionId,text){
 const before=f.runtime.read(executionId);if(!f.service.verifiers.get('catalog-fixture'))f.service.verifiers.register({id:'catalog-fixture',version:'1',supports:()=>true,verify:async()=>({passed:true})});
 await f.runtime.command({commandId:'catalog-revise-'+executionId,actor,kind:'execution.revise',payload:{executionId,taskIds:[before.tasks[0].id],acceptance:{verifierId:'catalog-fixture'}}});await Promise.all(f.runtime.pendingControls||[]);
 const s=f.runtime.read(executionId),fence=f.runtime.leaseTask({executionId,taskId:s.tasks[0].id,agentId:s.agents[0].id}),candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'report.md',content:text}]}),verification=await f.runtime.verifyCandidate({candidateRef,acceptance:s.tasks[0].acceptance});await f.runtime.submitCandidate({commandId:'catalog-publish-'+executionId,fence,candidateRef,verificationRef:verification});
 return f.runtime.read(executionId).artifacts.find(a=>a.path==='report.md');
}
async function readAll(invoke,path){
 const pieces=[];let offset=0;
 for(let n=0;n<200;n++){const r=await invoke('file.read',{path,offset,length:65536},'catalog-page-'+path+'-'+offset);assert.equal(r.state,'succeeded',JSON.stringify(r.resultSummary));pieces.push(r.resultSummary.content);if(r.resultSummary.eof)return {text:pieces.join(''),pieces};assert.ok(r.resultSummary.nextOffset>offset);offset=r.resultSummary.nextOffset;}
 throw Error('Catalog did not finish within the fixture read bound');
}
test('pinned_work_catalog_and_details_page_fully_and_refresh_only_with_a_new_version',async t=>{
 const f=await workCatalogApp(t,{count:100}),oldTitle=f.runtime.read(f.ids[0]).tasks[0].title;let complete;
 f.setRespond(async({value,invoke})=>{
  const first=value.workCatalog;f.runtime.update(f.ids[0],{kind:'fixture.background_progress'},s=>{s.tasks[0].title='NEW TITLE after catalog pin';});
  const catalog=await readAll(invoke,first.path),rows=catalog.text.trim().split('\n').map(line=>JSON.parse(line)),entries=rows.filter(row=>row.recordType==='work');assert.equal(entries.length,100);assert.ok(catalog.pieces.length>1);assert.deepEqual(new Set(entries.map(row=>row.executionId)),new Set(f.ids));
  const selected=entries.find(row=>row.executionId===f.ids[0]),details=await readAll(invoke,selected.detailPath),detailRows=details.text.trim().split('\n').map(line=>JSON.parse(line));assert.equal(detailRows.filter(row=>row.recordType==='task').length,50);assert.equal(detailRows.find(row=>row.recordType==='task').title,oldTitle);assert.ok(details.pieces.length>1);
  const progress=await invoke('hive.progress',{},'fresh-catalog-progress');assert.equal(progress.state,'succeeded');assert.notEqual(progress.resultSummary.workCatalog.snapshotId,first.snapshotId);assert.ok(Buffer.byteLength(JSON.stringify(progress.resultSummary))<=16384);
  const again=await readAll(invoke,first.path);assert.equal(again.text,catalog.text);const fresh=await readAll(invoke,progress.resultSummary.works.find(work=>work.executionId===f.ids[0]).detailPath);assert.match(fresh.text,/NEW TITLE after catalog pin/);complete=true;return 'Catalog snapshots inspected';
 });await f.service.sendMessage(f.conversationId,{clientId:'catalog-paging',executionId:f.ids[0],text:'Inspect the pinned work catalog'});await f.service.whenIdle(f.conversationId);assert.equal(complete,true);
});
test('selected_result_stays_visible_after_forty_attachments_without_granting_other_work_outputs',async t=>{
 const f=await workCatalogApp(t,{count:2,taskCount:1});await publish(f,f.ids[0],'selected result');const otherArtifact=await publish(f,f.ids[1],'other result');
 for(let n=0;n<45;n++)await f.service.uploadAttachment(f.conversationId,{clientId:'catalog-note-'+n,name:'note-'+n+'.txt',stream:Readable.from(['fixture note'])});
 let complete;f.setRespond(async({value,invoke})=>{
  assert.equal(value.attachmentCount,45);const selected=value.sources.find(source=>source.kind==='work-result');assert.ok(selected);assert.equal(selected.executionId,f.ids[0]);assert.equal((await invoke('file.read',{path:selected.path},'selected-output-read')).resultSummary.content,'selected result');
  const foreign='source/work/'+f.ids[1]+'/'+otherArtifact.id+'/v'+otherArtifact.version+'/'+otherArtifact.path;assert.notEqual((await invoke('file.read',{path:foreign},'unselected-output-read')).state,'succeeded');
  const index=await readAll(invoke,'source/index.json');assert.equal(JSON.parse(index.text).length,46);complete=true;return 'Selected output inspected';
 });await f.service.sendMessage(f.conversationId,{clientId:'catalog-source-priority',executionId:f.ids[0],text:'Read the selected result'});await f.service.whenIdle(f.conversationId);assert.equal(complete,true);
});
for(const action of ['delete','abort'])test('an_open_work_metadata_stream_rechecks_'+action,async t=>{
 const f=await workCatalogApp(t,{count:100});let complete,fault;f.setRespond(async({value,session})=>{try{
  const state=f.service.persistence.load(f.conversationId),grant=f.service.grants.get(state.conversation.master.scopeId).grant,controller=new AbortController(),descriptor=await grant.openVirtualFile(value.workCatalog.path,{signal:controller.signal}),input=descriptor.open({signal:controller.signal}),iterator=input[Symbol.asyncIterator]();assert.equal((await iterator.next()).done,false);
  if(action==='delete')f.service.workspace.manage('execution',f.ids[0],'delete',{clientId:'delete-pinned-metadata'});else controller.abort();
  await assert.rejects(iterator.next(),action==='delete'?{code:'RECORD_NOT_FOUND'}:{name:'AbortError'});complete=true;return 'Metadata stream stopped';
 }catch(error){fault=error;throw error;}});await f.service.sendMessage(f.conversationId,{clientId:'catalog-stream-'+action,text:'Inspect metadata stream'});await f.service.whenIdle(f.conversationId);if(fault)throw fault;assert.equal(complete,true);
});
test('a_work_catalog_path_cannot_be_reused_by_another_conversation',async t=>{
 const f=await workCatalogApp(t,{count:1}),other=(await f.create()).conversation.id;let path,complete;
 f.setRespond(async({value,invoke})=>{if(!path){path=value.workCatalog.path;return 'Remembered current catalog';}const r=await invoke('file.read',{path},'cross-conversation-catalog');assert.notEqual(r.state,'succeeded');complete=true;return 'Foreign catalog denied';});
 await f.service.sendMessage(f.conversationId,{clientId:'catalog-first-owner',text:'Inspect facts'});await f.service.whenIdle(f.conversationId);await f.service.sendMessage(other,{clientId:'catalog-foreign-owner',text:'Inspect foreign facts'});await f.service.whenIdle(other);assert.equal(complete,true);
});

test('work_details_keep_every_settled_draft_and_reject_new_context_withdrawal',async t=>{
 const f=await workCatalogApp(t,{taskCount:1});f.runtime.update(f.ids[0],{kind:'fixture.draft_metadata'},s=>{
  const p=s.tasks[0];p.nativeStopConfirmed=true;const fence=Object.fromEntries(['taskVersion','inputDigest','attemptId','ownerId','leaseId'].map(k=>[k,p[k]]));fence.taskId=p.id;
  const c={id:'metadata-draft',fence,baseVersions:{},files:Array.from({length:45},(_,i)=>({path:'draft-'+i+'.txt',digest:'a'.repeat(64)}))};c.digest=digest({fence:c.fence,baseVersions:c.baseVersions,files:c.files});s.candidates.push(c);
 });let complete,fault;f.setRespond(async({value,invoke})=>{try{
  const details=await readAll(invoke,value.works[0].detailPath);assert.equal(details.text.trim().split('\n').map(JSON.parse).filter(r=>r.recordType==='draft').length,45);
  f.runtime.update(f.ids[0],{kind:'fixture.context_withdrawal'},s=>{s.tasks[0].contextRevoked=true;});
  assert.notEqual((await invoke('file.read',{path:value.works[0].detailPath},'withdrawn-detail')).state,'succeeded');complete=true;return 'Withdrawal checked';
 }catch(error){fault=error;throw error;}});await f.service.sendMessage(f.conversationId,{clientId:'catalog-full-drafts',text:'Inspect all settled drafts'});await f.service.whenIdle(f.conversationId);if(fault)throw fault;assert.equal(complete,true);
});

test('metadata_sent_in_a_preview_retains_its_withdrawal_boundary_without_a_file_read',async t=>{
 const f=await workCatalogApp(t,{taskCount:1});let checked;f.setRespond(async()=>{const state=f.service.persistence.load(f.conversationId),grant=f.service.grants.get(state.conversation.master.scopeId).grant;f.runtime.update(f.ids[0],{kind:'fixture.withdraw_preview'},s=>{s.tasks[0].contextRevoked=true;});assert.throws(()=>grant.assertCurrent(),{code:'CONTEXT_REVOKED'});checked=true;return 'Preview withdrawn';});await f.service.sendMessage(f.conversationId,{clientId:'catalog-preview-withdrawn',text:'Inspect facts'});await f.service.whenIdle(f.conversationId);assert.equal(checked,true);
});

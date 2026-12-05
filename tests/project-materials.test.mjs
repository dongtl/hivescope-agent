import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationApp } from './helpers/conversation-app.mjs';

async function upload(f,conversationId,text='shared source fixture'){
  const res=await fetch(f.base+'/api/conversations/'+conversationId+'/attachments?clientId=project-source-'+crypto.randomUUID(),{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':'shared.md'},body:text});assert.equal(res.status,201);return res.json();
}
const ref=a=>({kind:'attachment',id:a.id,version:a.materialVersion,digest:a.digest});
async function send(f,id,text){await f.service.sendMessage(id,{clientId:'project-message-'+crypto.randomUUID(),text});await f.service.whenIdle(id);return f.service.snapshot(id).messages.filter(m=>m.role==='assistant').at(-1)?.text;}

test('a single explicit share makes the exact source version readable in another native conversation',async t=>{
  const f=await conversationApp(t,{respond:async({value,invoke})=>{const item=value.sources.find(m=>m.name==='shared.md');if(!item)return 'no shared source';const receipt=await invoke('file.read',{path:item.path,offset:0,length:65536});assert.equal(receipt.state,'succeeded');return receipt.resultSummary.content;}});
  const a=(await f.create('share-source-chat-001')).conversation.id,b=(await f.create('share-reader-chat-001')).conversation.id;
  const source=await upload(f,a,'project-authorized-content');
  assert.equal(await send(f,b,'read source'),'no shared source');
  const shared=await f.request('/api/projects/project_personal/materials',{clientId:'share-source-once-001',conversationId:a,ref:ref(source),audience:{kind:'project'}});
  assert.equal(shared.res.status,201);
  assert.deepEqual(shared.data.sourceRef,ref(source));
  assert.equal(await send(f,b,'read the shared version'),'project-authorized-content');
  assert.notEqual(f.service.persistence.load(a).conversation.master.activationId,f.service.persistence.load(b).conversation.master.activationId);
  const again=await f.request('/api/projects/project_personal/materials',{clientId:'share-source-once-001',conversationId:a,ref:ref(source),audience:{kind:'project'}});
  assert.equal(again.data.id,shared.data.id);
  assert.equal((await f.request('/api/projects/project_personal/materials')).data.length,1);
  assert.equal(f.service.snapshot(b).attachments.length,0,'sharing does not forge attachment ownership');
});

test('private, stale and cross-project material references cannot be shared or downloaded',async t=>{
  const f=await conversationApp(t),a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,source=await upload(f,a);
  const other=(await f.request('/api/projects',{clientId:'material-other-project',title:'Other'})).data;
  assert.equal((await f.request('/api/projects/project_personal/materials',{clientId:'share-not-owner-001',conversationId:b,ref:ref(source),audience:{kind:'project'}})).res.status,403);
  assert.equal((await f.request('/api/projects/project_personal/materials',{clientId:'share-stale-ref-001',conversationId:a,ref:{...ref(source),version:2},audience:{kind:'project'}})).res.status,403);
  assert.equal((await f.request('/api/projects/'+other.id+'/materials',{clientId:'share-foreign-project',conversationId:a,ref:ref(source),audience:{kind:'project'}})).res.status,403);
  const shared=(await f.request('/api/projects/project_personal/materials',{clientId:'share-valid-source-001',conversationId:a,ref:ref(source),audience:{kind:'project'}})).data;
  assert.ok(shared.id);
  assert.equal((await fetch(f.base+'/api/projects/'+other.id+'/materials/'+shared.id+'/download')).status,403);
  assert.equal((await fetch(f.base+'/api/projects/project_personal/materials/'+shared.id+'/download')).status,200);
});

test('revocation denies downloads and an old grant cannot be revived by retrying its share command',async t=>{
  const f=await conversationApp(t),id=(await f.create()).conversation.id,source=await upload(f,id);
  const input={clientId:'share-then-revoke-001',conversationId:id,ref:ref(source),audience:{kind:'project'}};
  const shared=await f.request('/api/projects/project_personal/materials',input);assert.equal(shared.res.status,201);
  const revoked=await f.request('/api/projects/project_personal/materials/'+shared.data.id+'/revoke',{clientId:'revoke-material-001'});assert.equal(revoked.res.status,200);
  assert.equal((await fetch(f.base+'/api/projects/project_personal/materials/'+shared.data.id+'/download')).status,403);
  await f.request('/api/projects/project_personal/materials',input);
  assert.equal((await fetch(f.base+'/api/projects/project_personal/materials/'+shared.data.id+'/download')).status,403);
});

test('a new execution reads an explicitly shared source without changing its original attachment owner',async t=>{
  let workerRead,workerContext;
  const f=await conversationApp(t,{coreOptions:{adapterFactory:({toolHost})=>({async openSession(r){return r;},async resume(r){return r;},async checkpoint(r){return r;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},async *sendInput({session,requestId,input,signal}){const value=JSON.parse(input);workerContext=value.context;const material=value.sources.find(m=>m.name==='shared.md');if(material)workerRead=await toolHost.invoke({...session,requestId,callId:'read-project-input',tool:'file.read',args:{path:material.path,offset:0,length:65536},signal});yield {kind:'message.completed',data:{text:'Read the authorized source.'}};}})}});
  const a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,source=await upload(f,a,'worker-project-input');
  assert.equal((await f.request('/api/projects/project_personal/materials',{clientId:'worker-source-share',conversationId:a,ref:ref(source),audience:{kind:'project'}})).res.status,201);
  const started=await f.runtime.command({commandId:'start-shared-work',actor:{kind:'human',id:'local-user',scopeId:'fixture'},kind:'execution.start',payload:{conversationId:b,goal:'Read the authorized project source',inputs:[ref(source)],acceptance:{verifierId:'human'}}});
  for(let n=0;n<100&&!workerRead;n++)await new Promise(r=>setTimeout(r,25));
  assert.equal(workerRead?.state,'succeeded');assert.equal(workerRead.resultSummary.content,'worker-project-input');
  assert.equal(Object.hasOwn(workerContext.execution,'projectInputGrants'),false,'project-wide grant metadata stays outside a worker context');
  assert.equal(f.runtime.read(started.result.executionId).execution.conversationId,b);
  assert.equal(f.service.snapshot(b).attachments.length,0);
});

test('main assistant can select a pinned project material when starting work from another conversation',async t=>{
  let materialId;
  const f=await conversationApp(t,{respond:async({invoke})=>{const result=await invoke('hive.startExecution',{goal:'Use this shared project input',attachmentIds:[],projectMaterialIds:[materialId],acceptance:{verifierId:'human'}});assert.equal(result.state,'succeeded');return 'Work registered.';}});
  const a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,source=await upload(f,a);
  const shared=(await f.request('/api/projects/project_personal/materials',{clientId:'selected-material-share',conversationId:a,ref:ref(source),audience:{kind:'project'}})).data;materialId=shared.id;
  await send(f,b,'Please perform work using the shared project material.');
  const execution=f.runtime.read(f.service.snapshot(b).conversation.executionIds[0]).execution;
  assert.deepEqual(execution.inputs,[ref(source)]);
  assert.equal(execution.projectInputGrants[0].materialId,materialId);
});

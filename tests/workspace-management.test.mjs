import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {conversationApp} from './helpers/conversation-app.mjs';
import {createApp} from '../server/main.mjs';
const manage=async(f,kind,id,action,body={})=>f.request(`/api/workspace/items/${kind}/${id}/${action}`,{clientId:crypto.randomUUID(),...(action==='restore'?{deletionId:(await f.request('/api/workspace/trash')).data.items.find(i=>i.kind===kind&&i.id===id)?.deletionId}:{}),...body});
const waitStops=f=>Promise.all([...f.app.swarm.stoppingWorkers.values()].map(h=>h.stopped));
const command=(f,kind,payload)=>f.runtime.command({commandId:crypto.randomUUID(),actor:{kind:'human',id:'local-user',scopeId:'management-test'},kind,payload});
const createWork=async(f,id)=>{const e=(await command(f,'execution.start',{conversationId:id,goal:'核对原始资料',inputs:[],acceptance:{verifierId:'human'}})).result.executionId;await command(f,'control.pause',{executionId:e,target:{kind:'execution',id:e}});await Promise.all(f.runtime.pendingControls||[]);return e;};

test('rename validates Unicode length, persists custom display title and never edits original messages',async t=>{
 const f=await conversationApp(t),c=await f.create(),id=c.conversation.id;
 const title='🌻'.repeat(80);assert.equal((await manage(f,'conversation',id,'rename',{title})).res.status,200);
 await f.service.sendMessage(id,{clientId:'title-first-message',text:'原始消息保持不变'});await f.service.whenIdle(id);
 assert.equal(f.service.snapshot(id).conversation.title,title);assert.equal(f.service.snapshot(id).messages[0].text,'原始消息保持不变');
 assert.equal((await manage(f,'conversation',id,'rename',{title:'  新标题\n  多个空白  '})).data.title,'新标题 多个空白');
 for(const title of ['  ','🌻'.repeat(81)])assert.equal((await manage(f,'conversation',id,'rename',{title})).res.status,400);
 assert.equal((await f.request('/api/conversations')).data[0].title,'新标题 多个空白');
});
test('delete and restore preserve original facts and independent work deletion while hiding every normal route',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const c=await f.create(),id=c.conversation.id,e1=await createWork(f,id),e2=await createWork(f,id);
 await f.service.uploadAttachment(id,{clientId:'management-upload',name:'notes.txt',stream:Readable.from(['original bytes'])});
 const original=f.runtime.read(e1),attachment=f.service.snapshot(id).attachments[0];
 assert.equal((await manage(f,'execution',e1,'delete')).res.status,200);
 assert.deepEqual(f.service.snapshot(id).conversation.executionIds,[e2]);assert.equal(f.service.works(id).length,1);
 assert.equal((await f.request('/api/executions/'+e1)).res.status,404);assert.equal((await f.request('/api/executions/'+e1+'/events')).res.status,404);
 assert.equal((await manage(f,'conversation',id,'delete')).res.status,200);
 assert.equal((await f.request('/api/conversations')).data.length,0);assert.equal((await f.request('/api/workspace/works')).data.works.length,0);
 for(const path of ['/api/conversations/'+id,'/api/conversations/'+id+'/events','/api/conversations/'+id+'/attachments/'+attachment.id,'/api/executions/'+e2])assert.equal((await f.request(path)).res.status,404,path);
 assert.equal((await manage(f,'conversation',id,'restore')).res.status,200);assert.deepEqual(f.service.snapshot(id).conversation.executionIds,[e2]);
 assert.equal((await manage(f,'execution',e1,'restore')).res.status,200);assert.equal(f.service.snapshot(id).conversation.executionIds.length,2);
 assert.deepEqual(f.runtime.read(e1),original);assert.equal((await f.service.attachments.readOriginal(id,attachment.id)).toString(),'original bytes');
});
test('management is idempotent for both execution kinds without erasing stored events',async t=>{
 const f=await conversationApp(t),old=f.app.swarm.create({mode:'local',count:1,capacity:2});f.app.swarm.control(old,'pause');await waitStops(f);
 const payload={clientId:'management-delete-one'},path=`/api/workspace/items/run/${old.id}/delete`,head=old.seq;
 const first=await f.request(path,payload);assert.equal(first.res.status,200);assert.deepEqual((await f.request(path,payload)).data,first.data);
 assert.equal((await f.request('/api/runs')).data.length,0);assert.equal((await f.request('/api/runs/'+old.id)).res.status,404);
 assert.ok((await f.request('/api/workspace/trash')).data.items.some(i=>i.kind==='run'&&i.id===old.id));
 assert.equal(f.app.swarm.store.events(old.id).length,head);assert.equal((await f.request(`/api/workspace/items/run/${old.id}/restore`,{...payload,deletionId:first.data.deletionId})).res.status,409);
 assert.equal((await manage(f,'run',old.id,'restore')).res.status,200);assert.equal((await f.request('/api/runs/'+old.id)).res.status,200);
});

test('a full coordinator restart preserves display titles, trash, receipts and original history',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const id=(await f.create()).conversation.id,e=await createWork(f,id);
 const old=f.app.swarm.create({mode:'local',count:1,capacity:2});f.app.swarm.control(old,'pause');await waitStops(f);
 await manage(f,'conversation',id,'rename',{title:'重启后保留的标题'});
 await manage(f,'execution',e,'delete');
 const payload={clientId:'restart-delete-old'},first=await manage(f,'run',old.id,'delete',payload),events=f.app.swarm.store.events(old.id);
 await f.app.close();
 const reopened=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{capability:()=>({ready:false,model:'fixture',profile:'fixture'})}});
 try{
  await reopened.ready;const c=reopened.coordinator,w=c.workspace;
  assert.equal(c.conversations.list()[0].title,'重启后保留的标题');assert.deepEqual(c.conversations.snapshot(id).conversation.executionIds,[]);
  assert.deepEqual(w.manage('run',old.id,'delete',payload),first.data);assert.deepEqual(w.trash().map(i=>i.id).sort(),[e,old.id].sort());
  assert.deepEqual(c.legacy.store.events(old.id),events);assert.equal(c.core.read(e).execution.id,e);
  w.manage('execution',e,'restore',{clientId:crypto.randomUUID(),deletionId:w.entry('execution',e).deletionId});assert.deepEqual(c.conversations.snapshot(id).conversation.executionIds,[e]);
 }finally{await reopened.close();}
});
test('running, queued, upload and uncertain execution state cannot be hidden by delete',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const c=await f.create(),id=c.conversation.id;
 const e=(await command(f,'execution.start',{conversationId:id,goal:'running work',inputs:[],acceptance:{verifierId:'human'}})).result.executionId;
 assert.equal((await manage(f,'execution',e,'delete')).res.status,409);assert.equal((await manage(f,'conversation',id,'delete')).res.status,409);
 await command(f,'control.pause',{executionId:e,target:{kind:'execution',id:e}});await Promise.all(f.runtime.pendingControls||[]);
 f.service.persistence.mutate(id,'fixture.queued',s=>s.uploads.push({id:'upload-fixture',state:'uploading'}));
 assert.equal((await manage(f,'conversation',id,'delete')).res.status,409);
 f.service.persistence.mutate(id,'fixture.upload_done',s=>s.uploads[0].state='failed');
 f.runtime.update(e,{kind:'fixture.unknown'},s=>{s.tasks[0].status='unknown';});
 assert.equal((await manage(f,'execution',e,'delete')).res.status,409);assert.equal((await f.request('/api/workspace/trash')).data.items.length,0);
});

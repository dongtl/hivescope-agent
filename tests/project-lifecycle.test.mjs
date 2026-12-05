import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {projectApp} from './helpers/project-app.mjs';
const createProject=async f=>(await f.request('/api/projects',{clientId:crypto.randomUUID(),title:'Lifecycle project'})).data.id;
const createChat=async(f,projectId)=>(await f.request('/api/conversations',{clientId:crypto.randomUUID(),projectId})).data.conversation.id;
const manage=(f,id,action,extra={})=>f.request('/api/projects/'+id+'/'+action,{clientId:crypto.randomUUID(),projectVersion:f.app.coordinator.projects.raw(id).version,...extra});
const workspace=(f,id,action,extra={})=>f.request('/api/workspace/items/conversation/'+id+'/'+action,{clientId:crypto.randomUUID(),...extra});

test('a deleted project with chats survives cold startup and can still be restored',async t=>{
 const f=await projectApp(t),id=await createProject(f),c=await createChat(f,id),deleted=await manage(f,id,'delete');assert.equal(deleted.res.status,200);await f.app.close();
 const code="import {createApp} from './server/main.mjs';const app=createApp({dataDir:process.argv[1],harness:false});await app.ready;const p=app.coordinator.projects;const tombstone=p.raw(process.argv[2]);if(!tombstone.deletedAt||p.projectFor('conversation',process.argv[3])!==tombstone.id)throw Error('Lost membership');p.lifecycle.manage(tombstone.id,'restore',{clientId:'cold-start-project-restore',deletionId:tombstone.deletionId});if(!p.get(tombstone.id))throw Error('Not restored');await app.close();";
 const result=spawnSync(process.execPath,['--input-type=module','-e',code,f.dataDir,id,c],{encoding:'utf8',windowsHide:true,timeout:20000});assert.equal(result.status,0,result.stderr);
});
test('project deletion and restore hide children without resurrecting independently deleted conversations',async t=>{
 const f=await projectApp(t),id=await createProject(f),a=await createChat(f,id),b=await createChat(f,id),removed=await workspace(f,a,'delete');assert.equal(removed.res.status,200);
 const deleted=await manage(f,id,'delete');assert.equal(deleted.res.status,200);assert.ok(deleted.data.deletionId);assert.equal((await f.request('/api/conversations/'+b)).res.status,404);assert.equal((await f.request('/api/projects')).data.projects.some(p=>p.id===id),false);
 assert.equal((await manage(f,id,'restore',{deletionId:deleted.data.deletionId})).res.status,200);assert.equal((await f.request('/api/conversations/'+a)).res.status,404);assert.equal((await f.request('/api/conversations/'+b)).res.status,200);
 assert.equal((await manage(f,id,'restore',{deletionId:deleted.data.deletionId})).data.code,'RECORD_CHANGED');
});
test('active uploads, native turns, pending team replies and uncertain effects prevent project archive/delete',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const id=await createProject(f),c=await createChat(f,id),p=f.app.coordinator.projects;
 for(const activity of ['upload','message','effect']){
  f.service.persistence.mutate(c,'fixture.busy',s=>{if(activity==='upload')s.uploads.push({id:'active-upload',state:'uploading'});if(activity==='message')s.messages.push({id:'active-message',role:'assistant',status:'unknown',text:'Unknown result'});if(activity==='effect')s.toolReceipts.push({id:'unknown-effect',receipt:{state:'unknown',tool:'terminal.run'}});});
  assert.equal((await manage(f,id,'delete')).res.status,409);assert.equal((await manage(f,id,'archive')).res.status,409);
  f.service.persistence.mutate(c,'fixture.quiet',s=>{s.uploads=[];s.messages=[];s.toolReceipts=[];});
 }
 const team=p.teams.register(id,{clientId:'lifecycle-idle-team',name:'Review'});p.channels.send(id,{clientId:'lifecycle-pending-reply',conversationId:c,teamId:team.id,text:'Please respond'});assert.equal((await manage(f,id,'delete')).res.status,409);
});
test('archived projects remain readable but admit no new turns, conversations or team replies',async t=>{
 const f=await projectApp(t),id=await createProject(f),c=await createChat(f,id);assert.equal((await manage(f,id,'archive')).res.status,200);assert.equal((await f.request('/api/projects/'+id+'/overview')).res.status,200);
 assert.equal((await f.request('/api/conversations',{clientId:'archived-new-conversation',projectId:id})).data.code,'PROJECT_ARCHIVED');await assert.rejects(f.service.sendMessage(c,{clientId:'archived-native-message',text:'Do not start a model'}),{code:'PROJECT_ARCHIVED'});
 assert.equal(f.sessions.length,0);assert.equal((await manage(f,id,'unarchive')).res.status,200);await f.service.sendMessage(c,{clientId:'restored-native-message',text:'Ordinary chat'});await f.service.whenIdle(c);assert.equal(f.seen.length,1);
 assert.equal((await manage(f,'project_personal','delete')).data.code,'DEFAULT_PROJECT_REQUIRED');
});
test('source deletion atomically withdraws grants and derived model contexts, and rollback leaves all visible',async t=>{
 const f=await projectApp(t),p=f.app.coordinator.projects,a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,attachment=await f.service.uploadAttachment(a,{clientId:'delete-source-upload',name:'source.txt',stream:Readable.from(['private evidence'])}),ref={kind:'attachment',id:attachment.id,version:1,digest:attachment.digest},material=p.materials.share('project_personal',{clientId:'delete-source-share',conversationId:a,ref});
 await f.service.sendMessage(b,{clientId:'consumer-source-context',text:'Read the shared evidence'});await f.service.whenIdle(b);const old=f.service.persistence.load(b).conversation.master.activationId;
 p.db.exec("CREATE TRIGGER reject_source_delete BEFORE INSERT ON workspace_commands WHEN NEW.clientId='delete-source-rollback' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;");
 const failed=await f.request('/api/workspace/items/conversation/'+a+'/delete',{clientId:'delete-source-rollback'});assert.ok(failed.res.status>=400);assert.equal(p.materials.get('project_personal',material.id).status,'active');assert.equal((await f.request('/api/conversations/'+a)).res.status,200);
 assert.equal((await workspace(f,a,'delete')).res.status,200);assert.equal(p.materials.get('project_personal',material.id).status,'revoked');assert.ok(p.state('project_personal').contexts.filter(c=>c.conversationId===b).every(c=>c.status==='revoked'));
 await f.service.sendMessage(b,{clientId:'after-source-deletion',text:'Continue independently'});await f.service.whenIdle(b);assert.notEqual(f.service.persistence.load(b).conversation.master.activationId,old);assert.equal(f.seen.at(-1).sources.length,0);
});
test('public project snapshots omit internal contexts, intent payloads and hidden-message restrictions',async t=>{
 const f=await projectApp(t),c=(await f.create()).conversation.id;await f.service.sendMessage(c,{clientId:'public-snapshot-context',text:'Hello'});await f.service.whenIdle(c);const overview=(await f.request('/api/projects/project_personal/overview')).data;
 for(const key of ['contexts','restrictions','intents','links','members','bindings'])assert.equal(Object.hasOwn(overview,key),false,key);
});
test('project deletion waits for original-directory writes and durable uncertain apply journals',async t=>{
 const f=await projectApp(t),id=await createProject(f),c=await createChat(f,id),local=f.service.local;
 local.operations.set(c+':fixture-write',{controller:new AbortController(),promise:Promise.resolve(),writesOriginal:true});assert.equal((await manage(f,id,'delete')).res.status,409);local.operations.clear();
 local.applier.unresolved.set('uncertain-apply',{id:'uncertain-apply',conversationId:c,connectionId:'connection-fixture',status:'needs_reconciliation'});assert.equal((await manage(f,id,'delete')).res.status,409);assert.ok((await f.app.coordinator.projects.pending(id)).items.some(i=>i.id==='uncertain-apply'&&i.kind==='writeback'));local.applier.unresolved.clear();assert.equal((await manage(f,id,'delete')).res.status,200);
});

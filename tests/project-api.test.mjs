import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationApp } from './helpers/conversation-app.mjs';

test('project discovery and reading an empty workspace never start a model or conversation', async t => {
  const f = await conversationApp(t);
  const {res,data} = await f.request('/api/projects');
  assert.equal(res.status,200);
  assert.equal(data.defaultProjectId,'project_personal');
  assert.deepEqual(data.projects.map(p=>p.id),['project_personal']);
  const overview=await f.request('/api/projects/project_personal/overview');
  assert.equal(overview.res.status,200);
  assert.deepEqual(overview.data.conversations,[]);
  assert.deepEqual(overview.data.works,[]);
  assert.equal(f.repository.list('conversation').length,0);
  assert.equal(f.seen.length,0);
  assert.equal(f.sessions.length,0);
});

test('a conversation is linked to exactly its selected project and project lists stay scoped', async t=>{
  const f=await conversationApp(t);
  const {data:project,res}=await f.request('/api/projects',{clientId:'project-alpha-001',title:'Alpha',locale:'en'});
  assert.equal(res.status,201);
  const first=(await f.request('/api/conversations',{clientId:'chat-alpha-001',projectId:project.id,locale:'en'})).data;
  const second=await f.create('chat-personal-001');
  assert.equal(first.conversation.projectId,project.id);
  assert.equal(second.conversation.projectId,'project_personal');
  const alpha=(await f.request('/api/projects/'+project.id+'/overview')).data;
  const personal=(await f.request('/api/projects/project_personal/overview')).data;
  assert.deepEqual(alpha.conversations.map(c=>c.id),[first.conversation.id]);
  assert.deepEqual(personal.conversations.map(c=>c.id),[second.conversation.id]);
  const scoped=(await f.request('/api/conversations?projectId='+project.id)).data;
  assert.deepEqual(scoped.map(c=>c.id),[first.conversation.id]);
  const denied=await f.request('/api/conversations',{clientId:'chat-unknown-001',projectId:'project_missing'});
  assert.equal(denied.res.status,404);
  assert.equal(f.repository.list('conversation').length,2);
});

test('project create retries return one receipt and a reused identity cannot create a different project',async t=>{
  const f=await conversationApp(t);
  const input={clientId:'project-create-once',title:'Repeated'};
  const first=await f.request('/api/projects',input),again=await f.request('/api/projects',input);
  assert.equal(first.res.status,201);
  assert.equal(again.data.id,first.data.id);
  assert.equal((await f.request('/api/projects')).data.projects.length,2);
  assert.equal((await f.request('/api/projects',{...input,title:'Other'})).res.status,409);
  assert.equal((await f.request('/api/projects',{clientId:'project-empty-title',title:'  '})).res.status,400);
});

test('project work lookup rejects a foreign execution and does not change its owning conversation',async t=>{
  const f=await conversationApp(t);
  const project=(await f.request('/api/projects',{clientId:'project-foreign-001',title:'Separate'})).data;
  assert.ok(project.id);
  const c=await f.create('chat-owned-work-001');
  const receipt=await f.runtime.command({commandId:'start-owned-work-001',actor:{kind:'human',id:'local-user',scopeId:'fixture'},kind:'execution.start',payload:{conversationId:c.conversation.id,goal:'Inspect sources',inputs:[],acceptance:{verifierId:'human'}}});
  const id=receipt.result.executionId;
  assert.equal((await f.request('/api/projects/'+project.id+'/works/'+id)).res.status,403);
  const own=await f.request('/api/projects/project_personal/works/'+id);
  assert.equal(own.res.status,200);
  assert.equal(own.data.execution.conversationId,c.conversation.id);
  assert.equal((await f.request('/api/projects/'+project.id+'/overview')).data.works.length,0);
});

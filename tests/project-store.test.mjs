import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationApp } from './helpers/conversation-app.mjs';

test('a feed write failure rolls back conversation, membership, source events and command receipt together',async t=>{
  const f=await conversationApp(t),db=f.app.coordinator.store.db;
  assert.ok(f.app.coordinator.projects,'project service is composed before accepting requests');
  const count=table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
  const before=Object.fromEntries(['core_entities','core_events','core_commands','project_feed'].map(table=>[table,count(table)]));
  db.exec("CREATE TEMP TRIGGER fail_project_feed BEFORE INSERT ON project_feed BEGIN SELECT RAISE(ABORT,'fixture index failure'); END");
  const failed=await f.request('/api/conversations',{clientId:'project-index-rollback'});
  assert.ok(failed.res.status>=400);
  for(const [table,n]of Object.entries(before))assert.equal(count(table),n,table+' must roll back');
  assert.equal(f.repository.list('conversation').length,0);
  db.exec('DROP TRIGGER fail_project_feed');
  assert.equal((await f.request('/api/conversations',{clientId:'project-index-rollback'})).res.status,201);
  assert.equal(f.repository.list('conversation').length,1);
});

test('project feed has unique source events and filtered pagination accepts noncontiguous cursors',async t=>{
  const f=await conversationApp(t);
  assert.ok(f.app.coordinator.projects);
  const a=await f.create('feed-chat-alpha-001'),b=await f.create('feed-chat-beta-001');
  for(const [i,c]of [a,b,a,b].entries())await f.runtime.command({commandId:'feed-message-'+i,actor:{kind:'human',id:'local-user',scopeId:'fixture'},kind:'message.append',payload:{conversationId:c.conversation.id,text:'fixture '+i}});
  const path='/api/projects/project_personal/activities?limit=2&conversationId='+a.conversation.id;
  const page=(await f.request(path)).data;
  assert.equal(page.events.length,2);
  assert.ok(page.events.every(e=>e.conversationId===a.conversation.id));
  assert.ok(page.events[0].feedSeq<page.events[1].feedSeq);
  const next=(await f.request(path+'&after='+page.nextCursor)).data;
  assert.ok(next.events.every(e=>e.feedSeq>page.nextCursor));
  const all=(await f.request('/api/projects/project_personal/activities?limit=2000')).data.events;
  assert.equal(new Set(all.map(e=>e.originStreamId+':'+e.originSeq)).size,all.length);
  assert.equal((await f.request('/api/projects/project_personal/activities?after=-1')).res.status,400);
  assert.equal((await f.request('/api/projects/project_personal/activities?limit=2001')).res.status,400);
});

test('project feed redacts native checkpoints and sensitive tool arguments',async t=>{
  const f=await conversationApp(t);
  assert.ok(f.app.coordinator.projects);
  const c=await f.create('feed-private-data-001');
  f.service.persistence.mutate(c.conversation.id,'conversation.activity',(_s,emit)=>emit('conversation.activity',{activity:{kind:'tool.started',data:{tool:'file.read',state:'started',arguments:{privateFixture:'do-not-project-this'},text:'not-public'}}}));
  f.service.persistence.mutate(c.conversation.id,'conversation.checkpointed',(s,emit)=>{s.conversation.master.sessionRef={nativeSessionId:'fixture-private-checkpoint'};emit('conversation.checkpointed',{nativeSessionId:'fixture-private-checkpoint'});});
  const body=JSON.stringify((await f.request('/api/projects/project_personal/activities?limit=2000')).data);
  assert.ok(body.includes('file.read'));
  assert.ok(!body.includes('do-not-project-this'));
  assert.ok(!body.includes('fixture-private-checkpoint'));
});

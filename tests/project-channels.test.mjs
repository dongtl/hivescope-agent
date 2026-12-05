import test from 'node:test';
import assert from 'node:assert/strict';
import { projectApp, projectWorker, until } from './helpers/project-app.mjs';
import { createApp } from '../server/main.mjs';

async function setup(f,name='Review',suffix='one'){
  const conversationId=(await f.create()).conversation.id;
  const r=await f.request('/api/projects/project_personal/teams',{clientId:'channel-team-'+suffix,name,description:'Scoped project discussion'});assert.equal(r.res.status,201);return {conversationId,teamId:r.data.id};
}
const path=teamId=>'/api/projects/project_personal/teams/'+teamId+'/messages';
async function reply(f,teamId,messageId){return until(async()=>{const r=await f.request(path(teamId));return r.data.messages?.find(m=>m.replyTo===messageId&&m.sender.kind==='agent');},'project team reply');}

test('an idle project team answers ordinary chat once without a pre-existing business task',async t=>{
  const f=await projectApp(t),{conversationId,teamId}=await setup(f),input={clientId:'idle-team-message-once',conversationId,text:'Discuss the main risks before any implementation.',locale:'en'};
  const sent=await f.request(path(teamId),input);assert.equal(sent.res.status,201);
  const answer=await reply(f,teamId,sent.data.messageId);assert.ok(answer.text.includes('Perspective:'));
  assert.equal((await f.request(path(teamId),input)).data.messageId,sent.data.messageId);
  const channel=(await f.request(path(teamId))).data;
  assert.equal(channel.messages.filter(m=>m.replyTo===sent.data.messageId).length,1);
  const works=f.repository.list('execution');assert.equal(works.length,1);assert.equal(works[0].mode,'discussion');
  assert.equal(works[0].conversationId,conversationId);assert.equal(f.runtime.read(works[0].id).artifacts.length,0);
});

test('project channel history stays with its recipient and foreign project sends are rejected before dispatch',async t=>{
  const records=[];
  const f=await projectApp(t,{worker:async({value,invoke})=>{if(value.context.projectChannelRecord){const r=await invoke('file.read',{path:value.context.projectChannelRecord.path,offset:0,length:65536});assert.equal(r.state,'succeeded');records.push({goal:value.task.goal,text:r.resultSummary.content});}return 'Scoped reply.';}});
  const a=await setup(f,'Alpha','alpha'),b=await setup(f,'Beta','beta');
  const first=await f.request(path(a.teamId),{clientId:'channel-private-alpha',conversationId:a.conversationId,text:'private-alpha-marker'});await reply(f,a.teamId,first.data.messageId);
  const second=await f.request(path(b.teamId),{clientId:'channel-private-beta',conversationId:b.conversationId,text:'private-beta-marker'});await reply(f,b.teamId,second.data.messageId);
  assert.ok(records.length>=2);assert.ok(records.filter(r=>r.goal.includes('private-beta-marker')).every(r=>!r.text.includes('private-alpha-marker')));
  const other=(await f.request('/api/projects',{clientId:'channel-other-project',title:'Other'})).data;
  const refused=await f.request('/api/projects/'+other.id+'/teams/'+a.teamId+'/messages',{clientId:'channel-cross-project',conversationId:a.conversationId,text:'wrong scope'});assert.equal(refused.res.status,403);
});

test('a failed readonly team reply can be retried after confirmed stopping without duplicating the user message',async t=>{
  let first=true;
  const f=await projectApp(t,{worker:()=>{if(first){first=false;throw Object.assign(Error('fixture failure'),{code:'FIXTURE_MODEL_FAILED'});}return 'Recovered team response.';}}),{conversationId,teamId}=await setup(f,'Recovery','retry');
  const sent=await f.request(path(teamId),{clientId:'channel-retry-source',conversationId,text:'Please discuss this question.'});assert.equal(sent.res.status,201);
  await until(async()=>{const messages=(await f.request(path(teamId))).data.messages;return messages.find(m=>m.id===sent.data.messageId&&m.replyState==='failed');},'failed team reply');
  assert.equal((await f.request(path(teamId)+'/'+sent.data.messageId+'/retry',{clientId:'channel-retry-action'})).res.status,202);
  assert.equal((await reply(f,teamId,sent.data.messageId)).text,'Recovered team response.');
  const messages=(await f.request(path(teamId))).data.messages;assert.equal(messages.filter(m=>m.sender.kind==='human').length,1);assert.equal(messages.filter(m=>m.replyTo===sent.data.messageId).length,1);
});

test('private team-channel copies remain visible to the owner without entering the main assistant native history',async t=>{
  let mainRecord='';
  const f=await projectApp(t,{respond:async({value,invoke})=>{const receipt=await invoke('file.read',{path:value.conversationRecord.path,offset:0,length:65536});mainRecord=receipt.resultSummary.content;return 'Separate main discussion.';}}),{conversationId,teamId}=await setup(f,'Private review','private-main');
  const sent=await f.request(path(teamId),{clientId:'channel-private-main',conversationId,text:'private-channel-only-fixture'});assert.equal(sent.res.status,201);await reply(f,teamId,sent.data.messageId);
  await f.service.sendMessage(conversationId,{clientId:'unrelated-main-input',text:'Let us discuss a separate topic.'});await f.service.whenIdle(conversationId);
  assert.ok(!mainRecord.includes('private-channel-only-fixture'));
  assert.ok(!JSON.stringify(f.seen.at(-1)).includes('private-channel-only-fixture'));
  assert.ok(f.service.snapshot(conversationId).messages.some(m=>m.text==='private-channel-only-fixture'));
});

test('a committed channel message survives restart before dispatch and receives exactly one reply',async t=>{
  const f=await projectApp(t),{conversationId,teamId}=await setup(f,'Durable team','restart');
  await f.runtime.executor.close();
  const input={clientId:'channel-before-restart',conversationId,text:'Resume this discussion after restart.'},sent=await f.request(path(teamId),input);assert.equal(sent.res.status,201);assert.equal(f.repository.list('execution').length,0);
  await f.app.close();
  const restarted=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{adapterFactory:projectWorker(),capability:()=>({ready:true,model:'fixture',profile:'fixture'})},coreOptions:{adapterFactory:projectWorker()}});
  try{
    await restarted.ready;const p=restarted.coordinator.projects;
    await until(()=>p.channels.messages('project_personal',teamId).messages.find(m=>m.replyTo===sent.data.messageId),'reply after cold restart');
    assert.equal(p.channels.send('project_personal',{...input,teamId}).messageId,sent.data.messageId);
    assert.equal(p.channels.messages('project_personal',teamId).messages.filter(m=>m.replyTo===sent.data.messageId).length,1);
    assert.equal(restarted.coordinator.core.repository.list('execution').length,1);
  }finally{await restarted.close();}
});

test('public discussions cannot inject private channel or trigger identities before dispatch',async t=>{
 const f=await projectApp(t),{conversationId,teamId}=await setup(f,'Private','inject');await f.runtime.executor.close();const p=f.app.coordinator.projects;
 for(const fields of [{channelId:p.channels.channelId('project_personal',teamId),originChannelMessageId:'missing-private-boundary'},{triggerMessageId:'foreign-or-invented-message'}]){
  const r=await f.request('/api/projects/project_personal/discussions',{clientId:crypto.randomUUID(),conversationId,question:'Do not expose another channel',...fields});assert.equal(r.res.status,403);
 }
 assert.equal(f.repository.list('execution').length,0);assert.throws(()=>p.channels.record('project_personal',p.channels.channelId('project_personal',teamId),'missing-private-boundary'),{code:'SCOPE_DENIED'});
});

test('withdrawn facts cannot re-enter a later team activation through its private transcript',async t=>{
 const marker='WITHDRAWN-TEAM-FACT-MARKER';const f=await projectApp(t,{worker:({value})=>value.context.projectContext.facts.some(f=>f.text===marker)?marker:'No withdrawn fact supplied'}),{conversationId,teamId}=await setup(f,'Fact consumer','withdraw'),p=f.app.coordinator.projects;
 const fact=p.facts.propose('project_personal',{clientId:'channel-fact-propose',conversationId,text:marker});p.facts.confirm('project_personal',{clientId:'channel-fact-confirm',factId:fact.id,factVersion:1});const first=p.channels.send('project_personal',{clientId:'channel-fact-original',conversationId,teamId,text:'Use the current project convention'});assert.equal((await reply(f,teamId,first.messageId)).text,marker);
 const next=p.channels.send('project_personal',{clientId:'channel-fact-next-turn',conversationId,teamId,text:'Continue using only current context'}),reader=p.channels.reader('project_personal',next.channelId,next.messageId);assert.ok(reader.read({path:reader.record.path}).content.includes(marker));
 await p.facts.withdraw('project_personal',{clientId:'channel-fact-withdraw',factId:fact.id,factVersion:1});
 assert.ok(!reader.read({path:reader.record.path}).content.includes(marker));assert.ok(!p.channels.record('project_personal',next.channelId,next.messageId).text.includes(marker));assert.ok(p.channels.messages('project_personal',teamId).messages.some(m=>m.text===marker),'human history remains intact');
 const original=p.channels.messages('project_personal',teamId).messages.find(m=>m.id===first.messageId),snapshot=f.runtime.read(original.executionId),agent=snapshot.agents[0];assert.ok(!JSON.stringify(f.runtime.contextFor({kind:'agent',id:agent.id,scopeId:agent.scopeId,activationId:agent.activationId},snapshot.execution.id).messages).includes(marker));await reply(f,teamId,next.messageId);
});

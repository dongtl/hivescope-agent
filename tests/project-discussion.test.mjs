import test from 'node:test';
import assert from 'node:assert/strict';
import { projectApp, until } from './helpers/project-app.mjs';

async function discuss(f,conversationId,extra={},clientId='discussion-'+crypto.randomUUID()){
  const result=await f.request('/api/projects/project_personal/discussions',{clientId,conversationId,question:'Assess this approach from useful independent perspectives',...extra});assert.equal(result.res.status,201);return result.data.executionId;
}
async function completed(f,id){try{return await until(()=>{const s=f.runtime.read(id);return s.execution.status==='completed'&&s;},'discussion completion');}catch(error){const s=f.runtime.read(id);error.message+=' '+JSON.stringify({tasks:s.tasks.map(({id,purpose,status,reason,dependencyIds})=>({id,purpose,status,reason,dependencyIds})),tools:s.toolReceipts.map(({tool,state,resultSummary})=>({tool,state,resultSummary})),executorError:f.runtime.executor.lastError?.code});throw error;}}

test('discussion has real participant replies and a summary without requiring a file-delivery contract',async t=>{
  const f=await projectApp(t),conversationId=(await f.create()).conversation.id,id=await discuss(f,conversationId),s=await completed(f,id);
  assert.equal(s.execution.mode,'discussion');
  const participants=s.tasks.filter(task=>task.purpose==='discussion');assert.ok(participants.length>=2);
  assert.ok(participants.every(task=>task.status==='done'&&task.completionReceipt?.verifiedBy==='native-discussion-response'));
  assert.ok(s.messages.filter(m=>m.sender.kind==='agent').length>=3);
  assert.ok(s.tasks.some(task=>task.purpose==='discussion_summary'&&task.status==='done'));
  assert.deepEqual(s.artifacts,[]);assert.deepEqual(s.candidates,[]);
  const overview=(await f.request('/api/projects/project_personal/overview')).data;
  assert.equal(overview.works.find(w=>w.id===id).mode,'discussion');
  const roster=(await f.request('/api/projects/project_personal/teams')).data;
  assert.ok(roster.length>=3);assert.ok(roster.every(team=>team.runningCount===0));
});

test('discussion participants cannot write, run commands, publish or delegate a broader scope',async t=>{
  const denied=[];let f;
  f=await projectApp(t,{worker:async({value,invoke,session})=>{
    if(value.task.purpose==='discussion'){
      for(const [tool,args]of [['file.write',{path:'candidate/forbidden.txt',content:'not allowed'}],['terminal.run',{command:'echo forbidden'}],['hive.submitCandidate',{paths:[]}],['hive.delegate',{kind:'team',parentId:value.context.team.id,name:'Escalation',inputs:[]}]]){const r=await invoke(tool,args);assert.equal(r.state,'failed');assert.equal(r.resultSummary.error.code,'SCOPE_DENIED');denied.push(tool);}
      const agent=f.runtime.read(value.context.execution.id).agents.find(a=>a.activationId===session.activationId);
      await assert.rejects(f.runtime.command({commandId:'direct-delegation-'+crypto.randomUUID(),actor:{kind:'agent',id:agent.id,scopeId:agent.scopeId,activationId:agent.activationId},kind:'team.create',payload:{executionId:value.context.execution.id,parentId:agent.teamId,name:'Bypass',inputs:[]}}),{code:'SCOPE_DENIED'});
    }return 'Read-only perspective.';
  }});
  const id=await discuss(f,(await f.create()).conversation.id);const s=await completed(f,id);
  assert.equal(denied.length,8);assert.ok(!s.teams.some(t=>t.name==='Bypass'||t.name==='Escalation'));
  assert.ok(s.scopes.every(scope=>!scope.toolIds.includes('file.write')&&!scope.toolIds.includes('terminal.run')));
});

test('the coordinator can add an independent perspective while every delegated discussion stays read-only',async t=>{
  let delegated=false;
  const f=await projectApp(t,{worker:async({value,invoke})=>{
    if(value.task.purpose==='discussion_summary'&&!delegated){delegated=true;const team=await invoke('hive.delegate',{kind:'team',parentId:value.context.team.id,name:'Additional perspective',inputs:[]});assert.equal(team.state,'succeeded');const task=await invoke('hive.delegate',{kind:'task',teamId:team.resultSummary.result.teamId,title:'Independent follow-up',goal:'Evaluate the unresolved assumption',dependencyIds:[],inputs:[],acceptance:{kind:'conversation'},capabilities:['file.read'],writeHints:[]});assert.equal(task.state,'succeeded');return 'Awaiting the additional perspective.';}return 'Recorded perspective and synthesis.';
  }});
  const s=await completed(f,await discuss(f,(await f.create()).conversation.id));
  assert.equal(s.tasks.filter(t=>t.purpose==='discussion').length,3);
  assert.ok(s.tasks.filter(t=>t.purpose==='discussion').every(t=>t.status==='done'));
  assert.equal(s.artifacts.length,0);
});

test('logical teams persist across activities but native scopes and runtime identities remain isolated',async t=>{
  const f=await projectApp(t),conversationId=(await f.create()).conversation.id;
  const registered=await f.request('/api/projects/project_personal/teams',{clientId:'register-review-team',name:'Review',description:'Independent review'});assert.equal(registered.res.status,201);
  const projectTeamId=registered.data.id;
  const first=await completed(f,await discuss(f,conversationId,{participants:[{projectTeamId}]}));
  const second=await completed(f,await discuss(f,conversationId,{participants:[{projectTeamId}]}));
  const a=first.teams.find(t=>t.projectTeamId===projectTeamId),b=second.teams.find(t=>t.projectTeamId===projectTeamId);
  assert.ok(a&&b);assert.notEqual(a.id,b.id);assert.notEqual(a.scopeId,b.scopeId);
  const roster=(await f.request('/api/projects/project_personal/teams')).data;
  assert.equal(roster.filter(team=>team.id===projectTeamId).length,1);
  assert.equal(roster.find(team=>team.id===projectTeamId).runningCount,0);
  const sameName=await f.request('/api/projects/project_personal/teams',{clientId:'register-another-review',name:'Review',description:'Separate identity'});
  assert.notEqual(sameName.data.id,projectTeamId);
  const other=(await f.request('/api/projects',{clientId:'discussion-other-project',title:'Other'})).data;
  const otherChat=(await f.request('/api/conversations',{clientId:'discussion-other-chat',projectId:other.id})).data;
  const rejected=await f.request('/api/projects/'+other.id+'/discussions',{clientId:'foreign-team-discussion',conversationId:otherChat.conversation.id,question:'Wrong project',participants:[{projectTeamId}]});assert.equal(rejected.res.status,403);
});

test('the main assistant starts a scoped discussion through its native tool without creating business delivery work',async t=>{
  const f=await projectApp(t,{respond:async({invoke})=>{const receipt=await invoke('hive.startDiscussion',{question:'Discuss before implementing.',participants:[{name:'First perspective',role:'Assess the approach'},{name:'Second perspective',role:'Challenge assumptions'}]});assert.equal(receipt.state,'succeeded');return 'Discussion registered.';}}),conversationId=(await f.create()).conversation.id;
  await f.service.sendMessage(conversationId,{clientId:'native-discussion-input',text:'Ask the swarm to discuss this, read-only.'});await f.service.whenIdle(conversationId);
  const ids=f.service.snapshot(conversationId).conversation.executionIds;assert.equal(ids.length,1);
  const s=await completed(f,ids[0]);assert.equal(s.execution.mode,'discussion');assert.equal(s.artifacts.length,0);
  const visible=await f.request('/api/executions/'+ids[0]);assert.equal(visible.data.execution.mode,'discussion');
});

test('main assistant can discover reusable project identities without receiving private channel transcripts',async t=>{
  const f=await projectApp(t),conversationId=(await f.create()).conversation.id;
  const registered=(await f.request('/api/projects/project_personal/teams',{clientId:'discover-project-team',name:'Reusable reviewer',description:'Review assumptions'})).data;
  await f.service.sendMessage(conversationId,{clientId:'discover-team-input',text:'Which project teams can join this discussion?'});await f.service.whenIdle(conversationId);
  assert.ok(f.seen.at(-1).projectContext.teams?.some(team=>team.id===registered.id&&team.name==='Reusable reviewer'));
});

test('a failed participant remains visible and the discussion API reports a partial outcome after synthesis',async t=>{
  let failed=false;
  const f=await projectApp(t,{worker:({value})=>{if(value.task.purpose==='discussion'&&!failed){failed=true;throw Object.assign(Error('fixture participant failure'),{code:'FIXTURE_PARTICIPANT_FAILED'});}return 'Summary of available evidence, including the missing perspective.';}});
  const id=await discuss(f,(await f.create()).conversation.id),s=await completed(f,id);
  assert.ok(s.tasks.some(t=>t.purpose==='discussion'&&t.status==='blocked'));
  assert.equal(s.execution.discussion.outcome,'partial');
  assert.equal((await f.request('/api/executions/'+id)).data.execution.discussion?.outcome,'partial');
  assert.equal((await f.request('/api/projects/project_personal/overview')).data.works.find(w=>w.id===id).outcome,'partial');
});

test('retrying a failed participant reopens and versions its completed partial synthesis',async t=>{
 let failed=false,summaries=0;const f=await projectApp(t,{worker:({value})=>{if(value.task.purpose==='discussion'&&!failed){failed=true;throw Object.assign(Error('First participant failed'),{code:'FIXTURE_FAILED'});}return value.task.purpose==='discussion_summary'?'Synthesis '+(++summaries):'Recovered real perspective';}}),c=(await f.create()).conversation.id,id=await discuss(f,c),first=await completed(f,id),primary=first.tasks.find(t=>t.id===first.execution.discussion.primaryTaskId),child=first.tasks.find(t=>t.status==='blocked'&&t.purpose==='discussion');assert.ok(child);assert.equal(first.execution.discussion.outcome,'partial');
 assert.equal((await f.request('/api/executions/'+id+'/discussion/retry',{clientId:'retry-partial-participant',taskId:child.id})).res.status,202);
 const reopened=f.runtime.read(id).tasks.find(t=>t.id===primary.id);assert.notEqual(reopened.status,'done');assert.ok(reopened.taskVersion>primary.taskVersion);
 const final=await completed(f,id);assert.equal(final.execution.discussion.outcome,'complete');assert.equal(summaries,2);assert.notEqual(final.tasks.find(t=>t.id===primary.id).completionReceipt.messageId,primary.completionReceipt.messageId);const copies=f.service.snapshot(c).messages.filter(m=>m.discussionSummary);assert.equal(copies.length,2);assert.equal(copies[1].supersedesMessageId,copies[0].id);
});

test('coordinator delegation can explicitly reuse a project team instead of silently registering a new identity',async t=>{
  let projectTeamId,added=false;
  const f=await projectApp(t,{worker:async({value,invoke})=>{if(value.task.purpose==='discussion_summary'&&!added){added=true;const receipt=await invoke('hive.delegate',{kind:'team',parentId:value.context.team.id,projectTeamId,name:'Reused perspective',inputs:[]});assert.equal(receipt.state,'succeeded');const task=await invoke('hive.delegate',{kind:'task',teamId:receipt.resultSummary.result.teamId,title:'Reuse existing expertise',goal:'Independent follow-up',dependencyIds:[],inputs:[],acceptance:{kind:'conversation'},capabilities:['file.read'],writeHints:[]});assert.equal(task.state,'succeeded');}return 'Discussion reply.';}});
  const conversationId=(await f.create()).conversation.id;projectTeamId=(await f.request('/api/projects/project_personal/teams',{clientId:'reuse-delegation-team',name:'Reusable expertise',description:'Existing role'})).data.id;
  const s=await completed(f,await discuss(f,conversationId));assert.equal(s.teams.find(t=>t.name==='Reused perspective').projectTeamId,projectTeamId);
});

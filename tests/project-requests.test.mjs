import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {projectApp,until} from './helpers/project-app.mjs';
import {createApp} from '../server/main.mjs';
import {projectWorker} from './helpers/project-app.mjs';

async function work(f,projectId='project_personal'){
 const c=(await f.request('/api/conversations',{clientId:crypto.randomUUID(),projectId})).data.conversation.id;
 const id=(await f.runtime.command({commandId:crypto.randomUUID(),actor:{kind:'human',id:'owner',scopeId:'fixture'},kind:'execution.start',payload:{conversationId:c,goal:'Private business objective',inputs:[],acceptance:{kind:'file',path:'result.txt'}}})).result.executionId;
 f.runtime.update(id,{kind:'fixture.park'},s=>{s.execution.status='paused';s.tasks[0].status='waiting_collaboration';});
 const s=f.runtime.read(id),team=s.teams[0],task=s.tasks[0];
 return {c,id,endpoint:{executionId:id,runtimeTeamId:team.id,scopeId:team.scopeId,projectTeamId:team.projectTeamId,taskId:task.id,taskVersion:task.taskVersion,inputDigest:task.inputDigest}};
}
test('cross-work acceptance stays pending until an exact evidence grant atomically wakes the source',async t=>{
 const f=await projectApp(t),p=f.app.coordinator.projects,a=await work(f),b=await work(f);
 const attachment=await f.service.uploadAttachment(a.c,{clientId:'fixture-evidence-upload',name:'evidence.txt',stream:Readable.from(['Only the accepted evidence'])}),ref={kind:'attachment',id:attachment.id,version:1,digest:attachment.digest};
 f.runtime.update(a.id,{kind:'fixture.input'},s=>s.scopes[0].readRefs.push(ref));
 const input={clientId:'fixture-ask',from:a.endpoint,to:b.endpoint,requestKind:'share',message:'Please inspect this evidence',evidenceRefs:[ref],blocking:true};
 const opened=await f.request('/api/projects/project_personal/requests',input);assert.equal(opened.res.status,201);const r=opened.data;
 assert.deepEqual((await f.request('/api/projects/project_personal/requests',input)).data,r);
 let accepted=(await f.request('/api/projects/project_personal/requests/'+r.id+'/respond',{clientId:'fixture-accept',requestVersion:r.requestVersion,outcome:'accepted',message:'Accepted evidence only'})).data;
 assert.equal(accepted.status,'accepted');assert.equal(f.runtime.read(a.id).tasks[0].status,'waiting_collaboration');
 const shared=await f.request('/api/projects/project_personal/requests/'+r.id+'/share',{clientId:'fixture-share',requestVersion:accepted.requestVersion,refs:[ref]});assert.equal(shared.res.status,200);assert.equal(shared.data.status,'fulfilled');
 assert.equal(f.runtime.read(a.id).tasks[0].status,'ready');assert.ok(f.runtime.read(b.id).scopes[0].readRefs.some(r=>r.id===ref.id));
 assert.equal(p.materials.forExecution(b.id,ref).sourceRef.id,ref.id);
 const c=await work(f),forward=p.requests.open('project_personal',{clientId:'forward-exact-evidence',from:b.endpoint,to:c.endpoint,requestKind:'share',message:'Forward only the accepted evidence',evidenceRefs:[ref]});const agreed=p.requests.respond('project_personal',forward.id,{clientId:'accept-forward-evidence',requestVersion:forward.requestVersion,outcome:'accepted'}),forwarded=p.requests.share('project_personal',forward.id,{clientId:'share-forward-evidence',requestVersion:agreed.requestVersion,refs:[ref]});assert.notEqual(forwarded.grants[0].materialId,shared.data.grants[0].materialId);assert.equal(p.materials.forExecution(c.id,ref).sourceRef.id,ref.id);
 const target=f.runtime.read(b.id),task=target.tasks[0],pinned=p.contexts.pin({conversationId:b.c,messageId:task.id,executionId:b.id,taskId:task.id,teamId:b.endpoint.projectTeamId,refs:[ref],revision:task.taskVersion+':'+task.inputDigest});assert.equal(pinned.ref.grantRefs[0]?.materialId,shared.data.grants[0].materialId);p.contexts.assertCurrent(pinned.ref);
 assert.equal(p.materials.catalog('project_personal',{conversationId:(await f.create()).conversation.id}).some(m=>m.sourceRef.id===ref.id),false);
 await p.materials.revoke('project_personal',{clientId:'fixture-revoke',materialId:shared.data.grants[0].materialId});assert.throws(()=>p.materials.forExecution(b.id,ref),{code:'SCOPE_DENIED'});
 assert.throws(()=>p.materials.forExecution(c.id,ref),{code:'SCOPE_DENIED'});
});
test('cross-work stale endpoints, foreign projects and stale request versions cannot mutate either execution',async t=>{
 const f=await projectApp(t),a=await work(f),b=await work(f),project=(await f.request('/api/projects',{clientId:'fixture-other-project',title:'Other'})).data,other=await work(f,project.id);
 const open=extra=>f.request('/api/projects/project_personal/requests',{clientId:crypto.randomUUID(),from:a.endpoint,to:b.endpoint,requestKind:'help',message:'Need a verified result',...extra});
 assert.equal((await open({to:other.endpoint})).res.status,403);
 assert.equal((await open({from:{...a.endpoint,taskVersion:77}})).data.code,'STALE_INPUTS');
 const r=(await open()).data;f.runtime.update(a.id,{kind:'fixture.revise'},s=>s.tasks[0].taskVersion++);
 assert.equal((await f.request('/api/projects/project_personal/requests/'+r.id+'/respond',{clientId:'fixture-stale-response',requestVersion:r.requestVersion,outcome:'accepted'})).data.code,'STALE_INPUTS');
 assert.equal(f.app.coordinator.projects.requests.get('project_personal',r.id).status,'superseded');
});
test('handoff never transfers an active or uncertain lease and cannot weaken the original acceptance',async t=>{
 const f=await projectApp(t),a=await work(f),b=await work(f),p=f.app.coordinator.projects;
 f.runtime.update(a.id,{kind:'fixture.uncertain'},s=>{s.tasks[0].status='unknown';s.tasks[0].nativeStopConfirmed=false;s.tasks[0].leaseId='old-lease';});
 const r=p.requests.open('project_personal',{clientId:'fixture-handoff',from:a.endpoint,to:b.endpoint,requestKind:'handoff',message:'Transfer the work',blocking:true});
 assert.throws(()=>p.requests.respond('project_personal',r.id,{clientId:'fixture-accept-handoff',requestVersion:r.requestVersion,outcome:'accepted'}),{code:'RECONCILE_REQUIRED'});
 assert.equal(f.runtime.read(a.id).tasks[0].leaseId,'old-lease');
});

test('an accepted handoff holds the source across resume and fences helper completion',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const p=f.app.coordinator.projects,a=await work(f),b=await work(f);f.runtime.update(a.id,{kind:'fixture.ready_source'},s=>{s.tasks[0].status='ready';s.tasks[0].nativeStopConfirmed=true;});
 const r=p.requests.open('project_personal',{clientId:'handoff-exclusive-open',from:a.endpoint,to:b.endpoint,requestKind:'handoff',message:'Take over the stopped task',blocking:true}),accepted=p.requests.respond('project_personal',r.id,{clientId:'handoff-exclusive-accept',requestVersion:r.requestVersion,outcome:'accepted'}),source=f.runtime.read(a.id).tasks[0];assert.equal(source.held,true);assert.ok(source.holds.includes('project-handoff:'+r.id));
 await f.runtime.command({commandId:'handoff-source-resume',actor:{kind:'human',id:'owner',scopeId:'fixture'},kind:'control.resume',payload:{executionId:a.id,target:{kind:'task',id:source.id}}});assert.equal(f.runtime.read(a.id).tasks[0].held,true);
 f.runtime.update(a.id,{kind:'fixture.uncertain_source'},s=>{s.tasks[0].leaseId='unexpected-live-lease';s.tasks[0].nativeStopConfirmed=false;});assert.throws(()=>p.requests.fulfill('project_personal',r.id,{clientId:'handoff-uncertain-finish',requestVersion:accepted.requestVersion}),{code:'RECONCILE_REQUIRED'});assert.notEqual(f.runtime.read(a.id).tasks[0].status,'done');
});
test('a receiving team has a fresh read-only coordination activation and actually responds through the native tool',async t=>{
 let responseSeen=false;
 const f=await projectApp(t,{worker:async({value,invoke})=>{
  if(value.task.purpose==='project_coordination'){
   assert.equal(value.context.execution.goal,undefined);assert.deepEqual(value.context.messages,[]);
   const r=value.projectRequest;const result=await invoke('hive.request',{commandKind:'project.respond',requestId:r.id,requestVersion:r.requestVersion,outcome:'accepted',message:'The constraint means the original measurement.'});assert.equal(result.state,'succeeded');responseSeen=true;
  }return 'Recorded response';
 }}),a=await work(f),b=await work(f),p=f.app.coordinator.projects;
 const r=p.requests.open('project_personal',{clientId:'fixture-clarify',from:a.endpoint,to:b.endpoint,requestKind:'clarify',message:'What does this constraint mean?',blocking:true});
 await until(()=>p.requests.get('project_personal',r.id).status==='fulfilled','real request response');assert.ok(responseSeen);
 const s=f.runtime.read(b.id),job=s.tasks.find(t=>t.purpose==='project_coordination');assert.notEqual(job.scopeId,b.endpoint.scopeId);assert.ok(s.scopes.find(s=>s.id===job.scopeId).toolIds.every(id=>!['file.write','terminal.run','hive.delegate','hive.submitCandidate'].includes(id)));
});

test('accepted assistance requires a real verified helper output before it can fulfill the source request',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const p=f.app.coordinator.projects,a=await work(f),b=await work(f);
 const r=p.requests.open('project_personal',{clientId:'verified-help-open',from:a.endpoint,to:b.endpoint,requestKind:'help',message:'Independently calculate the answer',blocking:true});
 const acceptance={verifierId:'fixture-exact-answer'};f.runtime.artifacts.verifiers.register({id:'fixture-exact-answer',version:'1',supports:()=>true,verify:async({readFile})=>({passed:(await readFile('answer.txt')).toString()==='42'})});
 const accepted=p.requests.respond('project_personal',r.id,{clientId:'verified-help-accept',requestVersion:r.requestVersion,outcome:'accepted',taskSpec:{title:'Calculate answer',goal:'Return the independently checked answer',inputs:[],acceptance,capabilities:['file.write'],writeHints:['answer.txt']}});
 assert.equal(accepted.status,'accepted');assert.throws(()=>p.requests.fulfill('project_personal',r.id,{clientId:'premature-help-result',requestVersion:accepted.requestVersion}),{code:'OUTPUT_NOT_VERIFIED'});
 f.runtime.update(b.id,{kind:'fixture.run_helper'},s=>s.execution.status='running');
 const task=f.runtime.read(b.id).tasks.find(t=>t.id===accepted.helperTaskId),agent=f.runtime.read(b.id).agents.find(a=>a.scopeId===task.scopeId&&a.role==='queen'),fence=f.runtime.leaseTask({executionId:b.id,taskId:task.id,agentId:agent.id}),candidateRef=await f.runtime.stageCandidate({fence,baseVersions:{},files:[{path:'answer.txt',content:'42'}]}),verificationRef=await f.runtime.verifyCandidate({candidateRef,acceptance});await f.runtime.submitCandidate({commandId:'publish-verified-help',fence,candidateRef,verificationRef});
 const result=p.requests.fulfill('project_personal',r.id,{clientId:'verified-help-result',requestVersion:accepted.requestVersion});assert.equal(result.status,'fulfilled');assert.equal(result.completionReceipt.verifiedBy,'verified-helper-output');assert.equal(p.materials.forExecution(a.id,result.completionReceipt.refs[0]).executionId,b.id);
});

test('help cannot be accepted without actionable work and accepted evidence can precede helper creation',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const p=f.app.coordinator.projects,a=await work(f),b=await work(f),attachment=await f.service.uploadAttachment(a.c,{clientId:'assistance-input-source',name:'notes.txt',stream:Readable.from(['authorized helper input'])}),ref={kind:'attachment',id:attachment.id,version:1,digest:attachment.digest};f.runtime.update(a.id,{kind:'fixture.grant'},s=>s.scopes[0].readRefs.push(ref));
 const r=p.requests.open('project_personal',{clientId:'assistance-input-request',from:a.endpoint,to:b.endpoint,requestKind:'help',message:'Use this input for verified work',evidenceRefs:[ref],blocking:true});
 assert.throws(()=>p.requests.respond('project_personal',r.id,{clientId:'unactionable-accept',requestVersion:r.requestVersion,outcome:'accepted'}),{code:'INVALID_COMMAND'});
 const accepted=p.requests.respond('project_personal',r.id,{clientId:'actionable-accept',requestVersion:r.requestVersion,outcome:'accepted',taskSpec:{title:'Read input',goal:'Produce an independently checked summary',inputs:[ref],acceptance:{verifierId:'human'},capabilities:['file.read','file.write'],writeHints:['summary.txt']}});assert.equal(accepted.status,'accepted');assert.equal(accepted.helperTaskId,undefined);
 const shared=p.requests.share('project_personal',r.id,{clientId:'assistance-input-share',requestVersion:accepted.requestVersion,refs:[ref]});assert.ok(shared.helperTaskId);assert.equal(shared.status,'accepted');assert.ok(f.runtime.read(b.id).tasks.find(t=>t.id===shared.helperTaskId).inputs.some(x=>x.id===ref.id));
});
test('a two-stream request rolls back its project record, mirrors and coordination job on commit failure',async t=>{
 const f=await projectApp(t),a=await work(f),b=await work(f),p=f.app.coordinator.projects,before=f.runtime.read(b.id).tasks.length;
 p.db.exec("CREATE TRIGGER reject_project_request BEFORE INSERT ON project_feed WHEN json_extract(NEW.body,'$.kind')='project.request_opened' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;");
 assert.throws(()=>p.requests.open('project_personal',{clientId:'atomic-request-failure',from:a.endpoint,to:b.endpoint,requestKind:'help',message:'Test the atomic boundary'}));assert.equal(p.requests.list('project_personal').length,0);assert.equal(f.runtime.read(a.id).requests.length,0);assert.equal(f.runtime.read(b.id).tasks.length,before);
});
test('registered coordination work survives restart and produces one response without redispatching the request',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const a=await work(f),b=await work(f),p=f.app.coordinator.projects,input={clientId:'durable-cross-work-request',from:a.endpoint,to:b.endpoint,requestKind:'clarify',message:'Clarify the recorded constraint'},r=p.requests.open('project_personal',input);await f.app.close();
 let replies=0;const restarted=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{adapterFactory:projectWorker(),capability:()=>({ready:true,model:'fixture'})},coreOptions:{adapterFactory:projectWorker(async({value,invoke})=>{if(value.task.purpose==='project_coordination'){replies++;await invoke('hive.request',{commandKind:'project.respond',requestId:r.id,requestVersion:r.requestVersion,outcome:'accepted',message:'Confirmed explanation'});}return 'Done';})}});
 try{await restarted.ready;const p=restarted.coordinator.projects;await until(()=>p.requests.get('project_personal',r.id).status==='fulfilled','durable coordination reply');assert.equal(p.requests.open('project_personal',input).id,r.id);assert.equal(replies,1);}finally{await restarted.close();}
});
test('safe stopped handoff creates a fresh target task with the exact original contract',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const a=await work(f),b=await work(f),p=f.app.coordinator.projects;
 f.runtime.update(a.id,{kind:'fixture.stopped'},s=>{s.tasks[0].nativeStopConfirmed=true;s.tasks[0].leaseId='retired-source-lease';});const source=f.runtime.read(a.id).tasks[0],r=p.requests.open('project_personal',{clientId:'safe-handoff-open',from:a.endpoint,to:b.endpoint,requestKind:'handoff',message:'Move stopped work',blocking:true}),accepted=p.requests.respond('project_personal',r.id,{clientId:'safe-handoff-accept',requestVersion:r.requestVersion,outcome:'accepted',taskSpec:{acceptance:{kind:'conversation'}}}),target=f.runtime.read(b.id).tasks.find(t=>t.id===accepted.helperTaskId);
 assert.deepEqual(target.acceptance,source.acceptance);assert.notEqual(target.id,source.id);assert.equal(target.leaseId,null);assert.equal(accepted.handoffFence.retiredLeaseId,'retired-source-lease');assert.equal(f.runtime.read(a.id).tasks[0].leaseId,null);assert.equal(f.runtime.read(a.id).tasks[0].status,'paused');assert.equal(f.runtime.read(a.id).tasks[0].held,true);
});
test('a coordination job that makes no typed progress escalates to a visible human decision',async t=>{
 const f=await projectApp(t),a=await work(f),b=await work(f),p=f.app.coordinator.projects,r=p.requests.open('project_personal',{clientId:'bounded-coordination-progress',from:a.endpoint,to:b.endpoint,requestKind:'help',message:'Need a real committed response',blocking:true});await until(()=>p.requests.get('project_personal',r.id).status==='escalated','bounded no-progress escalation',3000);assert.ok((await p.pending('project_personal')).items.some(i=>i.requestId===r.id&&i.kind==='project_request'));assert.equal(f.runtime.read(a.id).tasks[0].status,'waiting_human');
});
test('a fresh accepted request can grant the same source again while the withdrawn grant stays revoked',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const a=await work(f),b=await work(f),p=f.app.coordinator.projects,attachment=await f.service.uploadAttachment(a.c,{clientId:'request-regrant-upload',name:'evidence.txt',stream:Readable.from(['exact evidence'])}),ref={kind:'attachment',id:attachment.id,version:1,digest:attachment.digest};f.runtime.update(a.id,{kind:'fixture.grant'},s=>s.scopes[0].readRefs.push(ref));
 const send=label=>{const r=p.requests.open('project_personal',{clientId:label+'-request',from:a.endpoint,to:{executionId:b.id,runtimeTeamId:b.endpoint.runtimeTeamId},requestKind:'share',message:'Grant this exact version',evidenceRefs:[ref]}),accepted=p.requests.respond('project_personal',r.id,{clientId:label+'-accepted',requestVersion:r.requestVersion,outcome:'accepted'});return p.requests.share('project_personal',r.id,{clientId:label+'-shared',requestVersion:accepted.requestVersion,refs:[ref]});};
 const first=send('first-grant');await p.materials.revoke('project_personal',{clientId:'request-regrant-revoke',materialId:first.grants[0].materialId});const next=send('fresh-grant');assert.notEqual(first.grants[0].materialId,next.grants[0].materialId);assert.equal(p.materials.get('project_personal',first.grants[0].materialId).status,'revoked');assert.equal(p.materials.forExecution(b.id,ref).id,next.grants[0].materialId);
});

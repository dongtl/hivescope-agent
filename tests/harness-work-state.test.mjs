import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startFixture,work} from './helpers/core-runtime.mjs';
import {summarizeWorkActivity} from '../shared/work-activity.mjs';
import {emptyExecutionView} from '../shared/core-projection.mjs';

function failRoot(f){f.runtime.update(f.executionId,{kind:'task.turn_settled'},s=>{s.tasks[0].status='blocked';s.tasks[0].reason='NATIVE_TURN_FAILED';s.tasks[0].nativeStopConfirmed=true;});}

test('all_failed_work_enters_attention_instead_of_running_and_an_explicit_resume_requeues_it',async t=>{
 const f=await startFixture(t);failRoot(f);let s=f.runtime.read(f.executionId);
 assert.equal(s.execution.status,'needs_attention','No model or runnable task remains after the only branch failed');assert.equal(s.execution.reason,'NATIVE_TURN_FAILED');
 const view=emptyExecutionView();view.execution=s.execution;const a=summarizeWorkActivity(view,s);assert.equal(a.phase,'blocked');assert.equal(a.attention,1);
 await f.command('control.resume',{executionId:f.executionId,target:{kind:'execution',id:f.executionId}});s=f.runtime.read(f.executionId);assert.equal(s.execution.status,'running');assert.equal(s.tasks[0].status,'ready');
});

test('one_failed_branch_does_not_stop_an_independent_running_or_ready_branch',async t=>{
 const f=await startFixture(t);await f.command('task.delegate',work(f.executionId,f.queen.teamId,{taskId:'independent'}));failRoot(f);
 assert.equal(f.runtime.read(f.executionId).execution.status,'running');
 f.runtime.update(f.executionId,{kind:'fixture.running'},s=>{s.tasks.find(t=>t.id==='independent').status='running';});
 assert.equal(f.runtime.read(f.executionId).execution.status,'running');
 f.runtime.update(f.executionId,{kind:'task.turn_settled'},s=>{s.tasks.find(t=>t.id==='independent').status='blocked';s.tasks.find(t=>t.id==='independent').reason='PROVIDER_ERROR';});
 assert.equal(f.runtime.read(f.executionId).execution.status,'needs_attention');
});

test('restart_repairs_legacy_running_records_with_only_blocked_tasks_without_replaying_them',async t=>{
 const f=await startFixture(t),s=f.runtime.read(f.executionId),execution={...s.execution,status:'running'};
 f.repository.db.prepare('UPDATE core_entities SET body=? WHERE streamId=? AND kind=? AND id=?').run(JSON.stringify({...s.tasks[0],status:'blocked',reason:'NATIVE_TURN_FAILED',nativeStopConfirmed:true}),'execution:'+f.executionId,'task',s.tasks[0].id);
 f.repository.snapshots.clear();
 await f.runtime.reconcileExecution(f.executionId);
 assert.equal(f.runtime.read(f.executionId).execution.status,'needs_attention');assert.equal(f.runtime.read(f.executionId).tasks[0].status,'blocked');
});

test('a_human_wait_is_not_a_model_call_and_missing_delivery_is_actionable',async t=>{
 const f=await startFixture(t);f.runtime.update(f.executionId,{kind:'fixture.wait'},s=>{s.tasks[0].status='waiting_human';s.tasks[0].reason='Confirm a business rule';});
 let s=f.runtime.read(f.executionId),view=emptyExecutionView();view.execution=s.execution;assert.equal(summarizeWorkActivity(view,s).phase,'waiting_human');
 f.runtime.update(f.executionId,{kind:'task.turn_settled'},s=>{s.tasks[0].status='awaiting_submission';s.tasks[0].reason='native response is not a verified delivery';s.tasks[0].nativeStopConfirmed=true;});
 s=f.runtime.read(f.executionId);assert.equal(s.execution.status,'needs_attention');assert.equal(summarizeWorkActivity(view,s).phase,'blocked');
});


test('ready_work_missing_its_real_tool_grant_cannot_keep_a_failed_execution_running',async t=>{
 const f=await startFixture(t);await f.command('task.delegate',work(f.executionId,f.queen.teamId,{taskId:'ungranted'}));f.runtime.update(f.executionId,{kind:'fixture.grant_withdrawn'},s=>{s.scopes.find(x=>x.id===s.tasks.find(t=>t.id==='ungranted').scopeId).toolIds=[];});failRoot(f);assert.equal(f.runtime.read(f.executionId).execution.status,'needs_attention');
});

test('a_real_pending_collaboration_can_advance_an_independent_branch_after_another_branch_fails',async t=>{
 const f=await startFixture(t),peer=(await f.command('team.create',{executionId:f.executionId,parentId:f.queen.teamId,name:'Peer',inputs:[]})).result;
 await f.command('task.delegate',work(f.executionId,f.queen.teamId,{taskId:'waiting-peer'}));await f.command('collaboration.request',{executionId:f.executionId,fromTeamId:f.queen.teamId,toTeamId:peer.teamId,sourceTaskId:'waiting-peer',requestKind:'clarify',message:'Confirm the shared field contract',blocking:true,evidenceRefs:[]});
 f.runtime.update(f.executionId,{kind:'fixture.waiting_peer'},s=>{s.tasks.find(t=>t.id==='waiting-peer').status='waiting_collaboration';});failRoot(f);assert.equal(f.runtime.read(f.executionId).execution.status,'running','The pending request will create a real coordinator on the next tick');
});


test('a_new_valid_peer_request_recovers_attention_before_the_next_coordinator_tick',async t=>{
 const f=await startFixture(t),peer=(await f.command('team.create',{executionId:f.executionId,parentId:f.queen.teamId,name:'Peer',inputs:[]})).result;
 await f.command('task.delegate',work(f.executionId,f.queen.teamId,{taskId:'waiting-peer'}));f.runtime.update(f.executionId,{kind:'fixture.wait'},s=>{s.tasks.find(t=>t.id==='waiting-peer').status='waiting_collaboration';});failRoot(f);assert.equal(f.runtime.read(f.executionId).execution.status,'needs_attention');
 await f.command('collaboration.request',{executionId:f.executionId,fromTeamId:f.queen.teamId,toTeamId:peer.teamId,sourceTaskId:'waiting-peer',requestKind:'clarify',message:'Confirm the shared field contract',blocking:true,evidenceRefs:[]});assert.equal(f.runtime.read(f.executionId).execution.status,'running');
});


test('resuming_an_already_verified_delivery_keeps_completion_instead_of_phantom_running',async t=>{
 const f=await startFixture(t);f.runtime.update(f.executionId,{kind:'fixture.completed_delivery'},s=>{s.tasks[0].status='done';s.tasks[0].outputVerified=true;s.tasks[0].nativeStopConfirmed=true;s.execution.status='completed';});await f.command('control.pause',{executionId:f.executionId,target:{kind:'execution',id:f.executionId}});await Promise.all(f.runtime.pendingControls||[]);await f.command('control.resume',{executionId:f.executionId,target:{kind:'execution',id:f.executionId}});assert.equal(f.runtime.read(f.executionId).execution.status,'completed');
});
test('recovery_repairs_running_with_all_verified_tasks_done_without_reexecuting_models',async t=>{
 const f=await startFixture(t);f.runtime.update(f.executionId,{kind:'fixture.done'},s=>{s.tasks[0].status='done';s.tasks[0].outputVerified=true;s.tasks[0].nativeStopConfirmed=true;});const old=f.runtime.read(f.executionId).execution;f.repository.db.prepare('UPDATE core_entities SET body=? WHERE streamId=? AND kind=? AND id=?').run(JSON.stringify({...old,status:'running'}),'execution:'+f.executionId,'execution',f.executionId);f.repository.snapshots.clear();await f.runtime.reconcileExecution(f.executionId);assert.equal(f.runtime.read(f.executionId).execution.status,'completed');
});
test('resuming_cancelled_business_does_not_turn_cancelled_tasks_into_running_work',async t=>{
 const f=await startFixture(t);await f.command('control.cancel',{executionId:f.executionId,target:{kind:'execution',id:f.executionId}});await Promise.all(f.runtime.pendingControls||[]);await f.command('control.resume',{executionId:f.executionId,target:{kind:'execution',id:f.executionId}});assert.equal(f.runtime.read(f.executionId).tasks[0].status,'cancelled');assert.equal(f.runtime.read(f.executionId).execution.status,'cancelled');
});

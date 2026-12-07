import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startFixture} from './helpers/core-runtime.mjs';
import {createExecutionHarness} from '../server/harness/execution.mjs';
import {VerifierRegistry} from '../server/verifiers/registry.mjs';
import {ModelGate} from '../server/model-gate.mjs';
import {createResourceGates} from '../server/core/resources.mjs';
import {harnessBoundary} from '../server/harness/configuration.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
import {join} from 'node:path';
async function fixture(t,options={}){
 const f=await startFixture(t),models=new ModelGate(1),gates=createResourceGates({models,processLimit:1});let boundary;
 const harness=createExecutionHarness(f.runtime,{dataDir:f.dataDir,models,gates,verifiers:new VerifierRegistry(),capability:()=>({ready:true,profile:'fixture'}),pollMs:1000000,...options,adapterFactory:args=>{boundary=args;return options.adapter?.(args)||{async checkpoint(s){return s;},async close(){}};}});
 t.after(async()=>{await harness.close();gates.close();models.close();});return {...f,models,gates,harness,get boundary(){return boundary;}};
}
test('embedded_default_exposes_the_same_full_configuration_to_the_adapter_factory',async t=>{
 const f=await fixture(t);assert.equal(f.boundary.config.permissions,true);assert.equal(f.boundary.permissionMode,'embedded');assert.equal(f.boundary.profile,'sdk');assert.equal(typeof f.boundary.modelHost.acquire,'function');
});
test('embedded_conversation_uses_explicit_embedded_permissions_instead_of_web_inference',async t=>{
 let context;const f=await fixture(t,{adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){context={...await permissionHost.context({...session,requestId}),...session,requestId};yield {kind:'message.completed',data:{text:'Actual embedded scoped turn'}};},async checkpoint(s){return s;},async close(){}})});
 await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(context?.preset,'workspace-write');assert.equal(f.runtime.read(f.executionId).tasks[0].status,'awaiting_submission');assert.equal(f.models.counts().active,0);assert.equal(f.gates.processes.counts().active,0);
});
for(const method of ['open','resume'])test('actual_'+method+'_profile_mismatch_fails_before_input_and_releases_admission',async t=>{
 let inputs=0,checkpoints=0;const ref={profile:'sdk-minimal',sdkVersion:'test-v',runtimeVersion:'test-v'};
 const f=await fixture(t,{capability:()=>({ready:true,profile:'sdk',sdkVersion:'test-v',runtimeVersion:'test-v'}),adapter:()=>({async openSession(s){return {...s,...ref};},async resume(s){return {...s,...ref};},async *sendInput(){inputs++;},async checkpoint(s){checkpoints++;return s;},async close(){}})});
 if(method==='resume')f.runtime.update(f.executionId,{kind:'fixture.saved_session'},s=>{s.agents[0].sessionRef={agentId:s.agents[0].id,activationId:s.agents[0].activationId,scopeId:s.agents[0].scopeId,...ref};});
 await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));const s=f.runtime.read(f.executionId);assert.equal(inputs,0);assert.equal(checkpoints,1);assert.equal(s.tasks[0].status,'blocked');assert.equal(s.tasks[0].reason,'CAPABILITY_SESSION_MISMATCH');assert.equal(f.models.counts().active,0);assert.equal(f.gates.processes.counts().active,0);
});

test('legacy_minimal_profile_is_explicit_and_a_full_capability_report_cannot_validate_it',async t=>{
 const f=await fixture(t,{config:{permissions:false},capability:()=>({ready:true,profile:'sdk-minimal'})});assert.equal(f.boundary.profile,'sdk-minimal');assert.equal(f.boundary.config.permissions,false);
 assert.throws(()=>harnessBoundary({config:{permissions:false},capability:()=>({ready:true,profile:'sdk'})}).readiness(),{code:'CAPABILITY_PROFILE_MISMATCH'});
});
for(const outcome of ['allowed-once','rejected','cancelled'])test('embedded_approval_'+outcome+'_is_explicit_durable_and_does_not_depend_on_web_state',async t=>{
 let actual,called=0;const f=await fixture(t,{permissions:{mode:'embedded',provider:{state:()=>({preset:'workspace-write',revision:7}),request:async()=>{called++;return {outcome};}}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId};await permissionHost.applied(c,{verified:true,preset:c.preset,profile:'sdk',workingDirectory:c.workingDirectory});actual=await permissionHost.request(c,{rootSessionId:c.nativeSessionId,requestId:c.requestId,approvalId:'approval-fixture',toolName:'write',arguments:{file_path:'candidate/result.txt'}});yield {kind:'message.completed',data:{text:'Approval received'}};
 },async checkpoint(s){return s;},async close(){}})});
 await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(actual?.outcome,outcome);assert.equal(called,1);const events=f.runtime.read(f.executionId).tasks[0].nativePermissionEvents;assert.equal(events.find(e=>e.verified).revision,7);assert.equal(events.find(e=>e.outcome).outcome,outcome);
});
for(const purpose of ['team_chat','discussion','discussion_summary','project_coordination'])test('embedded_'+purpose+'_cannot_gain_writes_from_a_full_provider',async t=>{
 let actual,context;const f=await fixture(t,{permissions:{mode:'embedded',provider:{state:()=>({preset:'danger-full-access',revision:0}),authorize:async()=>({kind:'allow'}),request:async()=>({outcome:'allowed-once'})}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  context={...await permissionHost.context({...session,requestId}),...session,requestId};actual=await permissionHost.authorize(context,{name:'write',args:{file_path:'candidate/no-write.txt'}});assert.equal((await permissionHost.request(context,{rootSessionId:context.nativeSessionId,requestId:context.requestId,approvalId:'role-approval',toolName:'write',arguments:{file_path:'candidate/no-write.txt'}})).outcome,'rejected');throw Object.assign(Error('Role probe complete'),{code:'FIXTURE_ROLE_STOP'});
 },async checkpoint(s){return s;},async close(){}})});if(purpose==='project_coordination')f.runtime.projects={assertActive:()=>({status:'active'}),materials:{assertExecution(){}},raw:()=>({status:'active'}),channels:{pump(){}},contexts:{assertTask(){},filterExecutionMessages:s=>s.messages,pin:()=>null,executionLineage:()=>[]},projectFor:()=>'fixture-project',requests:{assertTask(){},pump(){},get:()=>({id:'fixture-request'})}};f.runtime.update(f.executionId,{kind:'fixture.role_only'},s=>{s.tasks[0].purpose=purpose;});
 await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(context?.preset,'read-only');assert.equal(actual?.kind,'deny');assert.equal(f.runtime.read(f.executionId).tasks[0].reason,'FIXTURE_ROLE_STOP');
});
for(const change of ['revision','abort','bad-outcome','bad-applied'])test('embedded_permission_'+change+'_cannot_admit_a_late_or_unconfirmed_operation',async t=>{
 let revision=0,checked;const controller=new AbortController();const f=await fixture(t,{permissions:{mode:'embedded',provider:{state:()=>({preset:'workspace-write',revision}),request:async()=>{if(change==='revision')revision++;if(change==='abort')controller.abort();return {outcome:change==='bad-outcome'?'yes':'allowed-once'};}}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId};if(change==='bad-applied')await assert.rejects(permissionHost.applied(c,{verified:false,preset:c.preset,profile:'sdk',workingDirectory:c.workingDirectory}),{code:'PERMISSION_NOT_CONFIRMED'});
  else await assert.rejects(permissionHost.request(c,{rootSessionId:c.nativeSessionId,requestId:c.requestId,approvalId:'stale-approval',toolName:'write',arguments:{file_path:'candidate/out.txt'}},{signal:controller.signal}),change==='revision'?{code:'PERMISSION_CHANGED'}:change==='abort'?{name:'AbortError'}:{code:'INVALID_APPROVAL'});checked=true;yield {kind:'message.completed',data:{text:'No unsafe dispatch'}};
 },async checkpoint(s){return s;},async close(){}})});
 await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(checked,true);assert.equal(f.models.counts().active,0);assert.equal(f.gates.processes.counts().active,0);
});

test('a_missing_conversation_permission_host_blocks_before_native_open',async t=>{
 let opened=0;const f=await fixture(t,{permissions:{mode:'conversation'},adapter:()=>({async openSession(s){opened++;return s;},async checkpoint(s){return s;},async close(){}})});await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(opened,0);assert.equal(f.runtime.read(f.executionId).tasks[0].reason,'PERMISSIONS_NOT_CONNECTED');assert.equal(f.models.counts().active,0);assert.equal(f.gates.processes.counts().active,0);
});
test('embedded_defaults_reject_approvals_cancel_questions_and_do_not_regrant_a_request',async t=>{
 let checked;const f=await fixture(t,{adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId},request={rootSessionId:c.nativeSessionId,requestId,approvalId:'once-only',toolName:'write',arguments:{file_path:'candidate/out.txt'}};assert.equal((await permissionHost.request(c,request)).outcome,'rejected');await assert.rejects(permissionHost.request(c,request),{code:'APPROVAL_RESOLVED'});await assert.rejects(permissionHost.request(c,{...request,rootSessionId:'foreign',approvalId:'foreign'}),{code:'APPROVAL_SCOPE_MISMATCH'});assert.equal((await permissionHost.question(c,{rootSessionId:c.nativeSessionId,requestId,questionId:'default-question',questions:[]})).cancelled,true);checked=true;yield {kind:'message.completed',data:{text:'Defaults inspected'}};
 },async checkpoint(s){return s;},async close(){}})});await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(checked,true);
});
test('an_aborted_wait_releases_without_waiting_for_a_late_embedded_provider',async t=>{
 let checked,release;const f=await fixture(t,{permissions:{mode:'embedded',provider:{request:()=>new Promise(r=>{release=r;})}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId},controller=new AbortController(),promise=permissionHost.request(c,{rootSessionId:c.nativeSessionId,requestId,approvalId:'cancel-wait',toolName:'write',arguments:{file_path:'candidate/out.txt'}},{signal:controller.signal});while(!release)await new Promise(r=>setTimeout(r,1));controller.abort();await assert.rejects(promise,{name:'AbortError'});release({outcome:'allowed-once'});await new Promise(r=>setImmediate(r));checked=true;yield {kind:'message.completed',data:{text:'Wait cancelled'}};
 },async checkpoint(s){return s;},async close(){}})});await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(checked,true);assert.equal(f.models.counts().active,0);assert.ok(!f.runtime.read(f.executionId).tasks[0].nativePermissionEvents.some(e=>e.outcome==='allowed-once'));
});
test('main_chat_checks_its_actual_session_before_sending_input',async t=>{
 let inputs=0;const f=await conversationApp(t,{capability:()=>({ready:true,profile:'sdk'}),adapterFactory:()=>({async openSession(s){return {...s,profile:'sdk-minimal'};},async checkpoint(s){return s;},async close(){},async *sendInput(){inputs++;}})}),id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'main-profile-mismatch',text:'Hello'});await f.service.whenIdle(id);assert.equal(inputs,0);assert.equal(f.service.snapshot(id).messages.find(m=>m.role==='user').error.code,'CAPABILITY_SESSION_MISMATCH');assert.equal(f.app.coordinator.models.counts().active,0);assert.equal(f.app.coordinator.gates.processes.counts().active,0);
});

for(const valid of [true,false])test('embedded_question_preserves_and_validates_original_answer_ids_'+valid,async t=>{
 let checked;const f=await fixture(t,{permissions:{mode:'embedded',provider:{question:async()=>({answers:[{id:valid?'original':'foreign',selected:['One']}]})}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId},question={rootSessionId:c.nativeSessionId,requestId,questionId:'embedded-question',questions:[{id:'original',options:['One','Two']}]};if(valid){assert.equal((await permissionHost.question(c,question)).answers[0].id,'original');await assert.rejects(permissionHost.question(c,question),{code:'APPROVAL_RESOLVED'});}else await assert.rejects(permissionHost.question(c,question),{code:'INVALID_QUESTION_ANSWER'});checked=true;yield {kind:'message.completed',data:{text:'Question inspected'}};
 },async checkpoint(s){return s;},async close(){}})});await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(checked,true);
});

test('embedded_approval_rechecks_the_verified_native_cwd_after_a_worker_enters_candidate',async t=>{
 let result,providerRequests=0,decision;const f=await fixture(t,{permissions:{mode:'embedded',provider:{state:()=>({preset:'read-only',revision:0}),request:async()=>{providerRequests++;return {outcome:'allowed-once'};}}},adapter:({permissionHost})=>({async openSession(s){return {...s,nativeSessionId:'fixture_'+s.activationId};},async *sendInput({session,requestId}){
  const c={...await permissionHost.context({...session,requestId}),...session,requestId},cwd=join(c.workingDirectory,'candidate'),args={file_path:'result.txt',content:'fixture'};decision=await permissionHost.authorize(c,{name:'write',args,cwd});result=await permissionHost.request(c,{rootSessionId:c.nativeSessionId,requestId,approvalId:'candidate-cwd-approval',toolName:'write',arguments:args,cwd});yield {kind:'message.completed',data:{text:'Candidate approval inspected'}};
 },async checkpoint(s){return s;},async close(){}})});await f.harness.start();await Promise.all([...f.harness.executor.active.values()].map(x=>x.promise));assert.equal(decision?.kind,'allow');assert.equal(result?.outcome,'allowed-once');assert.equal(providerRequests,1);
});

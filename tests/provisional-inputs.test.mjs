import test from 'node:test';
import assert from 'node:assert/strict';
import {startFixture,work} from './helpers/core-runtime.mjs';
import {attachArtifacts} from '../server/artifacts/verify.mjs';
import {VerifierRegistry} from '../server/verifiers/registry.mjs';
import {provisionalInputReady} from '../server/core/provisional.mjs';
import {dependencyReady,planDispatch} from '../server/core/scheduler.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
const resources={processes:{limit:16,active:0,queued:0}};
async function setup(t,{stopped=true}={}){
 const f=await startFixture(t),verifiers=new VerifierRegistry().register({id:'fixture-structure',version:'1',supports:()=>true,async verify({readFile,candidate}){return {passed:(await readFile(candidate.files[0].path)).toString().includes('draft')};}});attachArtifacts(f.runtime,{dataDir:f.dataDir,verifiers});
 const producer=f.runtime.read(f.executionId).tasks[0];f.runtime.update(f.executionId,{kind:'fixture.draft_contract'},s=>{s.tasks[0].acceptance={kind:'draft'};});
 const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:producer.id,agentId:f.queen.id}),candidate=await f.runtime.stageCandidate({fence,files:[{path:'draft.md',content:'draft with unverified claims'}]}),verification=await f.runtime.verifyCandidate({candidateRef:candidate,acceptance:{kind:'draft'}});await f.runtime.submitCandidate({commandId:'producer-draft',fence,candidateRef:candidate,verificationRef:verification});
 const stored=f.runtime.read(f.executionId).candidates.find(c=>c.id===candidate.id),ref={kind:'candidate',id:candidate.id+'-file-0',version:1,digest:stored.files[0].digest};
 f.runtime.update(f.executionId,{kind:'fixture.native_settled_and_explicit_grant'},s=>{s.tasks[0].nativeStopConfirmed=stopped;s.agents[0].status='idle';s.scopes[0].readRefs.push(ref);});
 const delegate=async(extra={})=>{const result=await f.command('task.delegate',work(f.executionId,f.queen.teamId,{title:'Prepare a readable draft',inputs:[ref],dependencyIds:[producer.id],provisionalInputs:[ref],acceptance:{kind:'draft'},...extra}));return f.runtime.read(f.executionId).tasks.find(t=>t.id===result.result.taskId);};
 return {...f,producerId:producer.id,candidate,ref,delegate};
}
test('a settled unverified draft feeds an explicitly provisional branch without satisfying verified dependencies',async t=>{
 const f=await setup(t),task=await f.delegate(),s=f.runtime.read(f.executionId);assert.deepEqual(task.provisionalInputs,[f.ref]);assert.equal(provisionalInputReady(s,task,f.ref),true);assert.equal(dependencyReady(task,s.tasks),false);
 assert.equal(planDispatch(s,resources,Date.now()).find(d=>d.workIds.includes(task.id)).resultingChange.dispatch,true);
 const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id});assert.equal(f.runtime.assertFence(f.runtime.read(f.executionId),fence).id,task.id);assert.deepEqual(f.runtime.read(f.executionId).tasks.find(t=>t.id===task.id).inputProducerTaskIds,[f.producerId]);
});
test('candidate inputs do not silently acquire provisional trust',async t=>{
 const f=await setup(t),task=await f.delegate({provisionalInputs:undefined,dependencyIds:[]});assert.equal(provisionalInputReady(f.runtime.read(f.executionId),task,f.ref),false);assert.throws(()=>f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id}),{code:'STALE_INPUTS'});
});
test('a provisional declaration must be a candidate subset of exact granted task inputs',async t=>{
 const f=await setup(t);await assert.rejects(f.delegate({inputs:[],provisionalInputs:[f.ref]}),{code:'INVALID_COMMAND'});await assert.rejects(f.delegate({provisionalInputs:[{...f.ref,kind:'artifact'}]}),{code:'INVALID_COMMAND'});
});
test('a native turn must actually settle before another branch consumes its draft',async t=>{
 const f=await setup(t,{stopped:false}),task=await f.delegate(),s=f.runtime.read(f.executionId);assert.equal(provisionalInputReady(s,task,f.ref),false);assert.equal(planDispatch(s,resources,Date.now()).find(d=>d.workIds.includes(task.id)).resultingChange.dispatch,false);
});
test('unknown effects, revoked scope, changed digests or producer versions invalidate provisional inputs',async t=>{
 const f=await setup(t),task=await f.delegate(),original=f.runtime.read(f.executionId);
 for(const invalidate of [s=>{s.tasks.find(t=>t.id===f.producerId).taskVersion++;},s=>{s.scopes[0].readRefs=[];},s=>{s.candidates[0].files[0].digest='a'.repeat(64);},s=>{s.toolReceipts.push({id:'unknown-effect',requestId:s.tasks[0].attemptId,state:'unknown'});},s=>{s.tasks[0].contextRevoked=true;}]){const s=structuredClone(original);invalidate(s);assert.equal(provisionalInputReady(s,task,f.ref),false);}
});
test('a passing structural check on a provisional consumer remains an unverified draft and cannot publish',async t=>{
 const f=await setup(t),task=await f.delegate({acceptance:{verifierId:'fixture-structure'}}),fence=f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id});
 const candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'continued-draft.md',content:'draft incorporating provisional source'}]}),verificationRef=await f.runtime.verifyCandidate({candidateRef,acceptance:task.acceptance});assert.equal(verificationRef.status,'verified');
 const receipt=await f.runtime.submitCandidate({commandId:'consumer-draft-submit',fence,candidateRef,verificationRef});assert.equal(receipt.result.status,'unverified');assert.equal(receipt.result.reason,'PROVISIONAL_INPUTS');
 const s=f.runtime.read(f.executionId);assert.equal(s.artifacts.length,0);assert.equal(s.tasks.find(t=>t.id===task.id).outputVerified,false);assert.equal(s.verifications.find(v=>v.id===verificationRef.id).result.passed,true);
});
test('revision invalidates the fence of an already running provisional consumer before its next tool effect',async t=>{
 const f=await setup(t),task=await f.delegate(),fence=f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id});f.runtime.update(f.executionId,{kind:'fixture.producer_revised'},s=>{s.tasks.find(t=>t.id===f.producerId).taskVersion++;});assert.throws(()=>f.runtime.assertFence(f.runtime.read(f.executionId),fence),{code:'STALE_INPUTS'});
});
test('revising a producer also controls a consumer linked only through its provisional source',async t=>{
 const f=await setup(t),task=await f.delegate({dependencyIds:[]});f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id});
 const result=await f.command('execution.revise',{executionId:f.executionId,taskIds:[f.producerId],goal:'Re-check the original draft'});await Promise.all([...(f.runtime.pendingControls||[])]);assert.ok(result.result.affectedTaskIds.includes(task.id));assert.equal(f.runtime.read(f.executionId).tasks.find(t=>t.id===task.id).held,true);
});
test('the actual chat start path preserves an explicit readable-draft contract instead of adding human approval',async t=>{
 const f=await conversationApp(t,{respond:async({invoke})=>{await invoke('hive.startExecution',{goal:'Produce a readable intermediate draft',acceptance:{kind:'draft'}});return 'Draft work registered';}}),conversationId=(await f.create()).conversation.id;await f.service.sendMessage(conversationId,{clientId:'draft-through-main',text:'Please prepare an unverified draft first'});await f.service.whenIdle(conversationId);
 const execution=f.repository.list('execution')[0];assert.equal(f.runtime.read(execution.id).tasks[0].acceptance.kind,'draft');assert.notEqual(f.runtime.read(execution.id).tasks[0].acceptance.verifierId,'human');
});
test('a verified publication does not add duplicate provisional grants or get advertised as a readable draft',async t=>{
 const f=await startFixture(t),verifiers=new VerifierRegistry().register({id:'published-proof',version:'1',supports:()=>true,async verify(){return {passed:true};}});attachArtifacts(f.runtime,{dataDir:f.dataDir,verifiers});f.runtime.update(f.executionId,{kind:'fixture.verified_contract'},s=>{s.tasks[0].acceptance={verifierId:'published-proof'};});const task=f.runtime.read(f.executionId).tasks[0],fence=f.runtime.leaseTask({executionId:f.executionId,taskId:task.id,agentId:f.queen.id}),candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'checked.txt',content:'Actual accepted output'}]}),verificationRef=await f.runtime.verifyCandidate({candidateRef,acceptance:task.acceptance});await f.runtime.submitCandidate({commandId:'publish-no-provisional-duplication',fence,candidateRef,verificationRef});f.runtime.update(f.executionId,{kind:'fixture.native_settled'},s=>{s.tasks[0].nativeStopConfirmed=true;s.agents[0].status='idle';});assert.equal(f.runtime.read(f.executionId).scopes[0].readRefs.filter(ref=>ref.kind==='candidate').length,0);assert.deepEqual(f.runtime.contextFor(f.actor(f.queen),f.executionId).drafts,[]);
});

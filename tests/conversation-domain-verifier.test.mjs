import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {conversationApp} from './helpers/conversation-app.mjs';
import {artifactPath} from '../server/artifacts/store.mjs';
const actor={kind:'human',id:'local-user',scopeId:'domain-acceptance-fixture'};
async function fixture(t){
 let acceptance,executionId;const checked=[],normalized=[];
 const f=await conversationApp(t,{respond:async({value,invoke})=>{
  if(value.message.text==='start custom'){const receipt=await invoke('hive.startExecution',{goal:'Deliver a domain result',attachmentIds:value.message.attachmentIds,acceptance},'domain-start');assert.equal(receipt.state,'succeeded',JSON.stringify(receipt.resultSummary));executionId=receipt.resultSummary.executionId;return 'Work registered';}
  if(value.message.text==='revise custom'){const receipt=await invoke('hive.revise',{executionId,goal:'Apply revised domain parameters',acceptance},'domain-revise');assert.equal(receipt.state,'succeeded',JSON.stringify(receipt.resultSummary));return 'Work revised';}
  return 'Discuss';
 }});await f.runtime.executor.close();
 const conversationId=(await f.create()).conversation.id,file=await f.service.uploadAttachment(conversationId,{clientId:'domain-source',name:'reference.txt',stream:Readable.from(['7'])}),ref=f.service.attachments.resolve(conversationId,[file.id])[0];
 f.service.verifiers.register({id:'domain-check',version:'1',conversationSpec:{kind:'domain-check',description:'Check a scaled value against an immutable reference',example:{verifierId:'domain-check',referenceRef:ref,outputPath:'report.json',factor:2}},
  normalizeAcceptance(value,{resolveInput}){normalized.push(value);if(!Number.isInteger(value.factor))throw Object.assign(Error('Invalid domain factor'),{code:'INVALID_ACCEPTANCE'});return {...value,verifierId:'domain-check',referenceRef:resolveInput(value.referenceRef),outputPath:artifactPath(value.outputPath)};},
  materialRefs:value=>[value.referenceRef],supports:(_candidate,value)=>value.verifierId==='domain-check',
  async verify({acceptance,readFile}){checked.push(acceptance);const source=Number((await f.service.attachments.blobs.read(acceptance.referenceRef.digest)).toString()),output=JSON.parse((await readFile(acceptance.outputPath)).toString());return {passed:output.value===source*acceptance.factor};}
 });
 return {...f,conversationId,ref,checked,normalized,setAcceptance:value=>acceptance=value,getExecution:()=>executionId};
}
test('chat_start_and_revision_preserve_a_registered_domain_contract_and_run_its_actual_verifier',async t=>{
 const f=await fixture(t),base={verifierId:'domain-check',referenceRef:f.ref,workspaceRef:f.ref,outputPath:'report.json',factor:2,description:'Independent domain check'};f.setAcceptance(base);
 await f.service.sendMessage(f.conversationId,{clientId:'custom-chat-start',text:'start custom',attachmentIds:[f.ref.id]});await f.service.whenIdle(f.conversationId);
 const executionId=f.getExecution();assert.ok(executionId);assert.ok(f.seen[0].verificationOptions.some(option=>option.verifierId==='domain-check'));let snapshot=f.runtime.read(executionId);assert.equal(snapshot.tasks[0].acceptance.verifierId,'domain-check');assert.equal(snapshot.tasks[0].acceptance.factor,2);assert.deepEqual(snapshot.tasks[0].acceptance.referenceRef,f.ref);
 f.setAcceptance({...base,factor:3});await f.service.sendMessage(f.conversationId,{clientId:'custom-chat-revise',text:'revise custom',executionId,attachmentIds:[]});await f.service.whenIdle(f.conversationId);await Promise.all(f.runtime.pendingControls||[]);snapshot=f.runtime.read(executionId);assert.equal(snapshot.tasks[0].acceptance.factor,3);assert.ok(f.normalized.length>=2);
 const task=snapshot.tasks[0],fence=f.runtime.leaseTask({executionId,taskId:task.id,agentId:snapshot.agents[0].id}),candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'report.json',content:'{"value":21}'}]}),verification=await f.runtime.verifyCandidate({candidateRef,acceptance:task.acceptance});assert.equal(verification.status,'verified');assert.equal(f.checked.length,1);assert.equal(f.checked[0].factor,3);const published=await f.runtime.submitCandidate({commandId:'domain-publication',fence,candidateRef,verificationRef:verification});assert.equal(published.result.status,'published');assert.equal(f.runtime.read(executionId).tasks[0].outputVerified,true);
});
for(const value of [{verifierId:'missing-domain'},{kind:'missing-domain'},{verifierId:'csv-summary',kind:'node-tests'},{verifierId:'domain-check',kind:'csv-summary'}])test('explicit_unknown_or_conflicting_acceptance_is_rejected_'+JSON.stringify(value),async t=>{
 const f=await fixture(t);assert.throws(()=>f.service.acceptance(f.conversationId,{...value,column:'n',sourceRef:f.ref,referenceRef:f.ref,factor:2,outputPath:'report.json'},[f.ref]),e=>['UNKNOWN_VERIFIER','ACCEPTANCE_CONFLICT'].includes(e.code));
});
test('registered_domain_refs_are_exact_pinned_inputs_and_cannot_be_rebased',async t=>{
 const f=await fixture(t);for(const referenceRef of [{...f.ref,digest:'f'.repeat(64)},{...f.ref,version:f.ref.version+1},{...f.ref,id:'foreign-source'}])assert.throws(()=>f.service.acceptance(f.conversationId,{verifierId:'domain-check',referenceRef,factor:2,outputPath:'report.json'},[f.ref]),{code:'SCOPE_DENIED'});
});
test('core_only_verifiers_remain_usable_without_being_silently_selected_from_chat',async t=>{
 const f=await fixture(t);f.service.verifiers.register({id:'core-only-check',version:'1',supports:()=>true,verify:async()=>({passed:true})});assert.ok(f.service.verifiers.get('core-only-check'));assert.throws(()=>f.service.acceptance(f.conversationId,{verifierId:'core-only-check'},[]),{code:'VERIFIER_NOT_CHAT_SELECTABLE'});
});
test('normalizer_cannot_change_contract_kind_or_hide_invalid_source_arguments',async t=>{
 const f=await fixture(t),definition=f.service.verifiers.get('domain-check');f.service.verifiers.register({...definition,normalizeAcceptance:()=>({verifierId:'domain-check',kind:'draft',referenceRef:f.ref,factor:2,outputPath:'report.json'})});
 assert.throws(()=>f.service.acceptance(f.conversationId,{verifierId:'domain-check'},[f.ref]),{code:'INVALID_ACCEPTANCE'});
});
test('missing_domain_source_argument_returns_a_scope_error',async t=>{const f=await fixture(t);assert.throws(()=>f.service.acceptance(f.conversationId,{verifierId:'domain-check',factor:2,outputPath:'report.json'},[f.ref]),{code:'SCOPE_DENIED'});
});
test('chat_extension_fingerprints_include_normalization_and_material_reference_contracts',async t=>{
 const f=await fixture(t),definition=f.service.verifiers.get('domain-check'),before=await f.service.verifiers.fingerprint('domain-check');f.service.verifiers.register({...definition,normalizeAcceptance:value=>({...value,verifierId:'domain-check',factor:99})});assert.notEqual(await f.service.verifiers.fingerprint('domain-check'),before);
 const normalized=await f.service.verifiers.fingerprint('domain-check');f.service.verifiers.register({...f.service.verifiers.get('domain-check'),materialRefs:()=>[]});assert.notEqual(await f.service.verifiers.fingerprint('domain-check'),normalized);
});
for(const mode of ['async','non-json','different-id'])test('invalid_registered_normalization_is_explicitly_rejected_'+mode,async t=>{
 const f=await fixture(t),definition=f.service.verifiers.get('domain-check');f.service.verifiers.register({...definition,normalizeAcceptance:mode==='async'?async()=>({verifierId:'domain-check',referenceRef:f.ref}):mode==='non-json'?()=>({verifierId:'domain-check',referenceRef:f.ref,factor:Infinity}):()=>({verifierId:'human'})});assert.throws(()=>f.service.acceptance(f.conversationId,{verifierId:'domain-check'},[f.ref]),{code:'INVALID_ACCEPTANCE'});
});

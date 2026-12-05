import test from 'node:test';
import assert from 'node:assert/strict';
import {projectApp,until} from './helpers/project-app.mjs';
import {scopedPolicyDigest} from '../server/harness/capability.mjs';
test('main assistant proposes a durable decision once and cannot approve its own proposal',async t=>{
 const receipts=[];const f=await projectApp(t,{respond:async({invoke})=>{for(const id of ['first-decision-call','repeated-decision-call'])receipts.push(await invoke('hive.proposeDecision',{text:'Use original source page numbers.',evidenceMaterialIds:[],confirmed:true},id));return 'The decision is proposed for human confirmation.';}}),c=(await f.create()).conversation.id;
 await f.service.sendMessage(c,{clientId:'native-decision-input',text:'Propose this convention for future chats'});await f.service.whenIdle(c);assert.ok(receipts.every(r=>r.state==='succeeded'));const p=f.app.coordinator.projects,facts=p.facts.list('project_personal');assert.equal(facts.length,1);assert.equal(facts[0].status,'proposed');assert.equal(receipts[0].resultSummary.factId,receipts[1].resultSummary.factId);assert.ok((await p.pending('project_personal')).items.some(i=>i.kind==='decision'&&i.id===facts[0].id));assert.equal(f.seen[0].projectContext.facts.length,0);assert.throws(()=>p.facts.confirm('project_personal',{clientId:'self-confirm-blocked',factId:facts[0].id,factVersion:1},{kind:'agent',id:'model'}),{code:'SCOPE_DENIED'});
});
test('a discussion coordinator can propose its conclusion without turning it into a verified business delivery',async t=>{
 let proposed=false;const f=await projectApp(t,{worker:async({value,invoke})=>{if(value.task.purpose==='discussion_summary'&&!proposed){proposed=true;const r=await invoke('hive.request',{commandKind:'project.proposeDecision',text:'A convention derived from recorded perspectives',evidenceMaterialIds:[]});assert.equal(r.state,'succeeded');}return 'A recorded discussion response.';}}),c=(await f.create()).conversation.id,id=(await f.app.coordinator.projects.startDiscussion('project_personal',{clientId:'decision-discussion-start',conversationId:c,question:'Agree on a reusable convention'})).executionId;
 await until(()=>f.runtime.read(id).execution.status==='completed','discussion proposal');assert.equal(f.app.coordinator.projects.facts.list('project_personal')[0].status,'proposed');assert.equal(f.runtime.read(id).artifacts.length,0);
});
test('the capability policy digest covers tool definitions as well as the native plugin patch',()=>{
 assert.notEqual(scopedPolicyDigest({toolDefinitions:{probe:{schemaVersion:1}}}),scopedPolicyDigest({toolDefinitions:{probe:{schemaVersion:2}}}));
});

test('a superseding decision cannot confirm against an already replaced version',async t=>{
 const f=await projectApp(t),conversationId=(await f.create()).conversation.id,p=f.app.coordinator.projects.facts;
 const first=p.propose('project_personal',{clientId:'fact-original-convention',conversationId,text:'Original convention'});p.confirm('project_personal',{clientId:'fact-confirm-original',factId:first.id,factVersion:1});
 const a=p.propose('project_personal',{clientId:'fact-first-revision',conversationId,text:'First revision',supersedesFactId:first.id}),b=p.propose('project_personal',{clientId:'fact-competing-revision',conversationId,text:'Competing revision',supersedesFactId:first.id});
 p.confirm('project_personal',{clientId:'fact-confirm-revision',factId:a.id,factVersion:2});
 assert.throws(()=>p.confirm('project_personal',{clientId:'fact-confirm-stale-revision',factId:b.id,factVersion:2}),{code:'VERSION_CONFLICT'});
});

test('human withdrawal fences known fact contexts while preserving the historical decision',async t=>{
 const f=await projectApp(t),conversationId=(await f.create()).conversation.id,p=f.app.coordinator.projects;
 const fact=p.facts.propose('project_personal',{clientId:'fact-withdraw-proposal',conversationId,text:'Withdraw this convention'});p.facts.confirm('project_personal',{clientId:'fact-withdraw-confirm',factId:fact.id,factVersion:1});
 await f.service.sendMessage(conversationId,{clientId:'fact-consumer-message',text:'Read the convention'});await f.service.whenIdle(conversationId);
 const pinned=p.state('project_personal').contexts.find(c=>c.factRefs.some(r=>r.id===fact.id));assert.ok(pinned);
 await p.facts.withdraw('project_personal',{clientId:'fact-withdraw-action',factId:fact.id,factVersion:1});
 assert.equal(p.facts.confirmed('project_personal').length,0);assert.equal(p.facts.list('project_personal').find(f=>f.id===fact.id).status,'withdrawn');assert.throws(()=>p.contexts.assertCurrent(pinned),{code:'CONTEXT_REVOKED'});
});

test('native evidence-free proposals and their consumers inherit the actual producing context',async t=>{
 const f=await projectApp(t,{respond:async({value,invoke})=>{if(value.message.text==='derive a new convention'){const r=await invoke('hive.proposeDecision',{text:'Derived convention without explicit evidence',evidenceMaterialIds:[]});assert.equal(r.state,'succeeded');}return 'Recorded';}}),p=f.app.coordinator.projects,c=(await f.create()).conversation.id,parent=p.facts.propose('project_personal',{clientId:'lineage-parent-propose',conversationId:c,text:'Parent source convention'});p.facts.confirm('project_personal',{clientId:'lineage-parent-confirm',factId:parent.id,factVersion:1});
 await f.service.sendMessage(c,{clientId:'lineage-derived-message',text:'derive a new convention'});await f.service.whenIdle(c);const derived=p.facts.list('project_personal').find(f=>f.id!==parent.id);p.facts.confirm('project_personal',{clientId:'lineage-derived-confirm',factId:derived.id,factVersion:1});const other=(await f.create()).conversation.id;await f.service.sendMessage(other,{clientId:'lineage-consumer-message',text:'Use the derived convention'});await f.service.whenIdle(other);
 await p.facts.withdraw('project_personal',{clientId:'lineage-parent-withdraw',factId:parent.id,factVersion:1});assert.equal(p.facts.list('project_personal').find(f=>f.id===derived.id).status,'invalidated');assert.ok(p.state('project_personal').contexts.filter(x=>x.conversationId===other).every(x=>x.status==='revoked'));assert.throws(()=>p.facts.confirm('project_personal',{clientId:'lineage-no-reconfirmation',factId:derived.id,factVersion:1}),{code:'VERSION_CONFLICT'});
});

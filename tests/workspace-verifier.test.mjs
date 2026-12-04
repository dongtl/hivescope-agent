import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { conversationApp } from './helpers/conversation-app.mjs';

test('uploaded code is checked by original tests and candidate cannot replace its checker', async t => {
  const f = await conversationApp(t, { respond: async ({ value, invoke }) => {
    const tests = value.attachments.filter(a => a.name.endsWith('.test.cjs')).map(a => a.id);
    const receipt = await invoke('hive.startExecution', { goal: '修复 double 并通过上传测试', attachmentIds: value.message.attachmentIds, acceptance: { kind: 'node-tests', testAttachmentIds: tests, description: '原始 double 测试通过' } });
    assert.equal(receipt.state, 'succeeded'); return '工作已登记';
  } });
  const c = await f.create(), conversationId = c.conversation.id;
  const files = [];
  for (const [name, content] of [['module.cjs', 'exports.double = n => n - 1;'], ['module.test.cjs', "const assert=require('node:assert/strict'); const {double}=require('./module.cjs'); assert.equal(process.env.DEEPSEEK_API_KEY, undefined); assert.equal(double(21),42);"]]) files.push(await f.service.uploadAttachment(conversationId, { clientId: 'upload-' + name.replaceAll('.', '-'), name, stream: Readable.from([content]) }));
  await f.service.sendMessage(conversationId, { clientId: 'repair-code', text: 'repair', attachmentIds: files.map(a => a.id) }); await f.service.whenIdle(conversationId);
  const executionId = f.service.snapshot(conversationId).conversation.executionIds[0]; assert.ok(executionId);
  await f.runtime.executor.close();
  f.runtime.update(executionId, { kind: 'fixture.manual_attempt' }, s => { s.tasks[0].status = 'ready'; s.tasks[0].held = false; s.agents[0].status = 'idle'; });
  const task = f.runtime.read(executionId).tasks[0], agent = f.runtime.read(executionId).agents[0];
  assert.equal(task.acceptance.verifierId, 'workspace-tests');
  const fence = f.runtime.leaseTask({ executionId, taskId: task.id, agentId: agent.id });
  const stage = files => f.runtime.stageCandidate({ fence, files });
  const bad = await stage([{ path: 'module.cjs', content: 'exports.double = n => 1;' }, { path: 'module.test.cjs', content: '/* fake passing test */' }]);
  const badCheck = await f.runtime.verifyCandidate({ candidateRef: bad, acceptance: task.acceptance });
  assert.equal(badCheck.status, 'rejected');
  assert.equal(f.runtime.read(executionId).verifications.find(v => v.id === badCheck.id).result.error, 'CHECKER_TAMPERED');
  const good = await stage([{ path: 'module.cjs', content: 'exports.double = n => n * 2;' }]);
  const goodCheck = await f.runtime.verifyCandidate({ candidateRef: good, acceptance: task.acceptance });
  assert.equal(goodCheck.status, 'verified');
  const published = await f.runtime.submitCandidate({ commandId: 'publish-repair', fence, candidateRef: good, verificationRef: goodCheck });
  assert.equal(published.result.status, 'published');
  assert.equal((await f.service.attachments.readOriginal(conversationId, files[0].id)).toString(), 'exports.double = n => n - 1;');
});

test('workspace checker cannot read undeclared test material as a verifier oracle', async t => {
  const f = await conversationApp(t), c = await f.create(), conversationId = c.conversation.id;
  const secretTest = await f.service.uploadAttachment(conversationId, { clientId: 'private-checker', name: 'private.test.cjs', stream: Readable.from(['throw Error("private checker");']) });
  const actor = { kind: 'human', id: 'local-user', scopeId: 'test' };
  const executionId = (await f.runtime.command({ commandId: 'start-scope-test', actor, kind: 'execution.start', payload: { conversationId, goal: 'no checker grant', inputs: [], acceptance: { verifierId: 'workspace-tests', testRefs: [{ kind: 'attachment', id: secretTest.id, version: 1, digest: secretTest.digest }] } } })).result.executionId;
  await f.runtime.executor.close(); const task = f.runtime.read(executionId).tasks[0], agent = f.runtime.read(executionId).agents[0];
  f.runtime.update(executionId, { kind: 'fixture.ready' }, s => { s.tasks[0].status = 'ready'; s.tasks[0].held = false; s.agents[0].status = 'idle'; });
  const fence = f.runtime.leaseTask({ executionId, taskId: task.id, agentId: agent.id });
  const candidateRef = await f.runtime.stageCandidate({ fence, files: [{ path: 'module.cjs', content: 'exports.x=1;' }] });
  await assert.rejects(f.runtime.verifyCandidate({ candidateRef, acceptance: task.acceptance }), { code: 'SCOPE_DENIED' });
});

test('parent verification uses returned child code over the immutable original baseline while pinning original tests', async t => {
 const f=await conversationApp(t,{respond:async({value,invoke})=>{await invoke('hive.startExecution',{goal:'repair and explain',attachmentIds:value.message.attachmentIds,acceptance:{kind:'node-tests',testAttachmentIds:value.attachments.filter(a=>a.name.endsWith('.test.cjs')).map(a=>a.id)}});return '已登记';}}),c=await f.create(),conversationId=c.conversation.id;
 const files=[];for(const[name,content]of[['math.cjs','exports.x=1;'],['math.test.cjs',"require('node:assert/strict').equal(require('./math.cjs').x,2);"]])files.push(await f.service.uploadAttachment(conversationId,{clientId:'parent-'+name.replaceAll('.','-'),name,stream:Readable.from([content])}));
 await f.service.sendMessage(conversationId,{clientId:'parent-returned',text:'repair',attachmentIds:files.map(a=>a.id)});await f.service.whenIdle(conversationId);await f.runtime.executor.close();
 const executionId=f.service.snapshot(conversationId).conversation.executionIds[0];f.runtime.update(executionId,{kind:'fixture.ready'},s=>{s.tasks[0].status='ready';s.tasks[0].held=false;s.agents[0].status='idle';});
 const root=f.runtime.read(executionId).tasks[0],queen=f.runtime.read(executionId).agents[0];f.runtime.leaseTask({executionId,taskId:root.id,agentId:queen.id});
 const actor={kind:'agent',id:queen.id,scopeId:queen.scopeId,activationId:queen.activationId};
 const team=(await f.runtime.command({commandId:'child-team',actor,kind:'team.create',payload:{executionId,parentId:queen.teamId,name:'独立修复',inputs:root.inputs}})).result;
 const child=(await f.runtime.command({commandId:'child-work',actor,kind:'task.delegate',payload:{executionId,teamId:team.teamId,title:'修复 math',goal:'x=2',inputs:root.inputs,acceptance:root.acceptance,dependencyIds:[],capabilities:['file.read','file.write'],writeHints:[]}})).result;
 const fence=f.runtime.leaseTask({executionId,taskId:child.taskId,agentId:team.leadId});const candidateRef=await f.runtime.stageCandidate({fence,files:[{path:'math.cjs',content:'exports.x=2;'}]});const verificationRef=await f.runtime.verifyCandidate({candidateRef,acceptance:root.acceptance});assert.equal(verificationRef.status,'verified');await f.runtime.submitCandidate({commandId:'child-publish',fence,candidateRef,verificationRef});
 f.runtime.update(executionId,{kind:'fixture.parent_next_turn'},s=>{s.tasks.find(t=>t.id===root.id).status='ready';s.agents.find(a=>a.id===queen.id).status='idle';});
 const next=f.runtime.leaseTask({executionId,taskId:root.id,agentId:queen.id});assert.ok(f.runtime.read(executionId).tasks.find(t=>t.id===root.id).inputs.some(r=>r.kind==='artifact'));
 const report=await f.runtime.stageCandidate({fence:next,files:[{path:'explanation.md',content:'The returned module is fixed; original tests are unchanged.'}]});
 const checked=await f.runtime.verifyCandidate({candidateRef:report,acceptance:root.acceptance});assert.equal(checked.status,'verified');
});

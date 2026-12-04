import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { conversationApp } from './helpers/conversation-app.mjs';
import { evaluateCapability } from '../server/harness/capability.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
const start = async ({ value, invoke }) => {
  if (value.message.text === 'start') { const r = await invoke('hive.startExecution', { goal: '交付可检查成果', attachmentIds: value.message.attachmentIds || [], acceptance: { verifierId: 'human', description: '人工确认' } }); assert.equal(r.state, 'succeeded'); return '已登记工作。'; }
  if (value.message.text === 'pause') { const r = await invoke('hive.control', { action: 'pause' }); return r.resultSummary?.question || '已暂停'; }
  return '可以，我们先讨论。';
};
test('chat_and_attachment_only_create_no_execution and native conversation continues across turns', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  await f.service.uploadAttachment(id, { clientId: 'upload-one', name: 'notes.md', stream: Readable.from(['原始资料']) });
  await f.service.sendMessage(id, { clientId: 'message-one', text: '先讨论可行性', attachmentIds: [] }); await f.service.whenIdle(id);
  await f.service.sendMessage(id, { clientId: 'message-two', text: '继续聊', attachmentIds: [] }); await f.service.whenIdle(id);
  assert.equal(f.repository.list('execution').length, 0);
  const snapshot = f.service.snapshot(id); assert.equal(snapshot.attachments[0].parseStatus, 'ready'); assert.equal(snapshot.messages.length, 4);
  assert.equal(f.sessions[0].nativeSessionId, f.sessions[1].nativeSessionId);
});
test('one_conversation_supports_two_executions started by actual controlled tool commands', async t => {
  const f = await conversationApp(t, { respond: start }), c = await f.create(), id = c.conversation.id;
  for (const clientId of ['work-one', 'work-two']) { await f.service.sendMessage(id, { clientId, text: 'start', attachmentIds: [], newWork: true }); await f.service.whenIdle(id); }
  assert.equal(f.service.snapshot(id).conversation.executionIds.length, 2);
  assert.equal(new Set(f.service.snapshot(id).conversation.executionIds).size, 2);
});
test('ambiguous_control_does_not_target_random_work', async t => {
  const f = await conversationApp(t, { respond: start }), c = await f.create(), id = c.conversation.id;
  for (const clientId of ['work-one', 'work-two']) { await f.service.sendMessage(id, { clientId, text: 'start', attachmentIds: [] }); await f.service.whenIdle(id); }
  await f.service.sendMessage(id, { clientId: 'pause-both', text: 'pause', attachmentIds: [] }); await f.service.whenIdle(id);
  for (const executionId of f.service.snapshot(id).conversation.executionIds) assert.equal(f.runtime.read(executionId).controls.length, 0);
  assert.match(f.service.snapshot(id).messages.at(-1).text, /哪|选择/);
});
test('duplicate_message_is_not_duplicated and changed content conflicts', async t => {
  const f = await conversationApp(t), c = await f.create('same-create'), same = await f.create('same-create'), id = c.conversation.id;
  assert.equal(same.conversation.id, id);
  const payload = { clientId: 'same-message', text: 'hello', attachmentIds: [] };
  await Promise.all([f.service.sendMessage(id, payload), f.service.sendMessage(id, payload)]); await f.service.whenIdle(id);
  assert.equal(f.seen.length, 1); assert.equal(f.service.snapshot(id).messages.filter(m => m.role === 'user').length, 1);
  await assert.rejects(f.service.sendMessage(id, { ...payload, text: 'changed' }), { code: 'IDEMPOTENCY_CONFLICT' });
});
test('ordinary model text cannot change control state or manufacture a pause receipt', async t => {
  const f = await conversationApp(t, { respond: () => '已暂停' }), c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'plain-text', text: 'hello', attachmentIds: [] }); await f.service.whenIdle(id);
  assert.equal(f.repository.list('execution').length, 0);
  assert.equal(f.repository.list('control').length, 0);
  assert.doesNotMatch(f.service.snapshot(id).messages.at(-1).text, /^已暂停[。！!]?$/);
});

test('group chat receives an actual scoped model reply while business work remains paused', async t => {
  const f = await conversationApp(t, { respond: start }), c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'start-work', text: 'start', attachmentIds: [] }); await f.service.whenIdle(id);
  const executionId = f.service.snapshot(id).conversation.executionIds[0];
  await f.request('/api/executions/' + executionId + '/control', { clientId: 'pause-work', action: 'pause' }); await Promise.all(f.runtime.pendingControls || []);
  const teamId = f.runtime.read(executionId).teams[0].id;
  const sent = await f.request('/api/executions/' + executionId + '/messages', { clientId: 'group-question', channel: 'team', teamId, text: '现在还缺什么资料？' });
  assert.equal(sent.res.status, 201); const messageId = sent.data.result.messageId;
  for (let i = 0; i < 200 && !f.runtime.read(executionId).messages.some(m => m.replyTo === messageId); i++) await sleep(10);
  const state = f.runtime.read(executionId), reply = state.messages.find(m => m.replyTo === messageId);
  assert.ok(reply); assert.equal(reply.sender.kind, 'agent'); assert.equal(reply.teamId, teamId); assert.equal(reply.channel, 'team');
  assert.equal(state.execution.status, 'paused'); assert.equal(state.artifacts.length, 0);
});

test('all-channel messages are shared but private group history stays in that group', async t => {
  const f = await conversationApp(t, { respond: start }), c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'start-work', text: 'start', attachmentIds: [] }); await f.service.whenIdle(id);
  const executionId = f.service.snapshot(id).conversation.executionIds[0], root = f.runtime.read(executionId).teams[0].id, teams = [];
  for (const name of ['A', 'B']) teams.push((await f.runtime.command({ commandId: 'create-team-' + name, actor: { kind: 'human', id: 'local-user', scopeId: 'test' }, kind: 'team.create', payload: { executionId, parentId: root, name, inputs: [] } })).result);
  await f.request('/api/executions/' + executionId + '/messages', { clientId: 'private-message', channel: 'team', teamId: teams[0].teamId, text: 'A_ONLY_PRIVATE' });
  await f.request('/api/executions/' + executionId + '/messages', { clientId: 'public-message', channel: 'all', text: 'PUBLIC_NOTICE' });
  const state = f.runtime.read(executionId), contexts = teams.map(team => { const a = state.agents.find(a => a.id === team.leadId); return f.runtime.contextFor({ kind: 'agent', id: a.id, activationId: a.activationId, scopeId: a.scopeId }, executionId); });
  assert.ok(contexts[0].messages.some(m => m.text === 'A_ONLY_PRIVATE'));
  assert.equal(JSON.stringify(contexts[1]).includes('A_ONLY_PRIVATE'), false);
  assert.ok(contexts.every(c => c.messages.some(m => m.text === 'PUBLIC_NOTICE')));
});
test('model unavailability is a real503 with durable input and retry never duplicates it', async t => {
  let ready = false; const f = await conversationApp(t, { capability: () => ({ ready, code: 'CAPABILITY_NOT_READY', issue: '需要验证模型配置' }) }); const c = await f.create(), id = c.conversation.id;
  const payload = { clientId: 'retry-message', text: '保留这句话', attachmentIds: [] };
  const failed = await f.request('/api/conversations/' + id + '/messages', payload);
  assert.equal(failed.res.status, 503); assert.equal(failed.data.code, 'CAPABILITY_NOT_READY'); assert.equal(f.seen.length, 0);
  assert.equal(f.service.snapshot(id).messages.find(m => m.clientId === payload.clientId).text, payload.text);
  ready = true; await f.service.sendMessage(id, payload); await f.service.whenIdle(id);
  assert.equal(f.service.snapshot(id).messages.filter(m => m.clientId === payload.clientId).length, 1);
});
test('capability report must match installed versions profile model and scoped policy', () => {
  const installed = { sdkVersion: '0.2.2rc2', runtimeVersion: '0.2.2rc2', profile: 'sdk-minimal' };
  const report = { passed: true, configuration: { ...installed, model: 'm', policyDigest: 'digest' }, gates: ['native_multiturn_files','independent_verifier','scoped_delegation','inflight_interrupt','native_restore','stale_commit'].map(id => ({ id, status: 'pass' })) };
  report.configuration.mode = 'live'; report.gates.forEach(g => { g.evidenceRefs = [g.id + '.json']; });
  assert.equal(evaluateCapability({ configured: true, installed, model: 'm', policyDigest: 'digest', report }).ready, true);
  for (const [field, value] of [['sdkVersion', 'other'], ['runtimeVersion', 'other'], ['profile', 'sdk'], ['policyDigest', 'wrong'], ['model', 'other']]) assert.equal(evaluateCapability({ configured: true, installed, model: 'm', policyDigest: 'digest', report: { ...report, configuration: { ...report.configuration, [field]: value } } }).ready, false);
  assert.equal(evaluateCapability({ configured: false, installed, model: 'm', policyDigest: 'digest', report }).ready, false);
  assert.equal(evaluateCapability({ configured: true, installed: { ...installed, profile: 'sdk' }, model: 'm', policyDigest: 'digest', report: { ...report, configuration: { ...report.configuration, profile: 'sdk' } } }).ready, false);
  assert.equal(evaluateCapability({ configured: true, installed, model: 'm', policyDigest: 'digest', report: { ...report, configuration: { ...report.configuration, mode: 'simulation' } } }).ready, false);
  assert.equal(evaluateCapability({ configured: true, installed, model: 'm', policyDigest: 'digest', report: { ...report, gates: report.gates.map(g => ({ ...g, evidenceRefs: [] })) } }).ready, false);
  assert.equal(evaluateCapability({configured:true,installed,model:'m',policyDigest:'digest',report:{passed:true,gates:report.gates}}).ready,false);
  assert.equal(evaluateCapability({configured:true,installed,model:'m',policyDigest:'digest',report:{...report,gates:[null]}}).ready,false);
});
test('events retain sequence placeholders and local API guards preserve legacy routes', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  const events = await f.request('/api/conversations/' + id + '/events?after=0&limit=500');
  assert.equal(events.res.status, 200); assert.deepEqual(events.data.events.map(e => e.seq), Array.from({ length: events.data.events.length }, (_, i) => i + 1));
  assert.equal((await f.request('/api/conversations/' + id + '/events?after=-1')).res.status, 400);
  assert.equal((await f.request('/api/runs')).res.status, 200);
  assert.equal((await f.request('/api/conversations', {}, { headers: { origin: 'https://untrusted.example' } })).res.status, 403);
});

test('reusing a model operation alias in a new user message does not replay an older control receipt', async t => {
  const f = await conversationApp(t, { respond: async event => {
    if (event.value.message.text === 'start') return start(event);
    const receipt = await event.invoke('hive.control', { action: event.value.message.text }, 'same-operation-alias'); assert.equal(receipt.state, 'succeeded'); return '操作已登记';
  } });
  const c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'start-work', text: 'start', attachmentIds: [] }); await f.service.whenIdle(id);
  const executionId = f.service.snapshot(id).conversation.executionIds[0];
  for (const [action, expected] of [['pause','paused'],['resume','running'],['pause','paused']]) {
    await f.service.sendMessage(id, { clientId: action + '-' + crypto.randomUUID(), text: action, attachmentIds: [], executionId }); await f.service.whenIdle(id); await Promise.all(f.runtime.pendingControls || []);
    assert.equal(f.runtime.read(executionId).execution.status, expected);
  }
});

test('an unknown master tool result is reconciled from the actual command receipt before retry', async t => {
  const f = await conversationApp(t, { respond: start }), c = await f.create(), id = c.conversation.id;
  const payload = { clientId: 'interrupted-start', text: 'start', attachmentIds: [] };
  const db = f.repository.db;
  db.exec("CREATE TRIGGER fail_master_terminal BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected terminal receipt failure'); END;");
  try {
    await f.service.sendMessage(id, payload); await f.service.whenIdle(id);
    assert.equal(f.service.snapshot(id).messages.find(m => m.clientId === payload.clientId).status, 'unknown');
    await assert.rejects(f.service.sendMessage(id, payload), { code: 'RECONCILE_REQUIRED' });
  } finally { db.exec('DROP TRIGGER fail_master_terminal'); }
  const reconciliation = await f.service.reconcile(id);
  assert.equal(reconciliation.unresolved.length, 0);
  assert.ok(reconciliation.resolved.some(r => r.tool === 'hive.startExecution' && r.proof === 'committed-domain-command'));
  await f.service.sendMessage(id, payload); await f.service.whenIdle(id);
  assert.equal(f.service.snapshot(id).conversation.executionIds.length, 1);
  assert.equal(f.service.snapshot(id).messages.filter(m => m.clientId === payload.clientId).length, 1);
});

test('a core-created conversation gains its main assistant lazily', async t => {
  const f = await conversationApp(t);
  const receipt = await f.runtime.command({ commandId: 'embedded-conversation', actor: { kind: 'human', id: 'embedder', scopeId: 'embedder' }, kind: 'conversation.create', payload: { title: '嵌入创建' } });
  const id = receipt.result.conversationId;
  await f.service.sendMessage(id, { clientId: 'embedded-chat', text: '你好', attachmentIds: [] }); await f.service.whenIdle(id);
  assert.equal(f.service.snapshot(id).messages.find(m => m.clientId === 'embedded-chat').status, 'completed');
});

test('recovery can prove stopped initialization even before a native session reference was saved', async t => {
  const f = await conversationApp(t), c = await f.create(), id = c.conversation.id;
  await f.service.sendMessage(id, { clientId: 'recover-input', text: '你好', attachmentIds: [] }); await f.service.whenIdle(id);
  f.service.persistence.mutate(id, 'fixture.crashed_init', s => { s.conversation.master.sessionRef = null; const m = s.messages.find(m => m.clientId === 'recover-input'); m.status = 'running'; m.nativeStarted = true; m.nativeStopConfirmed = false; });
  let inspected;
  f.service.adapter.inspectSession = async ref => { inspected = ref; return { state: 'stopped' }; };
  await f.service.recover(); assert.equal(inspected.activationId, 'chat_' + id);
  assert.equal(f.service.snapshot(id).messages.find(m => m.clientId === 'recover-input').status, 'failed');
  assert.ok(!f.runtime.unaccountedNative?.has('conversation:' + id));
});

test('HTTP revision rejects a material reference owned by another conversation', async t => {
  const f = await conversationApp(t, { respond: start }), a = await f.create(), b = await f.create();
  const privateFile = await f.service.uploadAttachment(b.conversation.id, { clientId: 'foreign-revision', name: 'private.txt', stream: Readable.from(['private']) });
  await f.service.sendMessage(a.conversation.id, { clientId: 'owned-work', text: 'start', attachmentIds: [] }); await f.service.whenIdle(a.conversation.id);
  const executionId = f.service.snapshot(a.conversation.id).conversation.executionIds[0];
  const result = await f.request('/api/executions/' + executionId + '/revise', { clientId: 'bad-revision', taskIds: [f.runtime.read(executionId).tasks[0].id], goal: 'changed', inputs: [{ kind: 'attachment', id: privateFile.id, version: 1, digest: privateFile.digest }] });
  assert.equal(result.res.status, 403); assert.equal(result.data.code, 'SCOPE_DENIED');
});

test('main assistant can discover registered verification contracts for its own uploaded files', async t => {
 const f=await conversationApp(t,{respond:async({value,invoke})=>{const option=value.verificationOptions?.find(o=>o.kind==='node-tests');assert.ok(option,'native input must expose how to select an actual independent checker');const receipt=await invoke('hive.startExecution',{goal:'repair',attachmentIds:value.message.attachmentIds,acceptance:{...option.example,testAttachmentIds:value.attachments.filter(a=>a.name.endsWith('.test.cjs')).map(a=>a.id)}});assert.equal(receipt.state,'succeeded');return '工作已登记';}});
 const c=await f.create(),id=c.conversation.id,files=[];
 for(const[name,content]of[['x.cjs','exports.x=1;'],['x.test.cjs',"require('node:assert/strict').equal(require('./x.cjs').x,2);"]])files.push(await f.service.uploadAttachment(id,{clientId:'contract-'+name.replaceAll('.','-'),name,stream:Readable.from([content])}));
 await f.service.sendMessage(id,{clientId:'discover-checker',text:'repair',attachmentIds:files.map(a=>a.id)});await f.service.whenIdle(id);
 const executionId=f.service.snapshot(id).conversation.executionIds[0];assert.ok(executionId);assert.equal(f.runtime.read(executionId).tasks[0].acceptance.verifierId,'workspace-tests');
});
test('revised requirements can include a newly uploaded input without losing the revision target',async t=>{
 const f=await conversationApp(t,{respond:async event=>{if(event.value.message.text==='start')return start(event);const receipt=await event.invoke('hive.revise',{goal:'按补充资料更新结果',attachmentIds:event.value.message.attachmentIds});assert.equal(receipt.state,'succeeded');return '新要求已登记';}}),c=await f.create(),id=c.conversation.id;
 await f.service.sendMessage(id,{clientId:'before-new-file',text:'start',attachmentIds:[]});await f.service.whenIdle(id);const executionId=f.service.snapshot(id).conversation.executionIds[0];
 const file=await f.service.uploadAttachment(id,{clientId:'revised-file',name:'补充.txt',stream:Readable.from(['新的输入资料'])});
 await f.service.sendMessage(id,{clientId:'after-new-file',text:'请按新资料修改',attachmentIds:[file.id],executionId});await f.service.whenIdle(id);
 const task=f.runtime.read(executionId).tasks[0];assert.equal(task.goal,'按补充资料更新结果');assert.ok(task.inputs.some(r=>r.id===file.id));
});
test('a revised model-selected checker is normalized into the same immutable verification contract as start',async t=>{
 const f=await conversationApp(t,{respond:async({value,invoke})=>{const acceptance={kind:'node-tests',testAttachmentIds:value.attachments.filter(a=>a.name.endsWith('.test.cjs')).map(a=>a.id),description:'原测试保持不变'};const receipt=await invoke(value.message.text==='start'?'hive.startExecution':'hive.revise',{goal:'修复并说明原因',attachmentIds:value.message.attachmentIds,acceptance});assert.equal(receipt.state,'succeeded');return '已登记';}}),c=await f.create(),id=c.conversation.id,files=[];
 for(const[name,text]of[['math.cjs','exports.x=1;'],['math.test.cjs',"require('node:assert/strict').equal(require('./math.cjs').x,2);"]])files.push(await f.service.uploadAttachment(id,{clientId:'revise-contract-'+name.replaceAll('.','-'),name,stream:Readable.from([text])}));
 await f.service.sendMessage(id,{clientId:'start-with-checker',text:'start',attachmentIds:files.map(a=>a.id)});await f.service.whenIdle(id);const executionId=f.service.snapshot(id).conversation.executionIds[0];
 await f.service.sendMessage(id,{clientId:'revise-with-checker',text:'补充说明要求',attachmentIds:files.map(a=>a.id),executionId});await f.service.whenIdle(id);
 const acceptance=f.runtime.read(executionId).tasks[0].acceptance;assert.equal(acceptance.verifierId,'workspace-tests');assert.equal(acceptance.testRefs.length,1);assert.equal(acceptance.testRefs[0].id,files[1].id);
});

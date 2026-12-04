import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyExecutionView, projectExecution, projectAt, ExecutionLog, detailAgents } from '../shared/core-projection.mjs';
import { startFixture } from './helpers/core-runtime.mjs';
import { publicCoreEvent } from '../server/http/core.mjs';
const event = (seq, changes = [], kind = 'fixture.changed', data = {}) => ({ streamId: 'execution:e', seq, eventId: 'execution:e:' + seq, at: seq * 100, timestamp: seq * 100, kind, data: { ...data, publicChanges: changes } });
const change = (kind, id, body) => ({ kind, id, body: body && { id, ...body } });
test('historical_state_never_reads_future_members and append retains immutable earlier projections', () => {
  const e = [event(1, [change('team','a',{ name: '任意团队' }),change('agent','one',{ teamId: 'a', status: 'idle' })]),event(2,[change('agent','two',{ teamId: 'a', status: 'working' })])];
  const first = projectAt(emptyExecutionView(), e, 1), final = projectAt(emptyExecutionView(), e, 2);
  assert.deepEqual(Object.keys(first.agents), ['one']); assert.equal(Object.keys(final.agents).length, 2); assert.equal(first.agents.one.status, 'idle');
});
test('reconnect_replays_missing_seq_once and live_events_do_not_move_history_cursor', () => {
  const log = new ExecutionLog(); const events = [event(1),event(2),event(3,[change('agent','later',{ teamId: 'a' })])];
  log.append([events[0],events[2]]); assert.equal(log.head, 1); assert.equal(log.hasGap, true); log.seek(1);
  log.append([events[0],events[1],events[2]]); assert.equal(log.head, 3); assert.equal(log.cursor, 1); assert.equal(log.events.length, 3); assert.equal(log.view.agents.later, undefined);
  log.followLive(); assert.equal(log.view.agents.later.id, 'later'); assert.equal(log.cursor, null);
});
test('same_events_produce_same_layout_identity and checkpoint seeks equal full reduction under random interleaving', () => {
  const log = new ExecutionLog(), events = []; let seed = 7;
  for (let i = 1; i <= 1600; i++) { const id='a'+(i%21),e = event(i,[change('agent',id,i%19?{ teamId: 'team' + (i % 3), status: i % 2 ? 'working' : 'idle' }:null)],'worker.activity',{agentId:id,activity:{kind:i%3?'model.started':'model.finished',data:{}}}); events.push(e); log.append([e]); if (i % 37 === 0) { seed = (seed * 1664525 + 1013904223) >>> 0; const cursor = seed % i; log.seek(cursor); assert.deepEqual(log.view, events.slice(0,cursor).reduce(projectExecution,emptyExecutionView())); } }
  assert.ok(log.checkpoints.size >= 4); const first = log.stateAt(800), second = log.stateAt(800); assert.deepEqual(first.layout, second.layout); assert.throws(() => log.seek(1601), { code: 'INVALID_CURSOR' });
});
test('reduced_motion_keeps_all_status_information and aggregation keeps exceptions accessible', () => {
  const agents = Object.fromEntries(Array.from({length:1000},(_,i) => ['a'+i,{ id:'a'+i, teamId:'t', name:'成员'+i, status:i===999?'lost':i%2?'idle':'working' }]));
  const detail = detailAgents({ ...emptyExecutionView(), agents }, 120); assert.equal(detail.visible.length,120); assert.equal(detail.total,1000); assert.equal(detail.hidden,880); assert.ok(detail.visible.some(a=>a.id==='a999')); assert.equal(detail.counts.lost,1);
});
test('committed public deltas reproduce entities without sessions scopes receipts or tool read content', async t => {
  const f = await startFixture(t); const root = f.runtime.read(f.executionId).teams[0];
  await f.command('team.create',{ executionId:f.executionId,parentId:root.id,name:'用户自己的团队',inputs:[] });
  f.runtime.update(f.executionId,{kind:'fixture.private'},s=>{s.agents[0].sessionRef={nativeSessionId:'private-native',homeRef:'C:/private/native'};});
  const events = f.repository.listEvents({streamId:'execution:'+f.executionId,limit:500}).map(publicCoreEvent);
  assert.ok(events.every(e=>e.eventId && e.at>=0)); const view=projectAt(emptyExecutionView(),events,events.at(-1).seq);
  assert.equal(Object.keys(view.agents).length,2); assert.equal(Object.values(view.teams).find(t=>t.name==='用户自己的团队').parentId,root.id);
  assert.ok(!JSON.stringify(events).includes('private-native')); assert.ok(!JSON.stringify(events).includes('C:/private')); assert.ok(!JSON.stringify(events).includes('toolReceipt'));
});

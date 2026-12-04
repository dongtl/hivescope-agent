import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Store } from '../server/store.mjs';
import { CoreStore } from '../server/core/repository.mjs';
import { coreWorkspace } from './helpers/core-workspace.mjs';
function setup(t) {
  let store;
  store = new Store(join(coreWorkspace(t, () => store?.close()), 'hive.sqlite'));
  return { store, core: new CoreStore(store) };
}
const command = () => ({
  scopeId: 's', commandId: 'c1', requestDigest: 'digest1', expected: { 'conversation:c': 0, 'execution:e': 0 },
  events: [
    { streamId: 'conversation:c', kind: 'execution.linked', actor: { kind: 'human', id: 'u' }, data: { executionId: 'e' } },
    { streamId: 'execution:e', kind: 'execution.created', actor: { kind: 'human', id: 'u' }, data: {} },
  ],
  changes: [
    { streamId: 'conversation:c', kind: 'conversation', id: 'c', version: 1, body: { id: 'c', executionIds: ['e'] } },
    { streamId: 'execution:e', kind: 'execution', id: 'e', version: 1, body: { id: 'e', status: 'running' } },
  ], result: { id: 'e' },
});
test('state_and_events_rollback_together', t => {
  const { store, core } = setup(t);
  const seen = [];
  core.on('event', e => seen.push(e));
  store.db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON core_events WHEN NEW.streamId='execution:e' BEGIN SELECT RAISE(ABORT,'injected disk constraint'); END;");
  assert.throws(() => core.commit(command()), /injected disk constraint/);
  assert.equal(core.loadExecution('e'), null);
  assert.equal(core.loadConversation('c'), null);
  assert.deepEqual(core.listEvents({ streamId: 'conversation:c' }), []);
  assert.equal(seen.length, 0);
  store.db.exec('DROP TRIGGER fail_event');
  core.on('event', () => assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM core_commands').get().n, 1));
  core.commit(command());
  assert.equal(seen.length, 2);
  assert.equal(core.loadExecution('e').execution.status, 'running');
});
test('same_command_returns_receipt before checking stale heads and emits once', t => {
  const { core } = setup(t);
  let seen = 0;
  core.on('event', () => seen++);
  const receipt = core.commit(command());
  assert.deepEqual(receipt.heads, { 'conversation:c': 1, 'execution:e': 1 });
  assert.deepEqual(core.commit(command()), receipt);
  assert.equal(seen, 2);
  assert.equal(core.listEvents({ streamId: 'execution:e' })[0].seq, 1);
});
test('same_id_different_digest_conflicts and stale writer cannot change state', t => {
  const { core } = setup(t);
  core.commit(command());
  assert.throws(() => core.commit({ ...command(), requestDigest: 'other' }), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.throws(() => core.commit({ ...command(), commandId: 'c2' }), { code: 'VERSION_CONFLICT' });
  assert.equal(core.listEvents({ streamId: 'execution:e' }).length, 1);
});
test('committed snapshot cache cannot be mutated by a reader or observe rolled-back changes', t => {
  const { store, core } = setup(t); core.commit(command());
  const cached = core.readExecution('e');
  assert.equal(Object.isFrozen(cached.execution), true);
  const copy = core.loadExecution('e'); copy.execution.status = 'invented';
  assert.equal(core.loadExecution('e').execution.status, 'running');
  assert.equal(core.readExecution('e'), cached, 'unchanged reads reuse one immutable committed snapshot');
  const next = { scopeId: 's', commandId: 'c2', requestDigest: 'change', expected: { 'execution:e': 1 }, events: [{ streamId: 'execution:e', kind: 'execution.changed', data: {} }], changes: [{ streamId: 'execution:e', kind: 'execution', id: 'e', version: 2, body: { id: 'e', status: 'paused' } }] };
  store.db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON core_entities BEGIN SELECT RAISE(ABORT,'reject change'); END;");
  assert.throws(() => core.commit(next), /reject change/);
  assert.equal(core.readExecution('e'), cached);
  store.db.exec('DROP TRIGGER reject_update'); core.commit(next);
  assert.equal(core.readExecution('e').execution.status, 'paused'); assert.equal(cached.execution.status, 'running');
});

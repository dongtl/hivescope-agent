import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../data');
function workspace(ctx) {
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, 'test-storage-'));
  ctx.after(() => {
    if (
      dirname(folder) === root &&
      folder.startsWith(join(root, 'test-storage-'))
    )
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
  });
  return join(folder, 'hive.sqlite');
}
function fixture() {
  return {
    id: 'legacy-run',
    seq: 1,
    updatedAt: 1,
    status: 'paused',
    input: { material: '输入材料'.repeat(1500), steps: [] },
    teams: [{ id: 'hive', name: '蜂后', parentId: null, status: 'active' }],
    bees: [{ id: 'B-1', teamId: 'hive', status: 'online', taskId: 'work-1' }],
    tasks: Array.from({ length: 32 }, (_, i) => ({
      id: 'work-' + (i + 1),
      teamId: 'hive',
      status: 'waiting',
      deps: [],
      result: { body: '已保存材料'.repeat(500) },
    })),
  };
}
const event = (seq, kind = 'task.delivered') => ({
  runId: 'legacy-run',
  seq,
  kind,
  taskId: 'work-1',
  data: {},
});

test('历史整份快照可读，首次更新后按实体保存并支持重启', (ctx) => {
  const file = workspace(ctx),
    old = new DatabaseSync(file),
    run = fixture();
  old.exec(
    'CREATE TABLE runs(id TEXT PRIMARY KEY,updated INTEGER NOT NULL,body TEXT NOT NULL);CREATE TABLE events(run TEXT NOT NULL,seq INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(run,seq));',
  );
  old
    .prepare('INSERT INTO runs VALUES(?,?,?)')
    .run(run.id, run.updatedAt, JSON.stringify(run));
  old
    .prepare('INSERT INTO events VALUES(?,?,?)')
    .run(run.id, 1, JSON.stringify(event(1, 'run.created')));
  old.close();
  let store = new Store(file);
  try {
    assert.deepEqual(store.all()[0], run);
    run.seq = 2;
    run.updatedAt = 2;
    run.tasks[0].status = 'done';
    store.batch(() => store.persist(run, event(2)));
    store.close();
    store = new Store(file);
    assert.deepEqual(store.all()[0], run);
    const before = { ...store.stats };
    run.seq = 3;
    run.updatedAt = 3;
    run.tasks[0].result = { body: '修订后的交付' };
    store.batch(() => store.persist(run, event(3)));
    assert.equal(store.stats.entityWrites - before.entityWrites, 1);
    assert.ok(
      store.stats.snapshotBytes - before.snapshotBytes < 2000,
      '单任务更新重复写入整份状态',
    );
    assert.deepEqual(store.all()[0], run);
    assert.deepEqual(
      store.events(run.id).map((e) => e.seq),
      [1, 2, 3],
    );
  } finally {
    store.close();
  }
});
test('增量状态和事件在同一事务回滚，重试后保持一致', (ctx) => {
  const file = workspace(ctx),
    store = new Store(file);
  let run = fixture();
  try {
    store.batch(() => store.persist(run, event(1, 'run.created')));
    run.seq = 2;
    run.updatedAt = 2;
    run.tasks[0].status = 'done';
    assert.throws(() =>
      store.batch(() => {
        store.persist(run, event(2));
        store.persist(run, event(2));
      }),
    );
    assert.equal(store.all()[0].seq, 1);
    assert.equal(store.all()[0].tasks[0].status, 'waiting');
    assert.equal(store.events(run.id).length, 1);
    assert.equal(store.stats.events, 1);
    run = store.all()[0];
    run.seq = 2;
    run.updatedAt = 2;
    run.tasks[0].status = 'done';
    store.batch(() => store.persist(run, event(2)));
    assert.equal(store.all()[0].tasks[0].status, 'done');
    assert.equal(store.events(run.id).length, 2);
  } finally {
    store.close();
  }
});

test('动态创建协作任务和请求只写入新实体，旧版v2状态可升级恢复', (ctx) => {
  const file = workspace(ctx),
    store = new Store(file),
    run = fixture();
  try {
    store.batch(() => store.persist(run, event(1, 'run.created')));
    const header = JSON.parse(
      store.db.prepare('SELECT body FROM runs WHERE id=?').get(run.id).body,
    );
    header.version = 2;
    delete header.hasRequests;
    store.db
      .prepare('UPDATE runs SET body=? WHERE id=?')
      .run(JSON.stringify(header), run.id);
    assert.deepEqual(store.all()[0], run);
    const before = { ...store.stats };
    run.requests = [
      {
        id: 'R-test',
        status: 'negotiating',
        sourceTaskId: 'work-1',
        workIds: [],
      },
    ];
    run.tasks.push({
      id: 'coord-test',
      teamId: 'hive',
      kind: 'coordination',
      status: 'ready',
      deps: [],
    });
    run.seq = 3;
    store.batch(() => {
      store.persist(run, {
        ...event(2, 'task.created'),
        taskId: 'coord-test',
        teamId: 'hive',
      });
      store.persist(run, {
        ...event(3, 'request.created'),
        taskId: 'work-1',
        teamId: 'hive',
        requestId: 'R-test',
      });
    });
    assert.equal(store.stats.entityWrites - before.entityWrites, 4);
    assert.ok(
      store.stats.snapshotBytes - before.snapshotBytes < 18000,
      '创建一个协作任务不应重写所有旧产物',
    );
    assert.deepEqual(store.all()[0], run);
  } finally {
    store.close();
  }
});

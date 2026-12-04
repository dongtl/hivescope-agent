import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Swarm } from '../server/swarm.mjs';
test('128项业务、分层团队和模型验收的调度演练保持完整交付，协调故障可恢复', async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../data');
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, 'test-autonomy-load-')),
    s = new Swarm({
      dataDir: folder,
      pace: 3,
      tickMs: 15,
      recoverMs: 40,
      workerLimit: 8,
    });
  let fault = false;
  const start = Date.now();
  try {
    const r = s.create({
      mode: 'local',
      goal: '分层团队检查记录并汇总',
      capacity: 32,
      autonomy: {
        enabled: true,
        initialMembers: 4,
        maxMembers: 8,
        requestTimeoutMs: 60000,
      },
      steps: Array.from({ length: 128 }, (_, i) => ({
        team: ['部门' + (i % 4), '执行组' + (i % 16)],
        title: '核对记录' + i,
        after: [],
      })),
    });
    const end = Date.now() + 45000;
    while (r.status === 'running' && Date.now() < end) {
      const coord = r.tasks.find(
        (t) => t.kind === 'coordination' && t.status === 'running',
      );
      if (coord && !fault) {
        s.control(r, 'exit', coord.owner);
        fault = true;
      }
      await delay(15);
    }
    assert.equal(
      r.status,
      'completed',
      JSON.stringify(
        r.tasks
          .filter((t) => !['done', 'stopped'].includes(t.status))
          .map((t) => ({ id: t.id, status: t.status, reason: t.reason })),
      ),
    );
    assert.equal(r.requests.length, 128);
    assert.ok(r.requests.every((q) => q.status === 'completed'));
    assert.equal(fault, true);
    const events = [];
    let cursor = 0;
    while (cursor < r.seq) {
      const page = s.store.events(r.id, cursor, 2000);
      events.push(...page);
      cursor = page.at(-1).seq;
    }
    const business = events.filter(
      (e) => e.kind === 'task.delivered' && e.taskId.startsWith('work-'),
    );
    assert.equal(business.length, 128);
    assert.equal(new Set(business.map((e) => e.taskId)).size, 128);
    assert.ok(r.peakExecuting <= 8);
    assert.ok(r.peakOnline <= 32);
    const restored = s.store.all()[0];
    assert.deepEqual(restored.requests, JSON.parse(JSON.stringify(r.requests)));
    assert.ok(restored.tasks.every((t) => t.status === 'done'));
    console.log(
      JSON.stringify({
        businessTasks: 128,
        requests: r.requests.length,
        tasks: r.tasks.length,
        events: r.seq,
        peakExecutors: r.peakExecuting,
        faults: 1,
        elapsedMs: Date.now() - start,
        entityWrites: s.store.stats.entityWrites,
      }),
    );
  } finally {
    s.close();
    if (
      dirname(folder) === root &&
      folder.startsWith(join(root, 'test-autonomy-load-'))
    )
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  }
});

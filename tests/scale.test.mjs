import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Swarm } from '../server/swarm.mjs';
import { ModelGate } from '../server/model-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../data');
async function until(check, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await sleep(20);
  }
  throw Error('规模测试超时');
}
function logs(swarm, id) {
  const all = [];
  let after = 0;
  for (;;) {
    const page = swarm.store.events(id, after, 2000);
    if (!page.length) return all;
    all.push(...page);
    after = page.at(-1).seq;
  }
}
test('共享模型预算的排队、取消与名额归还', async () => {
  const gate = new ModelGate(3),
    controllers = Array.from({ length: 30 }, () => new AbortController());
  let running = 0,
    peak = 0;
  const requests = controllers.map((c, i) =>
    gate
      .acquire('job-' + i, { runId: 'r' + (i % 2), signal: c.signal })
      .then(async (permit) => {
        running++;
        peak = Math.max(peak, running);
        await sleep(5);
        running--;
        permit.release();
        permit.release();
        return i;
      }),
  );
  controllers[9].abort();
  controllers[17].abort();
  const result = await Promise.allSettled(requests);
  assert.equal(result.filter((r) => r.status === 'fulfilled').length, 28);
  assert.equal(peak, 3);
  assert.deepEqual(gate.counts(), { active: 0, queued: 0, limit: 3 });
  const held = await gate.acquire('held');
  const queued = gate.acquire('close-a');
  const queued2 = gate.acquire('close-b');
  const pending = gate.acquire('close-c');
  gate.close();
  assert.equal((await Promise.allSettled([pending]))[0].status, 'rejected');
  for (const p of [held, await queued, await queued2]) p.release();
  assert.equal(gate.counts().active, 0);
});
test(
  '千任务、多层团队、五次进程故障、暂停重启与频道隔离',
  { timeout: 180000 },
  async (ctx) => {
    mkdirSync(root, { recursive: true });
    const folder = mkdtempSync(join(root, 'test-scale-'));
    const opts = {
      dataDir: folder,
      pace: 8,
      tickMs: 25,
      recoverMs: 50,
      workerLimit: 8,
    };
    let swarm = new Swarm(opts),
      sampler,
      peakWorkers = 0;
    const steps = Array.from({ length: 1000 }, (_, i) => ({
      team: ['部门' + (i % 8), '小队' + (i % 128)],
      title: '处理记录 ' + String(i + 1).padStart(4, '0'),
      after: i >= 128 ? [i - 127] : [],
    }));
    try {
      let run = swarm.create({
        mode: 'local',
        goal: '核对记录并汇总',
        steps,
        capacity: 128,
      });
      const id = run.id;
      sampler = setInterval(() => {
        peakWorkers = Math.max(peakWorkers, swarm.workers.size);
      }, 10);
      await until(
        () =>
          run.tasks.length === 1002 &&
          run.tasks.filter((t) => t.status === 'running').length >= 6,
      );
      const teams = run.teams.filter(
        (g) => g.id !== 'hive' && run.tasks.some((t) => t.teamId === g.id),
      );
      const a = teams[0].id,
        b = teams[1].id;
      const note = (channel, text, clientId) =>
        swarm.chat.send(run, { channel, text, clientId, action: 'guidance' });
      note(a, '仅甲队可见的内部要求', 'private-team-alpha');
      note(b, '仅乙队可见的内部要求', 'private-team-beta');
      note('all', '全部交付保留记录编号', 'global-scale-note');
      for (let i = 0; i < 5; i++) {
        const victim = await until(() =>
          run.bees.find(
            (bee) =>
              bee.status === 'online' &&
              bee.taskId &&
              run.tasks.find((t) => t.id === bee.taskId)?.kind === 'brief-work',
          ),
        );
        swarm.control(run, 'exit', victim.id);
      }
      swarm.control(run, 'hold', 'work-257');
      await until(
        () => run.tasks.filter((t) => t.status === 'done').length >= 40,
      );
      swarm.control(run, 'pause');
      const paused = run.seq;
      swarm.close();
      swarm = new Swarm(opts);
      run = swarm.runs.get(id);
      assert.equal(run.status, 'paused');
      await sleep(100);
      assert.equal(run.seq, paused);
      swarm.control(run, 'resume');
      swarm.control(run, 'release', 'work-257');
      try {
        await until(() => run.status !== 'running');
      } catch (error) {
        throw Error(error.message + ' ' + JSON.stringify(swarm.metrics(run)), {
          cause: error,
        });
      }
      assert.equal(
        run.status,
        'completed',
        run.tasks.find((t) => t.status === 'failed')?.reason,
      );
      assert.equal(run.tasks.length, 1002);
      assert.equal(run.teams.length, 137);
      assert.ok(run.peakOnline <= 128);
      assert.ok(peakWorkers <= 8);
      assert.ok(run.peakExecuting <= 8);
      assert.equal(swarm.workers.size, 0);
      const events = logs(swarm, id),
        deliveries = new Map();
      for (const e of events)
        if (e.kind === 'task.delivered')
          deliveries.set(e.taskId, (deliveries.get(e.taskId) || 0) + 1);
      assert.equal(events.length, run.seq);
      for (let i = 0; i < events.length; i++)
        assert.equal(events[i].seq, i + 1);
      assert.equal(deliveries.size, 1002);
      for (const n of deliveries.values()) assert.equal(n, 1);
      assert.ok(events.filter((e) => e.kind === 'bee.lost').length >= 5);
      for (const [team, own, other] of [
        [a, '仅甲队', '仅乙队'],
        [b, '仅乙队', '仅甲队'],
      ]) {
        const task = run.tasks.filter((t) => t.teamId === team).at(-1);
        const context = readFileSync(
          join(
            folder,
            'workspaces',
            id,
            task.id,
            String(task.attempt),
            'conversation.json',
          ),
          'utf8',
        );
        assert.ok(context.includes(own));
        assert.ok(!context.includes(other));
        assert.ok(context.includes('全部交付保留记录编号'));
      }
      assert.equal(run.tasks.at(-1).result.sources.length, 1000);
      assert.ok(swarm.store.stats.snapshots < swarm.store.stats.events);
      ctx.diagnostic(
        JSON.stringify({
          tasks: run.tasks.length,
          teams: run.teams.length - 1,
          events: run.seq,
          peakWorkers,
          retries: swarm.metrics(run).retries,
          elapsedMs: run.finishedAt - run.createdAt,
          snapshotWrites: swarm.store.stats.snapshots,
          eventWrites: swarm.store.stats.events,
        }),
      );
    } finally {
      clearInterval(sampler);
      swarm.close();
      if (
        dirname(folder) === root &&
        folder.startsWith(join(root, 'test-scale-'))
      )
        rmSync(folder, {
          recursive: true,
          force: true,
          maxRetries: 6,
          retryDelay: 150,
        });
    }
  },
);

test(
  '单个执行器跨运行复用，原成员退出不影响新任务及私有上下文',
  { timeout: 30000 },
  async () => {
    mkdirSync(root, { recursive: true });
    const folder = mkdtempSync(join(root, 'test-pool-'));
    const swarm = new Swarm({
      dataDir: folder,
      pace: 60,
      tickMs: 15,
      recoverMs: 25,
      workerLimit: 1,
    });
    try {
      const steps = Array.from({ length: 8 }, (_, i) => ({
        team: ['执行组'],
        title: '核查 ' + i,
        after: [],
      }));
      const a = swarm.create({
        mode: 'local',
        goal: '分析甲侧材料',
        material: '甲侧私有材料甲',
        steps,
        capacity: 4,
      });
      const b = swarm.create({
        mode: 'local',
        goal: '分析乙侧材料',
        material: '乙侧私有材料乙',
        steps,
        capacity: 4,
      });
      await until(
        () => b.tasks[0].status === 'running' && a.tasks[0].status === 'done',
      );
      const former = a.bees.find(
        (bee) => bee.role === 'queen' && bee.status === 'online',
      );
      assert.ok(former);
      assert.equal(swarm.workers.has(a.id + former.id), false);
      swarm.control(a, 'exit', former.id);
      await until(() => a.status === 'completed' && b.status === 'completed');
      assert.equal(b.tasks[0].attempt, 1);
      for (const [run, own, other] of [
        [a, '甲侧私有材料甲', '乙侧私有材料乙'],
        [b, '乙侧私有材料乙', '甲侧私有材料甲'],
      ])
        for (const task of run.tasks.filter((t) => t.kind === 'brief-work')) {
          assert.ok(task.result.body.includes(own));
          assert.ok(!task.result.body.includes(other));
        }
      assert.ok(swarm.executorAssignments > swarm.executorStarts);
      assert.ok(a.peakExecuting <= 1 && b.peakExecuting <= 1);
    } finally {
      swarm.close();
      if (
        dirname(folder) === root &&
        folder.startsWith(join(root, 'test-pool-'))
      )
        rmSync(folder, {
          recursive: true,
          force: true,
          maxRetries: 6,
          retryDelay: 100,
        });
    }
  },
);

test(
  '多个有积压的运行共享执行槽，空余预算可借用',
  { timeout: 30000 },
  async () => {
    mkdirSync(root, { recursive: true });
    const folder = mkdtempSync(join(root, 'test-fair-'));
    const swarm = new Swarm({
      dataDir: folder,
      pace: 80,
      tickMs: 15,
      recoverMs: 25,
      workerLimit: 4,
    });
    try {
      const steps = Array.from({ length: 80 }, (_, i) => ({
        team: ['处理组'],
        title: '处理 ' + i,
        after: [],
      }));
      const a = swarm.create({
        mode: 'local',
        goal: '第一批处理',
        steps,
        capacity: 16,
      });
      const b = swarm.create({
        mode: 'local',
        goal: '第二批处理',
        steps,
        capacity: 16,
      });
      await until(
        () =>
          swarm.metrics(a).executing === 2 && swarm.metrics(b).executing === 2,
      );
      assert.ok(swarm.workers.size <= 4);
      await until(() => a.status === 'completed' && b.status === 'completed');
      assert.equal(a.tasks.length, 82);
      assert.equal(b.tasks.length, 82);
    } finally {
      swarm.close();
      if (
        dirname(folder) === root &&
        folder.startsWith(join(root, 'test-fair-'))
      )
        rmSync(folder, {
          recursive: true,
          force: true,
          maxRetries: 6,
          retryDelay: 100,
        });
    }
  },
);

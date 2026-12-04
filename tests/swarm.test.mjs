import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { Swarm } from '../server/swarm.mjs';
import { createApp } from '../server/main.mjs';
import { validate, localResult, manifest } from '../server/scenario.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../data');
function testDir(ctx) {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'test-'));
  ctx.after(() => {
    if (dirname(dir) === root && dir.startsWith(join(root, 'test-')))
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 100,
      });
  });
  return dir;
}
async function until(read, timeout = 18000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = read();
    if (result) return result;
    await sleep(15);
  }
  throw Error('等待状态超时');
}
test('接班、动态分队与真实文件交付', async (ctx) => {
  const dataDir = testDir(ctx);
  const swarm = new Swarm({ dataDir, pace: 210, tickMs: 20, recoverMs: 125 });
  try {
    const r = swarm.create({
      mode: 'local',
      count: 6,
      capacity: 4,
      drill: true,
    });
    await until(() => r.status !== 'running');
    assert.equal(r.status, 'completed');
    assert.ok(r.peakOnline <= 4);
    assert.ok(r.teams.some((g) => g.parentId === 'code'));
    const retiredLead = r.bees.find((b) => b.status === 'lost');
    assert.ok(retiredLead.successor);
    const split = r.tasks.find((t) => t.id === 'split');
    assert.equal(split.attempt, 2);
    assert.equal(split.previousOwner, retiredLead.id);
    const log = swarm.store.events(r.id);
    assert.deepEqual(
      log.map((e) => e.seq),
      Array.from({ length: r.seq }, (_, i) => i + 1),
    );
    assert.ok(
      log.some((e) => e.kind === 'task.reassigned' && e.taskId === split.id),
    );
    for (const t of r.tasks)
      assert.equal(
        log.filter(
          (e) =>
            e.taskId === t.id &&
            ['task.delivered', 'fact.published'].includes(e.kind),
        ).length,
        1,
      );
    const file = JSON.parse(
      readFileSync(
        join(
          dataDir,
          'workspaces',
          r.id,
          'module-payments',
          '1',
          'output.json',
        ),
      ),
    );
    assert.equal(file.config.timeoutMs, 8000);
    assert.ok(!('timeoutSeconds' in file.config));
    const delivery = join(dataDir, 'workspaces', r.id, 'delivery');
    assert.equal(
      JSON.parse(readFileSync(join(delivery, 'modules', 'search.json')))
        .timeoutMs,
      1500,
    );
    assert.match(
      readFileSync(join(delivery, 'README.md'), 'utf8'),
      /timeoutMs/,
    );
    assert.deepEqual(r.tasks.find((t) => t.kind === 'verify').result, {
      checked: 6,
      passed: true,
    });
  } finally {
    swarm.close();
  }
});
test('人工阻塞、低预算与服务重启后的继续执行', async (ctx) => {
  const dataDir = testDir(ctx);
  const opts = { dataDir, pace: 110, tickMs: 15, recoverMs: 75 };
  let swarm = new Swarm(opts);
  try {
    let r = swarm.create({ mode: 'local', count: 3, capacity: 2 });
    await until(() =>
      r.tasks.some((t) => t.id === 'contract' && t.status === 'running'),
    );
    swarm.control(r, 'hold', 'contract');
    await until(
      () => r.tasks.find((t) => t.id === 'docs')?.status === 'blocked',
    );
    const before = r.seq;
    const id = r.id;
    swarm.close();
    swarm = new Swarm(opts);
    r = swarm.runs.get(id);
    assert.ok(r.tasks.find((t) => t.id === 'contract').held);
    assert.ok(r.seq > before);
    swarm.control(r, 'release', 'contract');
    await until(() => r.status !== 'running');
    assert.equal(r.status, 'completed');
    assert.equal(r.peakOnline, 2);
    assert.equal(
      r.tasks.filter((t) => t.kind === 'module' && t.status === 'done').length,
      3,
    );
    assert.ok(
      swarm.store.events(id, before).some((e) => e.kind === 'run.recovered'),
    );
    assert.equal(r.bees.filter((b) => b.status === 'online').length, 0);
  } finally {
    swarm.close();
  }
});
test('HTTP 快照、SSE 补读、产物下载和历史', async (ctx) => {
  const app = createApp({
    dataDir: testDir(ctx),
    pace: 50,
    tickMs: 12,
    recoverMs: 80,
    harness: false,
  });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/runs';
  const post = (url, data) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  try {
    assert.equal((await post(base, { mode: 'harness' })).status, 400);
    const noModel = await post(base, {});
    assert.equal(noModel.status, 400);
    assert.match((await noModel.json()).error, /模型执行尚未配置/);
    assert.equal(app.swarm.runs.size, 0);
    const configuration = await (
      await fetch(base.replace(/runs$/, 'config'))
    ).json();
    assert.equal(configuration.harness, false);
    assert.equal(typeof configuration.model, 'string');
    assert.ok(configuration.modelIssue);
    const res = await post(base, {
      mode: 'local',
      name: '联调',
      count: 2,
      capacity: 3,
    });
    const item = await res.json();
    assert.equal(res.status, 201);
    await until(() => app.swarm.runs.get(item.id).status === 'completed');
    const endpoint = base + '/' + item.id;
    const r = await (await fetch(endpoint)).json();
    assert.equal(r.telemetry.tasks, r.tasks.length);
    assert.equal(r.telemetry.executing, 0);
    assert.equal(r.telemetry.models.active, 0);
    assert.equal(r.telemetry.models.instrumented, true);
    const events = await (
      await fetch(endpoint + '/events?after=2&limit=2')
    ).json();
    assert.deepEqual(
      events.map((e) => e.seq),
      [3, 4],
    );
    const abort = new AbortController();
    const stream = await fetch(endpoint + '/stream?after=0', {
      headers: { 'Last-Event-ID': String(r.seq - 2) },
      signal: abort.signal,
    });
    const reader = stream.body.getReader();
    const dec = new TextDecoder();
    let data = '';
    while (!data.includes('id: ' + r.seq + '\n'))
      data += dec.decode((await reader.read()).value);
    abort.abort();
    assert.ok(data.includes('id: ' + (r.seq - 1) + '\n'));
    assert.ok(!data.includes('id: 1\n'));
    assert.equal(
      (await (await fetch(endpoint + '/artifacts/module-payments')).json())
        .config.timeoutMs,
      8000,
    );
    assert.equal((await (await fetch(base)).json())[0].id, item.id);
  } finally {
    await app.close();
  }
});
test('验收拒绝重复分配和错误换算', () => {
  const input = { modules: manifest(2), capacity: 6 };
  assert.throws(() =>
    validate('split', input, {
      groups: [{ name: '甲', ids: ['orders', 'orders'] }],
    }),
  );
  const data = {
    file: input.modules[0],
    contract: { from: 'timeoutSeconds', to: 'timeoutMs', factor: 1000 },
  };
  const result = localResult('module', data);
  result.config.timeoutMs = 8;
  assert.throws(() => validate('module', data, result));
});

test('同一数据目录只允许一个调度器接管任务', (ctx) => {
  const dataDir = testDir(ctx);
  const first = new Swarm({ dataDir, pace: 30 });
  try {
    const r = first.create({ mode: 'local', count: 1, capacity: 2 });
    const revision = r.seq;
    assert.throws(() => new Swarm({ dataDir }), /已有蜂巢服务/);
    assert.equal(r.seq, revision);
    assert.equal(r.bees.filter((bee) => bee.status === 'lost').length, 0);
  } finally {
    first.close();
  }
});

test('不同目标产生不同团队，频道隔离、幂等中断和暂停重启后继续', async (ctx) => {
  const dataDir = testDir(ctx),
    opts = { dataDir, pace: 340, tickMs: 18, recoverMs: 65 };
  let swarm = new Swarm(opts);
  const steps = [
    { team: ['编辑部', '采访'], title: '汇编原话' },
    { team: ['核查'], title: '核对出处', after: [1] },
  ];
  try {
    assert.throws(
      () =>
        swarm.create({
          mode: 'local',
          goal: '无效依赖',
          steps: [{ team: ['编辑'], title: '任务', after: [1] }],
        }),
      /前序/,
    );
    let r = swarm.create({
      mode: 'local',
      workflow: 'brief',
      goal: '完成一次访谈简报',
      material: '访谈记录：每周二开放。',
      steps,
      review: true,
    });
    const id = r.id;
    await until(
      () => r.tasks.find((t) => t.id === 'work-1')?.status === 'running',
    );
    const t = r.tasks.find((t) => t.id === 'work-1'),
      team = t.teamId,
      other = r.tasks.find((t) => t.id === 'work-2').teamId;
    assert.equal(
      r.teams.find((g) => g.id === r.teams.find((g) => g.id === team).parentId)
        .name,
      '编辑部',
    );
    const send = (clientId, action, text = '', channel = 'all', taskId = '') =>
      swarm.chat.send(r, { clientId, action, text, channel, taskId });
    send('private-note-a', 'say', '频道内部草稿', team);
    send('brief-global', 'guidance', '标注观察日期');
    const note = send('hold-task-1', 'hold', '保留受访者原话', team, t.id);
    const seq = r.seq;
    assert.equal(
      send('hold-task-1', 'hold', '保留受访者原话', team, t.id).seq,
      note.seq,
    );
    assert.equal(r.seq, seq);
    assert.throws(
      () => send('hold-task-1', 'hold', '替换内容', team, t.id),
      /其他内容/,
    );
    assert.throws(
      () => send('invalid-peer', 'release', '', other, t.id),
      /当前频道/,
    );
    assert.equal(r.seq, seq);
    send('pause-whole', 'pause');
    assert.equal(r.status, 'paused');
    assert.equal(r.bees.filter((b) => b.status === 'online').length, 0);
    swarm.close();
    swarm = new Swarm(opts);
    r = swarm.runs.get(id);
    assert.equal(r.status, 'paused');
    const pausedSeq = r.seq;
    await sleep(120);
    assert.equal(r.seq, pausedSeq);
    send('resume-whole', 'resume');
    send('release-task', 'release', '', team, t.id);
    await until(() => r.tasks.find((t) => t.id === 'work-2').status === 'done');
    assert.equal(r.status, 'running');
    assert.equal(r.tasks.find((t) => t.id === 'report').held, true);
    send('approve-report', 'release', '确认汇总', 'all', 'report');
    await until(() => r.status === 'completed');
    const logs = swarm.store.events(id, 0, 2000);
    assert.equal(
      logs.filter((e) => e.taskId === 'work-1' && e.kind === 'task.delivered')
        .length,
      1,
    );
    assert.ok(
      logs.some(
        (e) =>
          e.kind === 'chat.message' &&
          e.data.fromTeamId === team &&
          e.data.channel === other,
      ),
    );
    const read = (task) =>
      JSON.parse(
        readFileSync(
          join(
            dataDir,
            'workspaces',
            id,
            task.id,
            String(task.attempt),
            'conversation.json',
          ),
          'utf8',
        ),
      );
    const x = r.tasks.find((t) => t.id === 'work-1'),
      y = r.tasks.find((t) => t.id === 'work-2');
    assert.equal(x.attempt, 2);
    assert.match(x.result.body, /保留受访者原话/);
    assert.match(x.result.body, /标注观察日期/);
    assert.ok(read(x).some((m) => m.text === '频道内部草稿'));
    assert.ok(!read(y).some((m) => m.text === '频道内部草稿'));
    assert.deepEqual(r.tasks.at(-1).result.sources, ['work-1', 'work-2']);
    const otherRun = swarm.create({
      mode: 'local',
      goal: '整理园区开放时间。核对活动报名须知。',
      capacity: 2,
    });
    await until(() => otherRun.status === 'completed');
    assert.ok(otherRun.teams.some((g) => g.name.includes('园区')));
    assert.ok(!otherRun.teams.some((g) => g.name === '编辑部'));
    assert.equal(
      otherRun.tasks.filter((t) => t.kind === 'brief-work').length,
      2,
    );
  } finally {
    swarm.close();
  }
});

test('成员向操作者提问，重启后仍等待回答，重复发送只交付一次', async (ctx) => {
  const opts = { dataDir: testDir(ctx), pace: 125, tickMs: 18, recoverMs: 70 };
  let swarm = new Swarm(opts);
  try {
    let run = swarm.create({
      mode: 'local',
      workflow: 'brief',
      goal: '确认场地并制作安排',
      steps: [
        { team: ['会务组'], title: '确认容量', question: '场地能容纳多少人？' },
      ],
    });
    const id = run.id;
    await until(() => run.tasks.find((t) => t.id === 'work-1')?.awaitingHuman);
    swarm.close();
    swarm = new Swarm(opts);
    run = swarm.runs.get(id);
    const task = run.tasks.find((t) => t.id === 'work-1');
    assert.equal(task.awaitingHuman, '场地能容纳多少人？');
    assert.equal(task.held, true);
    const before = run.seq;
    const reply = (clientId, text) =>
      swarm.chat.send(run, {
        clientId,
        text,
        channel: task.teamId,
        taskId: task.id,
        action: 'release',
      });
    assert.throws(() => reply('empty-answer', ''), /回答/);
    assert.equal(run.seq, before);
    const response = reply('venue-answer', '最终按 24 人安排。');
    assert.equal(reply('venue-answer', '最终按 24 人安排。').seq, response.seq);
    await until(() => run.status === 'completed');
    assert.deepEqual(task.answers, [
      { question: '场地能容纳多少人？', answer: '最终按 24 人安排。' },
    ]);
    assert.equal(task.attempt, 2);
    assert.match(task.result.body, /最终按 24 人安排/);
    const logs = swarm.store
      .events(id, 0, 1000)
      .filter((e) => e.taskId === task.id);
    assert.equal(
      logs.filter(
        (e) =>
          e.kind === 'chat.message' &&
          e.data.purpose === 'question' &&
          e.data.channel === task.teamId,
      ).length,
      1,
    );
    for (const kind of ['task.question', 'task.answered', 'task.delivered'])
      assert.equal(logs.filter((e) => e.kind === kind).length, 1, kind);
  } finally {
    swarm.close();
  }
});

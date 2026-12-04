import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  if (!process.argv[i].startsWith('--') || !process.argv[i + 1])
    throw Error('参数需要 --名称 值');
  args.set(process.argv[i].slice(2), process.argv[i + 1]);
}
const mode = args.get('mode') || 'local';
const count = Number(args.get('tasks') || (mode === 'harness' ? 64 : 1000));
const teamCount = Number(args.get('teams') || (mode === 'harness' ? 8 : 128));
const capacity = Number(args.get('capacity') || 256);
const faultTarget = Number(args.get('faults') || 0);
const base = args.get('url') || 'http://127.0.0.1:4367';
for (const [name, value, min, max] of [
  ['tasks', count, 1, 1024],
  ['teams', teamCount, 1, 256],
  ['capacity', capacity, 2, 1024],
  ['faults', faultTarget, 0, 8],
])
  if (!Number.isInteger(value) || value < min || value > max)
    throw Error(name + ' 范围无效');
assert.ok(['local', 'harness'].includes(mode));
const request = async (path, payload) => {
  const response = await fetch(
    base + '/api/' + path,
    payload === undefined
      ? undefined
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
  );
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '请求失败 ' + response.status);
  return data;
};
const config = await request('config');
if (mode === 'harness' && !config.harness)
  throw Error(config.modelIssue || '模型执行未配置');
assert.ok(config.maximumTasks >= count, '请先启动支持千任务的新版后端');
const categories = [
  '登录',
  '支付',
  '性能',
  '权限',
  '搜索',
  '通知',
  '导入',
  '无障碍',
];
const problems = [
  '验证码过期后缺少重新获取入口',
  '支付重试后订单状态显示滞后',
  '列表滚动出现明显卡顿',
  '只读成员仍能看到编辑入口',
  '搜索结果未突出显示命中关键词',
  '夜间收到重复的消息通知',
  '导入失败时没有指明错误行号',
  '键盘焦点无法进入弹出窗口',
];
const material = Array.from(
  { length: count },
  (_, i) =>
    'F' +
    String(i + 1).padStart(4, '0') +
    ' 用户反馈：' +
    problems[i % problems.length] +
    '，发生在第' +
    ((i % 3) + 1) +
    '次操作。',
).join('\n');
if (mode === 'harness' && material.length > 9000)
  throw Error('反馈材料超过9000字，请减少 --tasks');
const steps = Array.from({ length: count }, (_, i) => ({
  team: [
    '部门' + (((i % teamCount) % 8) + 1),
    '执行组' + ((i % teamCount) + 1),
  ],
  title:
    mode === 'harness'
      ? '分析 F' +
        String(i + 1).padStart(4, '0') +
        ' ' +
        categories[i % 8] +
        '反馈'
      : '核对记录 ' + String(i + 1).padStart(4, '0'),
  after:
    i >= (mode === 'harness' ? 16 : teamCount)
      ? [i - (mode === 'harness' ? 16 : teamCount) + 2]
      : [],
}));
const goal =
  mode === 'harness'
    ? '按指定分工分析用户反馈。每项任务只分析标题指定编号的一条反馈，正文不超过80字，写出问题类别与具体改进建议，并标明反馈编号。可以自行提出建议，无需额外人工确认。最终按8类汇总共同问题和优先改进项，正文控制在1200字以内，sources保留所有交付任务ID。'
    : '核对所有记录编号并汇总';
const created = args.has('run')
  ? await request('runs/' + args.get('run'))
  : await request('runs', {
      name:
        (mode === 'harness' ? '模型规模验证' : '千任务调度压测') +
        ' · ' +
        count +
        ' 项',
      workflow: 'brief',
      mode,
      autonomy: false,
      goal,
      steps,
      material: mode === 'harness' ? material : '',
      capacity,
      pace: 120,
    });
const id = created.id,
  path = 'runs/' + id,
  latencies = [],
  injected = new Set();
console.log(
  JSON.stringify({
    stage: 'created',
    id,
    mode,
    count,
    url: base + '/?view=legacy&run=' + id,
  }),
);
let globalPeakExecutors = 0,
  peakQueue = 0,
  peakRSS = 0,
  previous = 0,
  run;
const deadline = Date.now() + 900000;
while (Date.now() < deadline) {
  const before = performance.now();
  run = await request(path);
  latencies.push(performance.now() - before);
  const m = run.telemetry;
  assert.ok(m, '运行接口缺少负载指标，请加载新版后端');
  globalPeakExecutors = Math.max(globalPeakExecutors, m.executionPool.live);
  peakQueue = Math.max(peakQueue, m.models.queued);
  peakRSS = Math.max(peakRSS, m.memory?.rssBytes || 0);
  if (Date.now() - previous > 5000) {
    previous = Date.now();
    console.log(
      JSON.stringify({
        stage: 'progress',
        done: m.statuses.done || 0,
        total: m.tasks,
        executing: m.executing,
        modelActive: m.models.active,
        modelQueue: m.models.queued,
        retries: m.retries,
      }),
    );
  }
  if (run.status === 'failed')
    throw Error(
      '运行失败 ' +
        JSON.stringify(
          run.tasks
            .filter((t) => t.status === 'failed')
            .map((t) => ({ id: t.id, reason: t.reason })),
        ),
    );
  const question = run.tasks.find((t) => t.awaitingHuman);
  if (question)
    throw Error('材料完整的反馈分析任务出现待人工确认项 ' + question.name);
  if (injected.size < faultTarget && (m.statuses.done || 0) > 1) {
    const victim = run.tasks
      .filter(
        (t) =>
          t.kind === 'brief-work' &&
          t.status === 'running' &&
          t.owner &&
          !injected.has(t.id) &&
          (mode === 'local' || t.modelStartedAt),
      )
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (victim) {
      await request(path + '/control', { op: 'exit', id: victim.owner });
      const checked = await request(path);
      if (
        (checked.tasks.find((t) => t.id === victim.id)?.failures || 0) >
        (victim.failures || 0)
      )
        injected.add(victim.id);
      console.log(
        JSON.stringify({ stage: 'fault', task: victim.id, bee: victim.owner }),
      );
    }
  }
  if (run.status === 'completed') break;
  await sleep(250);
}
assert.equal(run.status, 'completed', '等待超时');
assert.equal(run.mode, mode);
assert.equal(run.tasks.length, count + 2);
assert.equal(injected.size, faultTarget, '未完成指定次数的故障注入');
const events = [];
let cursor = 0;
while (cursor < run.seq) {
  const page = await request(path + '/events?after=' + cursor + '&limit=2000');
  assert.ok(page.length);
  events.push(...page);
  cursor = page.at(-1).seq;
}
const delivered = new Map(),
  modelTasks = new Set();
for (const e of events) {
  if (e.kind === 'task.delivered')
    delivered.set(e.taskId, (delivered.get(e.taskId) || 0) + 1);
  if (e.kind === 'model.finished' && e.taskId) modelTasks.add(e.taskId);
}
assert.equal(events.length, run.seq);
events.forEach((e, i) => assert.equal(e.seq, i + 1));
assert.equal(delivered.size, count + 2);
for (const n of delivered.values()) assert.equal(n, 1, '出现重复交付');
assert.equal(
  run.tasks.find((t) => t.id === 'report').result.sources.length,
  count,
);
if (mode === 'harness')
  for (const task of run.tasks)
    assert.ok(modelTasks.has(task.id), '此任务缺少模型完成事件 ' + task.id);
const metric = run.telemetry;
assert.ok(metric.peakExecuting <= metric.executionLimit);
assert.ok(metric.models.peak <= metric.models.limit);
latencies.sort((a, b) => a - b);
const result = {
  id,
  url: base + '/?view=legacy&run=' + id,
  mode,
  model: run.model || null,
  businessTasks: count,
  taskCount: run.tasks.length,
  teamCount: run.teams.length - 1,
  events: run.seq,
  elapsedMs: metric.elapsedMs,
  peakLogicalMembers: run.peakOnline,
  peakExecuting: metric.peakExecuting,
  workerLimit: metric.executionLimit,
  modelLimit: metric.models.limit,
  peakModels: metric.models.peak,
  peakObservedModelQueue: peakQueue,
  modelCallsStarted: metric.models.started,
  modelResponses: metric.models.completed,
  modelErrors: metric.models.failed,
  modelP95Ms: metric.models.p95Ms,
  retries: metric.retries,
  injectedFaults: injected.size,
  duplicateDeliveries: 0,
  missingDeliveries: 0,
  globalPeakExecutors,
  sampleIntervalMs: 250,
  coordinatorPeakRSSBytes: peakRSS,
  httpP95Ms: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
  firstHandoff: events.find(
    (e) => e.kind === 'chat.message' && e.data.fromTeamId,
  )?.seq,
  status: run.status,
  measuredAt: new Date().toISOString(),
};
await mkdir('data/benchmarks', { recursive: true });
await writeFile(
  join('data/benchmarks', id + '.json'),
  JSON.stringify(result, null, 2) + '\n',
);
console.log(JSON.stringify({ stage: 'completed', ...result }));

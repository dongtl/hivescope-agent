import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Swarm } from '../server/swarm.mjs';
import { brief } from '../server/brief.mjs';
const root = join(
  resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  'data',
);
function fixture(overrides = {}) {
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, 'test-autonomy-'));
  const s = new Swarm({
    dataDir: folder,
    pace: 0,
    tickMs: 60000,
    recoverMs: 10,
  });
  const assign = s.assign;
  s.assign = () => {};
  const r = s.create({
    mode: 'local',
    capacity: 8,
    goal: '完成材料分析并核验',
    autonomy: { enabled: true, reviewDeliveries: false, ...overrides },
    steps: [
      { team: ['研究组'], title: '研究结论' },
      { team: ['材料组'], title: '材料底稿' },
      { team: ['核验组'], title: '核对结论', after: [1] },
      { team: ['写作组'], title: '形成报告', after: [3] },
    ],
    teamInputs: [
      { team: ['研究组'], text: '研究私有' },
      { team: ['材料组'], text: '材料私有' },
    ],
  });
  s.atomic(() =>
    s.deliver(r, s.task(r, 'plan'), r.bees[0], { steps: r.input.steps }),
  );
  const close = () => {
    s.close();
    if (
      dirname(folder) === root &&
      folder.startsWith(join(root, 'test-autonomy-'))
    )
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  };
  const create = (source, raw) =>
    s.atomic(() =>
      s.coordination.create(
        r,
        { reason: '需要核对新事实', acceptance: '给出可复核的依据', ...raw },
        source,
      ),
    );
  const decide = (q, d, team = q.toTeamId) =>
    s.atomic(() => {
      s.coordination.cancelJob(r, q);
      s.coordination.decide(
        r,
        q,
        { message: '已确认具体执行条件', ...d },
        { teamId: team, source: 'local' },
      );
    });
  return { s, r, folder, close, create, decide, assign };
}
function delivered(s, r, id, body = '已核对的成果') {
  s.atomic(() =>
    s.deliver(r, s.task(r, id), null, {
      title: s.task(r, id).name,
      body,
      handoff: '完成交接',
    }),
  );
}
test('定向求助只共享请求与答复，原始团队材料保持隔离', () => {
  const f = fixture();
  try {
    const { s, r, create, decide } = f;
    const q = create('work-1', { kind: 'help', targetTeamId: 'group-2' });
    assert.equal(s.task(r, 'work-1').waitingOn, q.id);
    const input = s.coordination.input(r, s.task(r, q.currentJobId));
    assert.deepEqual(input.ownMaterial, ['材料私有']);
    assert.ok(!JSON.stringify(input).includes('研究私有'));
    assert.deepEqual(brief.input(r, s.task(r, 'work-1')).ownMaterial, [
      '研究私有',
    ]);
    assert.ok(
      !JSON.stringify(brief.input(r, s.task(r, 'work-1'))).includes('材料私有'),
    );
    decide(q, { decision: 'answer', message: '明确共享的核验事实是42' });
    assert.equal(q.status, 'completed');
    assert.equal(s.task(r, 'work-1').waitingOn, undefined);
    assert.match(brief.input(r, s.task(r, 'work-1')).peerReplies[0].text, /42/);
    const events = s.store.chatContext(r.id, 'group-3');
    assert.ok(!events.some((e) => e.data.requestId === q.id));
  } finally {
    f.close();
  }
});
test('接收团队可以补做真实任务，原任务等待补做成果后继续', () => {
  const f = fixture();
  try {
    const { s, r, create, decide } = f;
    const q = create('work-1', { kind: 'help', targetTeamId: 'group-2' });
    decide(q, {
      decision: 'approve',
      plan: [
        { team: ['材料组'], title: '核对原始编号', after: [] },
        { team: ['材料组'], title: '复核出处', after: [1] },
      ],
    });
    assert.equal(q.status, 'working');
    assert.equal(q.workIds.length, 2);
    assert.ok(q.workIds.every((id) => s.task(r, id).teamId === 'group-2'));
    assert.ok(q.workIds.every((id) => s.task(r, 'work-1').deps.includes(id)));
    assert.ok(!s.task(r, q.workIds[0]).deps.includes('work-1'));
    delivered(s, r, q.workIds[0]);
    delivered(s, r, q.workIds[1]);
    s.atomic(() => s.coordination.tick(r, Date.now()));
    assert.equal(q.stage, 'compose');
    decide(q, {
      decision: 'answer',
      message: '两个补做任务均确认编号42来自原始记录',
    });
    assert.equal(q.status, 'completed');
    assert.equal(s.task(r, 'work-1').waitingOn, undefined);
  } finally {
    f.close();
  }
});
test('局部分解保留原任务汇总屏障，拒绝循环、过深和越界分工', () => {
  const f = fixture();
  try {
    const { s, r, create, decide } = f;
    const q = create('work-1', {
      kind: 'split',
      plan: [
        { team: ['取证一队'], title: '核对来源A', after: [] },
        { team: ['取证二队'], title: '核对来源B', after: [] },
      ],
    });
    decide(q, { decision: 'approve' });
    const source = s.task(r, 'work-1');
    assert.equal(source.delegated, true);
    assert.equal(q.workIds.length, 2);
    assert.ok(q.workIds.every((id) => source.deps.includes(id)));
    assert.ok(q.workIds.every((id) => !s.task(r, id).deps.includes(source.id)));
    assert.ok(s.task(r, 'work-3').deps.includes('work-1'));
    assert.throws(
      () =>
        s.coordination.assertDag(
          new Map([
            ['a', ['b']],
            ['b', ['a']],
          ]),
        ),
      /循环/,
    );
    assert.throws(
      () =>
        s.coordination.validatePlan(r, q, [
          { team: ['x'], title: 'bad', after: [1] },
        ]),
      /前序/,
    );
    source.delegationDepth = 4;
    assert.throws(
      () =>
        s.coordination.validatePlan(r, q, [
          { team: ['x'], title: 'bad', after: [] },
        ]),
      /深度/,
    );
  } finally {
    f.close();
  }
});
test('返工使已交付和执行中的下游结果升版，旧请求与旧验收失效', () => {
  const f = fixture();
  try {
    const { s, r, create, decide } = f;
    delivered(s, r, 'work-1', '版本1成果');
    delivered(s, r, 'work-3', '使用版本1的核验');
    const previous = create('work-4', {
      kind: 'help',
      targetTeamId: 'group-2',
    });
    const t = s.task(r, 'work-4');
    t.inputVersions = { 'work-3': 1 };
    const q = create('work-3', {
      kind: 'revision',
      targetTaskId: 'work-1',
      targetRevision: 1,
    });
    decide(q, { decision: 'approve' });
    assert.equal(q.status, 'completed');
    for (const id of ['work-1', 'work-3', 'work-4', 'report'])
      assert.equal(s.task(r, id).revision, 2);
    assert.equal(s.task(r, 'work-1').result, null);
    assert.equal(s.task(r, 'work-1').history[0].result.body, '版本1成果');
    assert.equal(previous.status, 'superseded');
    assert.equal(s.coordination.inputsCurrent(r, t), false);
    assert.throws(
      () =>
        create('work-3', {
          kind: 'revision',
          targetTaskId: 'work-1',
          targetRevision: 1,
        }),
      /已更新/,
    );
  } finally {
    f.close();
  }
});
test('下游拒绝草稿后由生产团队接受返工，批准前不发布结果', () => {
  const f = fixture({ reviewDeliveries: true });
  try {
    const { s, r, decide } = f,
      source = s.task(r, 'work-1');
    const b = s.atomic(() => s.available(r, source.teamId));
    source.owner = b.id;
    b.taskId = source.id;
    s.atomic(() =>
      s.coordination.review(r, source, b, {
        title: source.name,
        body: '缺少证据的结论',
        handoff: '草稿',
      }),
    );
    const q = r.requests[0];
    assert.equal(source.status, 'reviewing');
    assert.equal(source.result, null);
    assert.equal(q.toTeamId, 'group-3');
    decide(q, {
      decision: 'counter',
      message: '结论没有来源，必须补充原始记录',
    });
    assert.equal(q.stage, 'rework');
    assert.equal(q.toTeamId, 'group-1');
    decide(q, { decision: 'approve', message: '接受返工并补齐引用' });
    assert.equal(q.status, 'completed');
    assert.equal(source.revision, 2);
    assert.equal(source.draft, null);
    assert.match(source.corrections[0].text, /补齐引用/);
    s.atomic(() =>
      s.coordination.review(r, source, b, {
        title: source.name,
        body: '记录42已引用',
        handoff: '修正完成',
      }),
    );
    const second = r.requests.at(-1);
    decide(second, { decision: 'approve', message: '记录可核对，验收通过' });
    assert.equal(source.status, 'done');
    assert.equal(source.result.body, '记录42已引用');
  } finally {
    f.close();
  }
});
test('增员受全局与团队预算约束，借调的是实际空闲成员并能归还', () => {
  const f = fixture({ initialMembers: 1, maxMembers: 3 });
  try {
    const { s, r, create, decide } = f;
    const donor = s.atomic(() => s.available(r, 'group-2'));
    const q = create('work-1', {
      kind: 'staff',
      count: 1,
      donorTeamId: 'group-2',
      plan: [{ team: ['研究组'], title: '并行核对', after: [] }],
    });
    decide(q, { decision: 'approve', donorTeamId: 'group-2' });
    assert.equal(q.stage, 'staff-lender');
    assert.equal(q.toTeamId, 'group-2');
    decide(q, { decision: 'approve' });
    assert.equal(donor.teamId, 'group-1');
    assert.equal(donor.loan.homeTeamId, 'group-2');
    assert.ok(q.memberIds.includes(donor.id));
    assert.ok(r.bees.filter((b) => b.status === 'online').length <= r.capacity);
    s.atomic(() => s.coordination.returnBee(r, donor, '测试工作完成'));
    assert.equal(donor.teamId, 'group-2');
    assert.equal(donor.loan, undefined);
    assert.equal(s.coordination.canSpawn(r, 'group-2'), false);
    const q2 = create('work-3', {
      kind: 'staff',
      count: 8,
      plan: [{ team: ['核验组'], title: '并行复核', after: [] }],
    });
    decide(q2, { decision: 'approve' });
    assert.equal(q2.toTeamId, 'hive');
    assert.equal(q2.escalated, true);
  } finally {
    f.close();
  }
});
test('多轮分歧上报蜂后，人工裁决检查版本并支持幂等重试', () => {
  const f = fixture({ maxRounds: 2 });
  try {
    const { s, r, create, decide } = f;
    const q = create('work-1', { kind: 'conflict', targetTeamId: 'group-2' });
    decide(q, { decision: 'counter', message: '建议先定义证据标准' });
    decide(q, { decision: 'counter', message: '现有标准仍有分歧' });
    assert.equal(q.toTeamId, 'hive');
    assert.equal(q.escalated, true);
    decide(q, {
      decision: 'human',
      message: '两个标准需要操作者取舍',
      question: '采用哪个标准？',
    });
    assert.equal(q.status, 'human');
    const version = q.version;
    const payload = {
      version,
      clientId: 'operator-0001',
      decision: 'answer',
      message: '以原始记录为准',
    };
    s.atomic(() => s.coordination.respond(r, q.id, payload));
    assert.equal(q.status, 'completed');
    const count = q.responses.length;
    s.atomic(() => s.coordination.respond(r, q.id, payload));
    assert.equal(q.responses.length, count);
    assert.throws(
      () =>
        s.atomic(() =>
          s.coordination.respond(r, q.id, { ...payload, message: '另一标准' }),
        ),
      /不同内容/,
    );
  } finally {
    f.close();
  }
});
test('团队暂停冻结请求时限，其他团队继续；重启保留协商和私有输入', async () => {
  const f = fixture({ requestTimeoutMs: 100 });
  let recovered;
  try {
    const { s, r, create } = f,
      q = create('work-1', { kind: 'help', targetTeamId: 'group-2' }),
      old = q.deadline;
    s.control(r, 'pause-team', 'group-2');
    assert.equal(s.coordination.teamPaused(r, 'group-2'), true);
    assert.equal(s.coordination.teamPaused(r, 'group-3'), false);
    await delay(140);
    s.atomic(() => s.coordination.tick(r, Date.now()));
    assert.equal(q.toTeamId, 'group-2');
    s.control(r, 'resume-team', 'group-2');
    s.atomic(() => s.coordination.tick(r, Date.now()));
    assert.ok(q.deadline > old + 100);
    s.control(r, 'pause');
    const id = r.id;
    s.close();
    recovered = new Swarm({ dataDir: f.folder, pace: 0, tickMs: 60000 });
    const restored = recovered.runs.get(id);
    assert.deepEqual(restored.requests, JSON.parse(JSON.stringify(r.requests)));
    assert.deepEqual(restored.input.teamInputs, r.input.teamInputs);
    recovered.control(restored, 'resume');
    assert.equal(restored.status, 'running');
  } finally {
    recovered?.close();
    if (!f.s.closed) f.s.close();
    if (dirname(f.folder) === root)
      rmSync(f.folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  }
});
test('改变目标先展示的影响范围真实升版，重复操作不重复应用', () => {
  const f = fixture();
  try {
    const { s, r } = f;
    delivered(s, r, 'work-1');
    delivered(s, r, 'work-2');
    const payload = {
      goal: '改为核对不同的事实口径',
      expectedVersion: 1,
      affectedTaskIds: ['work-1'],
      clientId: 'goal-change-0001',
    };
    const q = s.atomic(() => s.coordination.changeGoal(r, payload));
    assert.equal(r.goalVersion, 2);
    assert.equal(s.task(r, 'work-1').revision, 2);
    assert.equal(s.task(r, 'work-2').revision, 1);
    assert.equal(s.task(r, 'work-3').revision, 2);
    assert.equal(s.task(r, 'report').waitingOn, q.id);
    const again = s.atomic(() => s.coordination.changeGoal(r, payload));
    assert.equal(q, again);
    assert.equal(r.goalVersion, 2);
  } finally {
    f.close();
  }
});
test('真实工作进程能完成规则演练的请求验收闭环，未产生重复交付', async () => {
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, 'test-autonomy-'));
  const s = new Swarm({
    dataDir: folder,
    pace: 2,
    tickMs: 15,
    recoverMs: 20,
    workerLimit: 4,
  });
  try {
    const r = s.create({
      mode: 'local',
      capacity: 4,
      goal: '整理资料并交叉复核',
      autonomy: { enabled: true },
      steps: [
        { team: ['资料组'], title: '整理资料' },
        { team: ['核验组'], title: '复核资料', after: [1] },
      ],
    });
    const until = Date.now() + 15000;
    while (r.status === 'running' && Date.now() < until) await delay(20);
    assert.equal(
      r.status,
      'completed',
      JSON.stringify(
        r.tasks.map((t) => ({ id: t.id, status: t.status, reason: t.reason })),
      ),
    );
    assert.equal(r.requests.length, 2);
    assert.ok(r.requests.every((q) => q.status === 'completed'));
    const ev = s.store.events(r.id, 0, 2000),
      deliveries = ev.filter(
        (e) => e.kind === 'task.delivered' && e.taskId.startsWith('work-'),
      );
    assert.equal(deliveries.length, 2);
    assert.equal(new Set(deliveries.map((e) => e.taskId)).size, 2);
  } finally {
    s.close();
    if (dirname(folder) === root)
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  }
});

test('草稿验收回执不清除已领取其他任务的成员，旧任务转交会使下游失效', () => {
  const f = fixture({ reviewDeliveries: true });
  try {
    const { s, r, decide, create } = f,
      source = s.task(r, 'work-1');
    const b = s.atomic(() => s.available(r, source.teamId));
    source.owner = b.id;
    b.taskId = source.id;
    s.atomic(() =>
      s.coordination.review(r, source, b, {
        title: source.name,
        body: '证据完整',
        handoff: '交付',
      }),
    );
    b.taskId = 'another-job';
    decide(r.requests[0], { decision: 'approve' });
    assert.equal(b.taskId, 'another-job');
    b.taskId = null;
    delivered(s, r, 'work-3');
    assert.throws(
      () =>
        create('work-4', {
          kind: 'transfer',
          targetTaskId: 'work-1',
          targetTeamId: 'group-2',
        }),
      /本队/,
    );
    s.atomic(() =>
      s.addSpec(r, {
        id: 'owner-task',
        kind: 'brief-work',
        name: '由原队长转交工作',
        teamId: 'group-1',
        deps: ['plan'],
      }),
    );
    const q = create('owner-task', {
      kind: 'transfer',
      targetTaskId: 'work-1',
      targetTeamId: 'group-2',
    });
    decide(q, { decision: 'approve' });
    assert.equal(source.teamId, 'group-2');
    assert.equal(source.revision, 2);
    assert.equal(q.targetRevision, 2);
    assert.equal(s.task(r, 'work-3').result, null);
  } finally {
    f.close();
  }
});

test('同一任务反复求助有调用上限，过期人工答复与重复请求不会重复应用', () => {
  const f = fixture({ maxRequestsPerTask: 2 });
  try {
    const { s, r, create, decide } = f;
    for (let i = 0; i < 2; i++) {
      const q = create('work-1', {
        kind: 'help',
        targetTeamId: 'group-2',
        reason: '不同求助 ' + i,
      });
      decide(q, { decision: 'answer', message: '已明确答复 ' + i });
    }
    assert.throws(
      () =>
        create('work-1', {
          kind: 'help',
          targetTeamId: 'group-2',
          reason: '超预算',
        }),
      /上限/,
    );
    const raw = {
      kind: 'conflict',
      targetTeamId: 'group-2',
      reason: '两队有分歧',
      acceptance: '明确执行标准',
      clientId: 'request-repeat-0001',
    };
    const q = s.atomic(() => s.coordination.create(r, raw, 'work-3', 'human'));
    assert.equal(
      s.atomic(() => s.coordination.create(r, raw, 'work-3', 'human')),
      q,
    );
    decide(q, { decision: 'human', message: '需要确定标准' });
    assert.throws(
      () =>
        s.atomic(() =>
          s.coordination.respond(r, q.id, {
            version: q.version - 1,
            clientId: 'outdated-0001',
            decision: 'answer',
            message: '按原始记录',
          }),
        ),
      /已经更新/,
    );
    assert.equal(q.status, 'human');
  } finally {
    f.close();
  }
});

test('请求队列满时保留草稿和求助，获得空位后继续且不重新调用执行器', () => {
  for (const kind of ['review', 'help']) {
    const f = fixture({ maxRequests: 1, reviewDeliveries: true });
    try {
      const { s, r, decide } = f,
        one = s.task(r, 'work-1'),
        two = s.task(r, 'work-2');
      const b1 = s.atomic(() => s.available(r, one.teamId)),
        b2 = s.atomic(() => s.available(r, two.teamId));
      one.owner = b1.id;
      b1.taskId = one.id;
      two.owner = b2.id;
      b2.taskId = two.id;
      s.atomic(() =>
        s.coordination.review(r, one, b1, {
          title: one.name,
          body: '完整来源',
          handoff: '完成',
        }),
      );
      s.atomic(() =>
        kind === 'review'
          ? s.coordination.review(r, two, b2, {
              title: two.name,
              body: '保留草稿',
              handoff: '完成',
            })
          : s.coordination.consume(r, two, b2, {
              request: {
                kind: 'help',
                targetTeamId: 'group-3',
                reason: '补充一个已知事实',
                acceptance: '明确事实依据',
              },
            }),
      );
      assert.equal(r.requests.length, 1);
      assert.ok(two.pendingRequest);
      assert.equal(b2.taskId, null);
      assert.equal(two.failures, 0);
      decide(r.requests[0], { decision: 'approve', message: '验收通过' });
      s.atomic(() => s.coordination.tick(r, Date.now()));
      assert.equal(r.requests.length, 2);
      assert.equal(two.pendingRequest, undefined);
      assert.equal(r.requests[1].kind, kind);
      assert.equal(two.attempt, 0);
      assert.equal(
        s.store.all()[0].tasks.find((t) => t.id === two.id).pendingRequest,
        undefined,
      );
    } finally {
      f.close();
    }
  }
});

test('协调成员执行中重启服务后继续原请求，已保存草稿只交付一次', async () => {
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, 'test-autonomy-'));
  let s = new Swarm({ dataDir: folder, pace: 140, tickMs: 15, recoverMs: 20 });
  try {
    const r = s.create({
      mode: 'local',
      capacity: 4,
      goal: '核对两组资料并交付',
      autonomy: { enabled: true },
      steps: [
        { team: ['资料组'], title: '整理资料' },
        { team: ['校验组'], title: '检查资料', after: [1] },
      ],
    });
    const deadline = Date.now() + 10000;
    let pending;
    while (Date.now() < deadline) {
      pending = r.requests.find(
        (q) =>
          q.status === 'negotiating' &&
          s.task(r, q.currentJobId)?.status === 'running',
      );
      if (pending) break;
      await delay(5);
    }
    assert.ok(pending, '需在协调执行中重启');
    const id = r.id,
      qid = pending.id;
    s.close();
    s = new Swarm({ dataDir: folder, pace: 140, tickMs: 15, recoverMs: 20 });
    const restored = s.runs.get(id);
    assert.ok(restored.requests.some((q) => q.id === qid));
    const end = Date.now() + 12000;
    while (restored.status === 'running' && Date.now() < end) await delay(15);
    assert.equal(
      restored.status,
      'completed',
      JSON.stringify(
        restored.tasks.map((t) => ({
          id: t.id,
          status: t.status,
          reason: t.reason,
        })),
      ),
    );
    assert.ok(restored.requests.every((q) => q.status === 'completed'));
    const events = s.store.events(id, 0, 2000);
    assert.ok(events.some((e) => e.kind === 'run.recovered'));
    assert.equal(
      events.filter((e) => e.kind === 'task.delivered' && e.taskId === 'work-1')
        .length,
      1,
    );
    assert.equal(restored.requests.filter((q) => q.id === qid).length, 1);
  } finally {
    s.close();
    if (dirname(folder) === root)
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
  }
});

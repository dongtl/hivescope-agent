import { randomUUID } from 'node:crypto';
import { normalizePlan } from './brief.mjs';

const terminal = new Set(['completed', 'rejected', 'cancelled', 'superseded']);
const kinds = new Set([
  'help',
  'revision',
  'split',
  'staff',
  'transfer',
  'conflict',
  'review',
  'goal',
]);
const nonempty = (x, n = 1800) =>
  typeof x === 'string' && !!x.trim() && x.length <= n;
const online = (b) => b.status === 'online';
const titles = {
  help: '补充求助',
  revision: '返工申请',
  split: '局部拆分',
  staff: '增员申请',
  transfer: '任务转交',
  conflict: '协作分歧',
  review: '交付验收',
  goal: '目标调整',
};
export function autonomyPolicy(options, mode) {
  const raw = options.autonomy;
  if (
    raw !== undefined &&
    typeof raw !== 'boolean' &&
    (!raw || typeof raw !== 'object' || Array.isArray(raw))
  )
    throw Error('自主协作设置无效');
  const p =
    typeof raw === 'object' ? raw : { enabled: raw ?? mode === 'harness' };
  const integer = (key, fallback, min, max) => {
    const v = p[key] ?? fallback;
    if (!Number.isInteger(v) || v < min || v > max)
      throw Error('自主协作参数无效 · ' + key);
    return v;
  };
  const enabled = p.enabled ?? true;
  if (
    typeof enabled !== 'boolean' ||
    (p.reviewDeliveries !== undefined &&
      typeof p.reviewDeliveries !== 'boolean')
  )
    throw Error('协作开关无效');
  const initialMembers = integer('initialMembers', 2, 1, 64),
    maxMembers = integer('maxMembers', 4, 1, 128);
  if (initialMembers > maxMembers)
    throw Error('团队初始名额不能超过自主增员上限');
  return {
    enabled,
    initialMembers,
    maxMembers,
    reviewDeliveries: p.reviewDeliveries ?? true,
    maxRounds: integer('maxRounds', 2, 1, 5),
    requestTimeoutMs: integer('requestTimeoutMs', 180000, 100, 3600000),
    maxDepth: integer('maxDepth', 4, 1, 6),
    maxRequests: integer('maxRequests', 64, 1, 256),
    maxRequestsPerTask: integer('maxRequestsPerTask', 8, 1, 32),
  };
}
export const coordinationInstruction =
  '你是蜂群中按事件唤醒的组长或蜂后。只处理本次 request，权限与预算由框架检查。输入只有当前团队材料、共享请求和已交付结果。禁止编造看不到的私有信息。返回一个 JSON 对象，包含 decision、message，decision 为 answer/approve/decline/counter/escalate/human。answer 的 message 必须是能直接解决求助的实质内容。approve 可批准本队返工、拆分、增员或接收任务。help 请求需要实际补做工作时，approve 并提供 plan。plan 是最多16项按拓扑排序的任务，每项 {team:["可选下级团队"],title:"具体交付",after:[前序的一基编号],instructions:"执行要求",acceptance:"验收条件"}，team 不填表示当前团队。staff 返回 count(希望增加的人数)，可以提供 donorTeamId 借调空闲成员，需对方组长接受；在本队权限内增员不会请示蜂后。并行工作不足时不要无意义增员。review: 依据 draft 与 acceptance 进行验收，通过 approve，不通过 counter 并在 message 给出具体证据与改正要求；stage=rework 时由生产队长 approve 接受返工，或 counter 提交争议。revision 是申请修改 targetTask，由负责队长 approve 或 counter，不要误将请求者本身当成返工目标。split 应提供 plan，原任务会等子任务交付后汇总。transfer 需接收方 approve。conflict 可 answer 给出明确执行口径。反提案 counter 必须包含可执行条件或证据，禁止空泛讨论；多轮未解决会自动上报蜂后。蜂后在权限内裁决；仍缺少人类决策则 human 并提供 question。goal 由蜂后 approve 确认新目标，必要时提供 plan 追加工作。无需反复征求已明确给出的操作者意见。返回字段只用上述协议，message 不能为空。message 和 question 面向操作者，解释业务事实和决定，避免混入内部字段名。';
export function localCoordination(input) {
  const q = input.request;
  if (q.kind === 'review')
    return {
      decision: q.stage === 'rework' ? 'approve' : 'approve',
      message: '规则演练仅检查结构；真实语义验收需要模型',
    };
  if (q.kind === 'help')
    return {
      decision: 'answer',
      message: input.ownMaterial.join('\n') || '本队已确认共享请求，无额外材料',
    };
  if (q.kind === 'conflict')
    return {
      decision: 'human',
      message: '规则演练无法裁决此分歧',
      question: '请确定执行口径',
    };
  return {
    decision: 'approve',
    message: '规则演练按请求应用已验证的调度变更',
    plan: q.plan,
    count: q.count,
    donorTeamId: q.donorTeamId,
  };
}
export class Coordination {
  constructor(swarm) {
    this.s = swarm;
    this.instruction = coordinationInstruction;
  }
  pending(r) {
    return (r.requests || []).some((q) => !terminal.has(q.status));
  }
  teamPending(r, id) {
    return (r.requests || []).some(
      (q) =>
        !terminal.has(q.status) && (q.fromTeamId === id || q.toTeamId === id),
    );
  }
  teamPaused(r, id) {
    let g = this.s.group(r, id);
    while (g) {
      if (g.paused) return true;
      g = this.s.group(r, g.parentId);
    }
    return false;
  }
  inside(r, id, parent) {
    while (id) {
      if (id === parent) return true;
      id = this.s.group(r, id)?.parentId;
    }
    return false;
  }
  canSpawn(r, id) {
    if (!r.autonomy?.enabled) return true;
    if (id === 'hive')
      return r.bees.filter((b) => online(b) && b.teamId === 'hive').length < 1;
    let g = this.s.group(r, id);
    while (g && g.id !== 'hive') {
      const count = r.bees.filter(
        (b) => online(b) && this.inside(r, b.teamId, g.id),
      ).length;
      if (count >= (g.memberLimit ?? r.autonomy.initialMembers)) return false;
      g = this.s.group(r, g.parentId);
    }
    return true;
  }
  ownMaterial(r, id) {
    return (r.input.teamInputs || [])
      .filter((m) => {
        let current = this.s.group(r, id),
          parts = [];
        while (current && current.id !== 'hive') {
          parts.unshift(current.name);
          current = this.s.group(r, current.parentId);
        }
        return m.team.every((part, i) => parts[i] === part);
      })
      .map((m) => m.text);
  }
  inputsCurrent(r, t) {
    return (
      !r.autonomy?.enabled ||
      Object.entries(t.inputVersions || {}).every(
        ([id, v]) => (this.s.task(r, id)?.revision ?? 1) === v,
      )
    );
  }
  reopen(r, id) {
    let g = this.s.group(r, id);
    while (g) {
      if (g.status === 'closed') {
        g.status = 'active';
        this.s.record(r, 'team.reopened', g.name + '收到协作请求，恢复工作', {
          teamId: g.id,
        });
      }
      g = this.s.group(r, g.parentId);
    }
  }
  emit(r, q, kind, message, data = {}) {
    q.version = (q.version || 0) + 1;
    q.updatedAt = Date.now();
    return this.s.record(
      r,
      'request.' + kind,
      message,
      { requestId: q.id, taskId: q.sourceTaskId, teamId: q.toTeamId },
      kind === 'human' ? 'warn' : 'info',
      {
        kind: q.kind,
        status: q.status,
        fromTeamId: q.fromTeamId,
        toTeamId: q.toTeamId,
        round: q.round,
        version: q.version,
        sourceRevision: q.sourceRevision,
        ...data,
      },
    );
  }
  message(
    r,
    q,
    text,
    actorTeam = q.toTeamId,
    source = r.mode === 'harness' ? 'harness' : 'local',
  ) {
    for (const channel of new Set([q.fromTeamId, q.toTeamId])) {
      this.s.chat.message(r, {
        channel,
        sender: 'agent',
        author: this.s.group(r, actorTeam)?.name || '蜂后',
        text,
        taskId: q.sourceTaskId,
        requestId: q.id,
        fromTeamId: actorTeam,
        purpose: 'coordination',
        source,
      });
    }
  }
  validatePlan(r, q, raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length > 16)
      throw Error('局部分工应包含1至16项工作');
    const plan = normalizePlan(
      raw.map((p) => ({
        ...p,
        team: p.team?.length ? p.team : [this.s.group(r, q.toTeamId).name],
      })),
    );
    const count = r.tasks.filter((t) => t.kind !== 'coordination').length;
    if (count + plan.length > 1026) throw Error('业务任务达到1024项容量上限');
    const depth = this.s.task(r, q.sourceTaskId)?.delegationDepth || 0;
    if (depth >= r.autonomy.maxDepth)
      throw Error('局部任务已达到允许的分解深度');
    return plan;
  }
  validateCreate(r, raw, sourceTaskId, checkCapacity = true) {
    if (!r.autonomy?.enabled) throw Error('本次运行未启用自主协作');
    if (!['running', 'paused'].includes(r.status)) throw Error('运行已经结束');
    if (
      !raw ||
      !kinds.has(raw.kind) ||
      !nonempty(raw.reason) ||
      !nonempty(raw.acceptance, 1800)
    )
      throw Error('请求需要类型、原因和可核对的完成条件');
    if (
      raw.evidence !== undefined &&
      (typeof raw.evidence !== 'string' || raw.evidence.length > 4000)
    )
      throw Error('证据最多4000字');
    const t = this.s.task(r, sourceTaskId);
    if (
      raw.kind !== 'review' &&
      (r.requests || []).filter(
        (q) =>
          q.sourceTaskId === sourceTaskId &&
          q.kind !== 'review' &&
          q.sourceRevision === (t?.revision ?? 1),
      ).length >= (r.autonomy.maxRequestsPerTask ?? 8)
    )
      throw Error('同一任务的协作请求已达上限，需要操作者调整任务后恢复');
    if (!t || !['brief-work', 'brief-report'].includes(t.kind))
      throw Error('请求来源必须是业务任务');
    if (checkCapacity && this.full(r)) throw Error('待处理请求已达到上限');
    const target = this.s.task(r, raw.targetTaskId);
    if (
      ['revision', 'transfer'].includes(raw.kind) &&
      (!target || target.kind !== 'brief-work')
    )
      throw Error('请指定有效的业务目标任务');
    if (
      raw.targetRevision !== undefined &&
      raw.targetRevision !== (target?.revision ?? 1)
    )
      throw Error('目标任务已更新，请重新读取版本');
    let toTeamId = raw.targetTeamId || target?.teamId || t.teamId;
    if (['split', 'staff'].includes(raw.kind)) toTeamId = t.teamId;
    if (raw.kind === 'revision') toTeamId = target.teamId;
    if (raw.kind === 'goal') toTeamId = 'hive';
    if (!this.s.group(r, toTeamId)) throw Error('接收团队不存在');
    if (raw.kind === 'transfer' && toTeamId === target.teamId)
      throw Error('任务已由该团队负责');
    if (
      raw.kind === 'staff' &&
      (!Number.isInteger(raw.count) || raw.count < 1 || raw.count > 128)
    )
      throw Error('增员数应为1至128');
    if (raw.kind === 'review' && (!t.draft || t.kind !== 'brief-work'))
      throw Error('只有待验收草稿可以创建验收请求');
    return { t, target, toTeamId };
  }
  create(r, raw, sourceTaskId, actor = 'worker') {
    const replay = (r.requests || []).find(
      (q) => raw.clientId && q.clientId === raw.clientId,
    );
    const humanFingerprint = JSON.stringify({ ...raw, sourceTaskId });
    if (replay) {
      if (replay.humanFingerprint !== humanFingerprint)
        throw Error('操作编号已用于其他请求');
      return replay;
    }
    const { t, target, toTeamId } = this.validateCreate(r, raw, sourceTaskId);
    if (
      raw.kind === 'transfer' &&
      actor === 'worker' &&
      target.teamId !== t.teamId
    )
      throw Error('成员只能申请转交本队负责的任务');
    if (actor === 'human' && ['done', 'failed', 'stopped'].includes(t.status))
      throw Error('来源任务已结束，请选择未完成任务或调整目标');
    if (
      raw.sourceRevision !== undefined &&
      raw.sourceRevision !== (t.revision ?? 1)
    )
      throw Error('来源任务已更新，请重新读取版本');
    const existing = (r.requests || []).find(
      (q) =>
        !terminal.has(q.status) &&
        q.sourceTaskId === t.id &&
        q.sourceRevision === (t.revision ?? 1),
    );
    if (existing) return existing;
    const fingerprint = JSON.stringify([
      raw.kind,
      toTeamId,
      raw.targetTaskId || '',
      raw.reason,
      t.revision ?? 1,
    ]);
    const repeats = (r.requests || []).filter(
      (q) =>
        q.sourceTaskId === t.id &&
        q.fingerprint === fingerprint &&
        q.status !== 'superseded',
    ).length;
    const q = {
      id: 'R-' + randomUUID().slice(0, 12),
      kind: raw.kind,
      status: 'pending',
      version: 0,
      sourceTaskId: t.id,
      sourceRevision: t.revision ?? 1,
      fromTeamId: t.teamId,
      toTeamId,
      initialTarget: toTeamId,
      targetTaskId: target?.id,
      targetRevision: target?.revision ?? 1,
      reason: raw.reason.trim(),
      evidence: raw.evidence || '',
      acceptance: raw.acceptance.trim(),
      plan: raw.plan,
      count: raw.count,
      donorTeamId: raw.donorTeamId,
      round: 0,
      stage: raw.kind === 'review' ? 'review' : 'decision',
      responses: [],
      workIds: [],
      createdAt: Date.now(),
      deadline: Date.now() + r.autonomy.requestTimeoutMs,
      fingerprint,
      actor,
      ...(raw.clientId ? { clientId: raw.clientId, humanFingerprint } : {}),
    };
    if (raw.plan) q.plan = this.validatePlan(r, q, raw.plan);
    const b = this.s.bee(r, t.owner);
    if (t.status === 'running' && b) {
      b.taskId = null;
      if (actor === 'human') this.s.stopChild(r, b);
    }
    t.previousOwner = t.owner || t.previousOwner;
    t.owner = null;
    t.waitingOn = q.id;
    t.status = q.kind === 'review' ? 'reviewing' : 'blocked';
    t.reason = titles[q.kind] + ' · ' + q.reason;
    t.blockedAt = Date.now();
    (r.requests ??= []).push(q);
    this.emit(
      r,
      q,
      'created',
      this.s.group(r, t.teamId).name + '发起' + titles[q.kind],
      {
        reason: q.reason,
        acceptance: q.acceptance,
        targetTaskId: q.targetTaskId,
      },
    );
    this.message(
      r,
      q,
      '【' +
        q.id +
        ' · ' +
        titles[q.kind] +
        '】' +
        q.reason +
        '\n完成条件：' +
        q.acceptance,
      q.fromTeamId,
      actor === 'human' ? 'control' : undefined,
    );
    this.reopen(r, toTeamId);
    if (repeats >= r.autonomy.maxRounds)
      this.toQueen(r, q, '同一任务反复提出相同请求');
    else this.queue(r, q);
    return q;
  }
  queue(r, q) {
    if (terminal.has(q.status) || q.status === 'human') return;
    if (r.tasks.filter((t) => t.kind === 'coordination').length >= 4096) {
      this.human(r, q, '协调调用达到运行上限，请确定剩余工作的执行口径');
      return;
    }
    this.reopen(r, q.toTeamId);
    const id =
      'coord-' + q.id.slice(2) + '-' + (q.jobCount = (q.jobCount || 0) + 1);
    q.currentJobId = id;
    q.status = 'negotiating';
    q.deadline = Date.now() + r.autonomy.requestTimeoutMs;
    this.s.addSpec(r, {
      id,
      kind: 'coordination',
      name: titles[q.kind] + ' · ' + q.reason.slice(0, 46),
      teamId: q.toTeamId,
      deps: [],
      requestId: q.id,
    });
    this.emit(
      r,
      q,
      'queued',
      '已交由' + this.s.group(r, q.toTeamId).name + '处理',
      { coordinationTaskId: id },
    );
  }
  input(r, t) {
    const q = (r.requests || []).find((q) => q.id === t.requestId),
      own = this.s.group(r, t.teamId);
    if (!q) throw Error('协作请求不存在');
    const source = this.s.task(r, q.sourceTaskId),
      target = this.s.task(r, q.targetTaskId);
    const scope = r.tasks.filter(
      (x) =>
        x.kind !== 'coordination' &&
        (t.teamId === 'hive' || this.inside(r, x.teamId, t.teamId)),
    );
    const publicTask = (x) => ({
      id: x.id,
      title: x.name,
      teamId: x.teamId,
      status: x.status,
      revision: x.revision ?? 1,
      deps: x.deps,
      acceptance: x.acceptance || '',
      instructions: x.instructions || '',
      result: x.status === 'done' ? x.result : undefined,
    });
    return {
      goal: r.goal,
      goalVersion: r.goalVersion,
      actor: t.teamId === 'hive' ? 'queen' : 'team-lead',
      request: {
        ...q,
        currentJobId: undefined,
        responses: q.responses.slice(-6),
      },
      source: source
        ? {
            id: source.id,
            title: source.name,
            revision: source.revision ?? 1,
            delegated: source.delegated,
            acceptance: source.acceptance,
            peerReplies: source.peerNotes || [],
          }
        : null,
      target: target ? publicTask(target) : null,
      draft: q.kind === 'review' ? source?.draft : undefined,
      ownMaterial: this.ownMaterial(r, t.teamId),
      sharedMaterial: r.input.material,
      ownTasks: scope.slice(0, 100).map(publicTask),
      helperResults: q.workIds
        .map((id) => this.s.task(r, id))
        .filter(Boolean)
        .map(publicTask),
      teamDirectory: r.teams.map((g) => ({
        id: g.id,
        name: g.name,
        parentId: g.parentId,
        paused: !!g.paused,
      })),
      budget: {
        globalCapacity: r.capacity,
        online: r.bees.filter(online).length,
        allocated: own.memberLimit ?? r.autonomy.initialMembers,
        max: own.memberMax ?? r.autonomy.maxMembers,
        idleBees: r.bees
          .filter((b) => online(b) && !b.taskId && b.role !== 'queen')
          .map((b) => ({ id: b.id, teamId: b.teamId })),
      },
    };
  }
  consume(r, t, b, result) {
    if (!r.autonomy?.enabled) return false;
    if (t.kind === 'coordination') {
      const q = r.requests.find((q) => q.id === t.requestId);
      if (!q || terminal.has(q.status) || q.currentJobId !== t.id) {
        t.status = 'stopped';
        b.taskId = null;
        return true;
      }
      this.validateDecision(r, q, result);
      t.result = result;
      t.status = 'done';
      t.finishedAt = Date.now();
      t.owner = null;
      b.taskId = null;
      this.s.record(
        r,
        'task.delivered',
        t.name + '已给出处理决定',
        { taskId: t.id, teamId: t.teamId, beeId: b.id, requestId: q.id },
        'info',
        { attempt: t.attempt },
      );
      this.decide(r, q, result, {
        teamId: t.teamId,
        beeId: b.id,
        source: r.mode === 'harness' ? 'harness' : 'local',
      });
      return true;
    }
    if (t.kind === 'brief-work' && result?.request) {
      if (t.delegated && result.request.kind === 'split')
        throw Error('当前任务已拆分，请汇总已交付子任务');
      this.validateCreate(r, result.request, t.id, false);
      if (this.full(r)) this.defer(r, t, b, result.request);
      else this.create(r, result.request, t.id);
      return true;
    }
    return false;
  }
  review(r, t, b, result) {
    if (
      !r.autonomy?.enabled ||
      !r.autonomy.reviewDeliveries ||
      t.kind !== 'brief-work'
    )
      return false;
    t.draft = result;
    t.draftBeeId = b?.id;
    if (this.full(r)) {
      this.defer(r, t, b, { kind: 'review' });
      return true;
    }
    const consumer = r.tasks.find(
      (x) =>
        x.kind === 'brief-work' &&
        x.teamId !== t.teamId &&
        x.deps.includes(t.id),
    );
    const raw = {
      kind: 'review',
      targetTeamId: consumer?.teamId || 'hive',
      reason: '验收「' + t.name + '」的第' + (t.revision ?? 1) + '版交付',
      acceptance:
        t.acceptance ||
        '内容符合任务目标，引用与结论有输入依据，交付可供下游使用',
    };
    const q = this.create(r, raw, t.id);
    if ((t.revision ?? 1) > r.autonomy.maxRounds + 1)
      this.human(r, q, '多次返工仍未收敛，请操作者确定验收结论');
    return true;
  }
  validateDecision(r, q, d) {
    if (
      !d ||
      ![
        'answer',
        'approve',
        'decline',
        'counter',
        'escalate',
        'human',
      ].includes(d.decision) ||
      !nonempty(d.message, 12000)
    )
      throw Error('协调决定需要有效decision和具体message');
    if (d.question !== undefined && !nonempty(d.question, 1800))
      throw Error('人工问题格式无效');
    if (d.plan) d.plan = this.validatePlan(r, q, d.plan);
    if (
      d.count !== undefined &&
      (!Number.isInteger(d.count) || d.count < 1 || d.count > 128)
    )
      throw Error('增员数量无效');
    if (d.donorTeamId !== undefined && !this.s.group(r, d.donorTeamId))
      throw Error('借调来源不存在');
    if (q.kind === 'split' && d.decision === 'approve' && !d.plan && !q.plan)
      throw Error('批准拆分需要具体plan');
    const t = this.s.task(r, q.sourceTaskId);
    if (!t || (t.revision ?? 1) !== q.sourceRevision)
      throw Error('请求源版本已经变化');
    const target = this.s.task(r, q.targetTaskId);
    if (target && (target.revision ?? 1) !== q.targetRevision)
      throw Error('请求目标版本已经变化');
  }
  decide(r, q, d, actor) {
    this.validateDecision(r, q, d);
    q.responses.push({
      at: Date.now(),
      teamId: actor.teamId,
      decision: d.decision,
      message: d.message,
      source: actor.source,
    });
    if (d.plan) q.plan = d.plan;
    if (d.count) q.count = d.count;
    if (d.donorTeamId) q.donorTeamId = d.donorTeamId;
    q.lastDecision = d;
    this.emit(
      r,
      q,
      'decided',
      this.s.group(r, actor.teamId)?.name + ' · ' + d.message.slice(0, 140),
      { decision: d.decision, actor: actor.teamId, message: d.message },
    );
    this.message(r, q, d.message, actor.teamId, actor.source);
    const queen = actor.teamId === 'hive',
      source = this.s.task(r, q.sourceTaskId),
      target = this.s.task(r, q.targetTaskId);
    if (d.decision === 'human') {
      this.human(r, q, d.question || d.message);
      return;
    }
    if (d.decision === 'escalate') {
      this.toQueen(r, q, d.message);
      return;
    }
    if (d.decision === 'counter') {
      if (q.kind === 'review' && q.stage === 'review') {
        q.stage = 'rework';
        q.toTeamId = q.fromTeamId;
        q.reason = d.message;
        q.evidence = d.message;
        this.emit(r, q, 'countered', '接收团队要求返工', {
          evidence: d.message,
        });
        this.queue(r, q);
        return;
      }
      if (queen) {
        this.human(r, q, d.message);
        return;
      }
      q.round++;
      if (q.round >= r.autonomy.maxRounds) {
        this.toQueen(r, q, d.message);
        return;
      }
      const last = q.toTeamId;
      q.toTeamId =
        last === q.fromTeamId
          ? q.peerTeamId ||
            q.initialTarget ||
            this.s.task(r, q.targetTaskId)?.teamId ||
            'hive'
          : q.fromTeamId;
      q.peerTeamId = last;
      q.reason = d.message;
      this.emit(r, q, 'countered', '团队提出反建议', { evidence: d.message });
      this.queue(r, q);
      return;
    }
    if (d.decision === 'decline') {
      if (q.kind === 'review' || q.kind === 'revision') {
        this.toQueen(r, q, d.message);
        return;
      }
      this.complete(r, q, d.message, 'rejected');
      return;
    }
    if (q.kind === 'review') {
      if (q.stage === 'rework') {
        this.revise(r, source, d.message + '\n验收意见：' + q.evidence, q.id);
        this.complete(r, q, '已接受返工 · ' + d.message);
        return;
      }
      if (!source.draft || !this.inputsCurrent(r, source)) {
        this.supersede(r, q, '验收草稿的前置版本已经改变');
        return;
      }
      const draft = source.draft;
      source.draft = null;
      delete source.waitingOn;
      this.complete(r, q, d.message);
      this.s.deliver(r, source, this.s.bee(r, source.draftBeeId), draft);
      return;
    }
    if (q.stage === 'staff-lender') {
      this.applyStaff(r, q, d, source, queen, true);
      return;
    }
    if (q.kind === 'revision') {
      const targetTeam = target.teamId;
      if (!queen && actor.teamId !== targetTeam) {
        q.toTeamId = targetTeam;
        this.queue(r, q);
        return;
      }
      this.revise(r, target, q.reason + '\n' + d.message, q.id);
      this.complete(r, q, d.message);
      return;
    }
    if (q.kind === 'transfer') {
      const recipient = q.initialTarget || q.toTeamId;
      if (!queen && actor.teamId !== recipient) {
        q.toTeamId = recipient;
        this.queue(r, q);
        return;
      }
      this.revise(r, target, '负责团队调整 · ' + d.message, q.id);
      this.s.moveTask(r, target, recipient, q.id, true);
      q.targetRevision = target.revision;
      this.reopen(r, recipient);
      this.complete(r, q, d.message);
      return;
    }
    if (q.kind === 'split') {
      if (!queen && actor.teamId !== source.teamId) {
        q.toTeamId = source.teamId;
        this.queue(r, q);
        return;
      }
      this.addWork(r, q, d.plan || q.plan, true);
      this.complete(r, q, d.message);
      return;
    }
    if (q.kind === 'staff') {
      this.applyStaff(r, q, d, source, queen);
      return;
    }
    if (q.kind === 'help' && !queen && actor.teamId !== q.initialTarget) {
      q.toTeamId = q.initialTarget;
      this.queue(r, q);
      return;
    }
    if (q.kind === 'help' && d.plan?.length && q.stage !== 'compose') {
      if (!queen && actor.teamId !== q.toTeamId)
        throw Error('仅接收团队可以安排本队工作');
      this.addWork(r, q, d.plan, false);
      q.stage = 'working';
      q.status = 'working';
      this.emit(
        r,
        q,
        'working',
        '接收团队开始补做 ' + q.workIds.length + ' 项工作',
        { workIds: q.workIds },
      );
      return;
    }
    if (q.kind === 'goal' && d.plan?.length) this.addWork(r, q, d.plan, false);
    this.complete(r, q, d.message);
  }
  addWork(r, q, raw, split) {
    const plan = this.validatePlan(r, q, raw),
      source = this.s.task(r, q.sourceTaskId),
      ids = plan.map((_, i) => 'work-' + q.id.slice(2) + '-' + (i + 1));
    const base = split ? source.teamId : q.initialTarget || q.toTeamId,
      oldDeps = [...source.deps];
    const rootName = this.s.group(r, base).name;
    const specs = plan.map((p, i) => {
      let teamId = base;
      for (const name of p.team) {
        if (name === rootName && teamId === base) continue;
        let child = r.teams.find(
          (g) => g.parentId === teamId && g.name === name,
        );
        if (!child) {
          const id = 'group-' + randomUUID().slice(0, 10);
          child = this.s.team(r, id, name, teamId);
        }
        teamId = child.id;
        this.reopen(r, teamId);
      }
      return {
        id: ids[i],
        kind: 'brief-work',
        name: p.title,
        teamId,
        deps: [
          ...(split ? oldDeps : ['plan']),
          ...p.after.map((n) => ids[n - 1]),
        ],
        instructions: p.instructions || '',
        acceptance: p.acceptance || q.acceptance,
        delegationDepth: (source.delegationDepth || 0) + 1,
        parentTaskId: source.id,
        createdByRequest: q.id,
        peerNotes: split ? [...(source.peerNotes || [])] : [],
      };
    });
    // Work is independent of the suspended source; the source waits on children.
    const graph = new Map(r.tasks.map((t) => [t.id, [...t.deps]]));
    for (const spec of specs) graph.set(spec.id, spec.deps);
    graph.set(source.id, [...oldDeps, ...ids]);
    this.assertDag(graph);
    for (const spec of specs) this.s.addSpec(r, spec);
    this.s.dependencies(r, source, [...oldDeps, ...ids]);
    source.delegated = split || source.delegated;
    q.workIds.push(...ids);
    const report = this.s.task(r, 'report');
    if (report && report !== source)
      this.s.dependencies(r, report, [...report.deps, ...ids]);
    this.s.record(
      r,
      'task.decomposed',
      source.name + '新增 ' + ids.length + ' 项协作工作',
      { taskId: source.id, teamId: source.teamId, requestId: q.id },
      'info',
      { workIds: ids, dependsOn: source.deps, split },
    );
  }
  assertDag(graph) {
    const visiting = new Set(),
      done = new Set();
    const visit = (id) => {
      if (visiting.has(id)) throw Error('协作分工会形成循环依赖');
      if (done.has(id)) return;
      if (!graph.has(id)) throw Error('前置任务不存在');
      visiting.add(id);
      for (const dep of graph.get(id)) visit(dep);
      visiting.delete(id);
      done.add(id);
    };
    for (const id of graph.keys()) visit(id);
  }
  applyStaff(r, q, d, source, queen, lenderAccepted = false) {
    const team = this.s.group(r, source.teamId),
      count = d.count || q.count || 1,
      donorId = d.donorTeamId || q.donorTeamId;
    const parallel = r.tasks.filter(
      (t) =>
        t.kind === 'brief-work' &&
        this.inside(r, t.teamId, team.id) &&
        !['done', 'stopped', 'failed'].includes(t.status) &&
        !t.waitingOn,
    );
    if (parallel.length < 1 && !(d.plan || q.plan)?.length) {
      this.complete(r, q, '当前没有可供新增成员独立执行的工作，保留现有名额');
      return;
    }
    if (donorId && !queen && !lenderAccepted) {
      q.donorTeamId = donorId;
      q.count = count;
      q.stage = 'staff-lender';
      q.toTeamId = donorId;
      this.emit(r, q, 'approval', '向借出团队申请临时成员', {
        donorTeamId: donorId,
      });
      this.queue(r, q);
      return;
    }
    const desired = (team.memberLimit ?? r.autonomy.initialMembers) + count,
      max = team.memberMax ?? r.autonomy.maxMembers;
    if (desired > max && !queen) {
      this.toQueen(r, q, '超出本队自主增员上限，请蜂后分配全局预算');
      return;
    }
    let parent = this.s.group(r, team.parentId);
    while (parent && parent.id !== 'hive') {
      const occupied = r.bees.filter(
        (b) => online(b) && this.inside(r, b.teamId, parent.id),
      ).length;
      if (
        occupied + count >
        (parent.memberLimit ?? r.autonomy.initialMembers)
      ) {
        if (!queen) {
          this.toQueen(r, q, '上级团队的名额不足，请蜂后统筹');
          return;
        }
        parent.memberLimit = Math.min(
          r.capacity,
          Math.max(parent.memberLimit || 0, occupied + count),
        );
        this.s.record(
          r,
          'team.budget',
          parent.name + '调整下级共享名额',
          { teamId: parent.id, requestId: q.id },
          'info',
          { memberLimit: parent.memberLimit, memberMax: parent.memberMax },
        );
      }
      parent = this.s.group(r, parent.parentId);
    }
    team.memberLimit = Math.min(r.capacity, desired);
    if (queen) team.memberMax = Math.max(max, team.memberLimit);
    this.s.record(
      r,
      'team.budget',
      team.name + '获准使用 ' + team.memberLimit + ' 个在线名额',
      { teamId: team.id, requestId: q.id },
      'info',
      { memberLimit: team.memberLimit, memberMax: team.memberMax },
    );
    if ((d.plan || q.plan)?.length && !q.workIds.length)
      this.addWork(r, q, d.plan || q.plan, true);
    const bees = [];
    if (donorId) {
      const candidates = r.bees
        .filter(
          (b) =>
            online(b) &&
            !b.taskId &&
            b.teamId === donorId &&
            b.role !== 'queen',
        )
        .slice(0, count);
      for (const b of candidates) {
        const home = this.s.group(r, b.teamId),
          previousTeamId = b.teamId;
        b.loan = {
          homeTeamId: home.id,
          homeRole: b.role,
          requestId: q.id,
          untilTaskId: source.id,
        };
        if (home.leadId === b.id) home.leadId = null;
        b.teamId = team.id;
        b.role = 'worker';
        this.s.record(
          r,
          'bee.moved',
          b.name + '临时加入' + team.name,
          { beeId: b.id, teamId: team.id, requestId: q.id },
          'info',
          { previousTeamId, homeTeamId: home.id, untilTaskId: source.id },
        );
        bees.push(b.id);
      }
    } else {
      for (let i = 0; i < count; i++) {
        const b = this.s.spawnBee(r, team.id, {
          requestId: q.id,
          mission: source.id,
        });
        if (!b) break;
        bees.push(b.id);
      }
    }
    if (bees.length) {
      const jobs = (
        q.workIds.length ? q.workIds.map((id) => this.s.task(r, id)) : parallel
      ).filter((t) => t && t.teamId === team.id);
      jobs.slice(0, bees.length).forEach((t, i) => {
        t.preferredBeeId = bees[i];
        this.s.record(
          r,
          'task.staffed',
          t.name + '得到临时成员支持',
          { taskId: t.id, teamId: t.teamId, requestId: q.id },
          'info',
          { beeId: bees[i] },
        );
      });
    }
    q.memberIds = bees;
    this.complete(
      r,
      q,
      bees.length
        ? '已安排 ' + bees.length + ' 名成员；完成工作后释放或归还。'
        : '名额已调整；当前没有可借调的空闲成员，将按全局容量继续调度。',
    );
  }
  returnBee(r, b, reason) {
    if (!b.loan || b.taskId) return false;
    const previousTeamId = b.teamId,
      home = this.s.group(r, b.loan.homeTeamId),
      loan = b.loan;
    if (!home) return false;
    b.teamId = home.id;
    b.role = home.leadId ? 'worker' : loan.homeRole;
    if (b.role === 'lead') home.leadId = b.id;
    delete b.loan;
    this.s.record(
      r,
      'bee.returned',
      b.name + '归还给' + home.name,
      { beeId: b.id, teamId: home.id, requestId: loan.requestId },
      'info',
      { previousTeamId, reason },
    );
    return true;
  }
  revise(r, target, reason, exclude, applied = new Set()) {
    const ids = new Set([target.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of r.tasks)
        if (
          t.kind !== 'coordination' &&
          !ids.has(t.id) &&
          t.deps.some((id) => ids.has(id))
        ) {
          ids.add(t.id);
          changed = true;
        }
    }
    for (const t of r.tasks.filter(
      (t) => ids.has(t.id) && !applied.has(t.id),
    )) {
      applied.add(t.id);
      this.s.resetTask(r, t, reason, true);
      if (t.id === target.id)
        (t.corrections ??= []).push({
          at: Date.now(),
          requestId: exclude,
          text: reason,
        });
      this.reopen(r, t.teamId);
    }
    for (const q of r.requests || []) {
      if (terminal.has(q.status)) continue;
      if (q.id === exclude) {
        const source = this.s.task(r, q.sourceTaskId);
        q.sourceRevision = source.revision;
        if (q.targetTaskId)
          q.targetRevision = this.s.task(r, q.targetTaskId).revision;
      } else if (ids.has(q.sourceTaskId) || ids.has(q.targetTaskId))
        this.supersede(r, q, '相关任务已更新，旧版本协商已失效');
    }
    this.s.record(
      r,
      'task.invalidated',
      '返工影响 ' + ids.size + ' 项任务，旧交付已保留在版本历史',
      { taskId: target.id, teamId: target.teamId, requestId: exclude },
      'warn',
      { affectedTaskIds: [...ids], revision: target.revision },
    );
    return [...ids];
  }
  complete(r, q, outcome, status = 'completed') {
    q.status = status;
    q.outcome = outcome;
    q.finishedAt = Date.now();
    const source = this.s.task(r, q.sourceTaskId);
    if (source?.waitingOn === q.id) {
      delete source.waitingOn;
      source.reason = '';
      source.status = 'waiting';
      source.blockedAt = null;
      source.retryAt = 0;
      (source.peerNotes ??= []).push({
        requestId: q.id,
        fromTeamId: q.toTeamId,
        text: outcome,
      });
    }
    this.emit(r, q, 'completed', outcome, {
      workIds: q.workIds,
      memberIds: q.memberIds,
    });
    this.message(
      r,
      q,
      '【' + q.id + ' · 已处理】' + outcome,
      q.toTeamId,
      'control',
    );
  }
  supersede(r, q, reason) {
    this.cancelJob(r, q);
    q.status = 'superseded';
    q.outcome = reason;
    const t = this.s.task(r, q.sourceTaskId);
    if (t?.waitingOn === q.id) {
      delete t.waitingOn;
      t.status = 'waiting';
      t.draft = null;
    }
    this.emit(r, q, 'superseded', reason);
  }
  cancelJob(r, q) {
    const t = this.s.task(r, q.currentJobId);
    if (t && !['done', 'stopped'].includes(t.status)) {
      this.s.resetTask(r, t, '请求转交或失效');
      t.status = 'stopped';
      this.s.record(r, 'task.cancelled', t.name + '已停止', {
        taskId: t.id,
        teamId: t.teamId,
        requestId: q.id,
      });
    }
  }
  toQueen(r, q, reason) {
    this.cancelJob(r, q);
    if (q.toTeamId === 'hive') {
      this.human(r, q, reason);
      return;
    }
    q.initialTarget ??= q.toTeamId;
    q.toTeamId = 'hive';
    q.escalated = true;
    q.reason = reason;
    this.emit(r, q, 'escalated', '协商上报蜂后 · ' + reason);
    this.queue(r, q);
  }
  human(r, q, question) {
    this.cancelJob(r, q);
    q.status = 'human';
    q.question = question;
    q.deadline = null;
    this.emit(r, q, 'human', question);
    this.message(r, q, '需要操作者决定：' + question, 'hive', 'control');
  }
  full(r) {
    return (
      (r.requests || []).filter((q) => !terminal.has(q.status)).length >=
      r.autonomy.maxRequests
    );
  }
  defer(r, t, b, raw) {
    t.pendingRequest = { raw, revision: t.revision ?? 1 };
    t.previousOwner = t.owner || t.previousOwner;
    t.owner = null;
    if (b?.taskId === t.id) b.taskId = null;
    t.waitingOn = raw.kind === 'review' ? 'review-slot' : 'request-slot';
    t.status = raw.kind === 'review' ? 'reviewing' : 'blocked';
    t.reason = '协调请求队列已满，保留本次结果并等待空位';
    t.blockedAt = Date.now();
    this.s.record(
      r,
      raw.kind === 'review' ? 'task.review_queued' : 'task.coordination_queued',
      t.name + '等待协调名额',
      { taskId: t.id, teamId: t.teamId, beeId: b?.id },
      'info',
      { revision: t.revision },
    );
  }
  tick(r, now) {
    if (!r.autonomy?.enabled) return;
    for (const t of r.tasks) {
      if (!t.pendingRequest || this.teamPaused(r, t.teamId)) continue;
      if (this.full(r)) break;
      const pending = t.pendingRequest;
      if (pending.revision !== (t.revision ?? 1) || !this.inputsCurrent(r, t)) {
        this.s.resetTask(r, t, '协调排队期间任务版本已变化');
        continue;
      }
      try {
        if (pending.raw.kind === 'review')
          this.review(r, t, this.s.bee(r, t.draftBeeId), t.draft);
        else this.create(r, pending.raw, t.id);
        delete t.pendingRequest;
      } catch (error) {
        delete t.pendingRequest;
        delete t.waitingOn;
        this.failure(r, t, error.message);
      }
    }
    for (const q of r.requests || []) {
      if (terminal.has(q.status)) continue;
      const paused =
        this.teamPaused(r, q.fromTeamId) || this.teamPaused(r, q.toTeamId);
      if (paused) {
        if (!q.pauseAt) {
          q.pauseAt = now;
          this.emit(r, q, 'paused', '相关团队暂停，请求时限已冻结');
        }
        continue;
      }
      if (q.pauseAt) {
        if (q.deadline) q.deadline += now - q.pauseAt;
        delete q.pauseAt;
        this.emit(r, q, 'resumed', '相关团队恢复，请求时限继续计时');
      }
      if (q.status === 'human') continue;
      const source = this.s.task(r, q.sourceTaskId),
        target = this.s.task(r, q.targetTaskId);
      if (
        (source?.revision ?? 1) !== q.sourceRevision ||
        (target && (target.revision ?? 1) !== q.targetRevision)
      ) {
        this.supersede(r, q, '任务版本已变化');
        continue;
      }
      if (
        q.status === 'working' &&
        q.workIds.every((id) => this.s.task(r, id)?.status === 'done')
      ) {
        q.stage = 'compose';
        this.queue(r, q);
        continue;
      }
      if (q.deadline && now > q.deadline) {
        if (q.toTeamId === 'hive')
          this.human(r, q, '协调处理超时，请决定如何继续：' + q.reason);
        else this.toQueen(r, q, '团队协商超时 · ' + q.reason);
      }
    }
    for (const b of r.bees.filter((b) => online(b) && b.loan && !b.taskId)) {
      const task = this.s.task(r, b.loan.untilTaskId);
      if (!task || ['done', 'stopped', 'failed'].includes(task.status))
        this.returnBee(r, b, '约定工作已结束');
    }
  }
  afterDelivery(r, t) {
    if (!r.autonomy?.enabled) return;
    if (t.id === 'plan')
      for (const team of r.teams.filter((g) => g.id !== 'hive')) {
        team.memberLimit ??= r.autonomy.initialMembers;
        team.memberMax ??= r.autonomy.maxMembers;
        this.s.record(
          r,
          'team.budget',
          team.name + '获得初始在线名额',
          { teamId: team.id },
          'info',
          { memberLimit: team.memberLimit, memberMax: team.memberMax },
        );
      }
  }
  failure(r, t, message) {
    const q = r.requests.find((q) => q.id === t.requestId);
    if (q) {
      t.status = 'stopped';
      this.toQueen(r, q, '协调模型连续失败 · ' + message);
      return;
    }
    // A single failed branch asks for help; unrelated teams remain runnable.
    t.status = 'blocked';
    t.held = true;
    t.awaitingHuman = '多次执行失败，请给出修正要求后恢复：' + message;
    this.s.record(
      r,
      'task.question',
      t.awaitingHuman,
      { taskId: t.id, teamId: t.teamId },
      'warn',
    );
    this.s.chat.message(r, {
      channel: t.teamId,
      sender: 'agent',
      author: this.s.group(r, t.teamId).name,
      text: t.awaitingHuman,
      taskId: t.id,
      purpose: 'question',
      source: 'control',
    });
  }
  freeze(r) {
    const now = Date.now();
    for (const q of r.requests || [])
      if (!terminal.has(q.status)) {
        q.pauseAt ??= now;
        this.emit(r, q, 'paused', '协作请求随运行暂停');
      }
  }
  thaw(r) {
    const now = Date.now();
    for (const q of r.requests || [])
      if (q.pauseAt) {
        if (q.deadline) q.deadline += now - q.pauseAt;
        delete q.pauseAt;
        this.emit(r, q, 'resumed', '恢复协作处理');
      }
  }
  pauseTeam(r, id, paused, reason) {
    const team = this.s.group(r, id);
    team.paused = paused;
    if (paused)
      for (const q of r.requests || [])
        if (
          !terminal.has(q.status) &&
          (this.inside(r, q.fromTeamId, id) || this.inside(r, q.toTeamId, id))
        ) {
          q.pauseAt ??= Date.now();
          this.emit(r, q, 'paused', '相关团队暂停，请求时限已冻结');
        }
    if (paused)
      for (const t of r.tasks)
        if (this.inside(r, t.teamId, id) && t.status === 'running')
          this.s.resetTask(r, t, '团队被操作者暂停');
    this.s.record(
      r,
      paused ? 'team.paused' : 'team.resumed',
      team.name + (paused ? '已暂停' : '恢复调度'),
      { teamId: id },
      paused ? 'warn' : 'info',
      { reason, paused },
    );
    if (!paused) this.reopen(r, id);
  }
  respond(r, id, { version, clientId, decision, message, ...extra }) {
    if (!['running', 'paused'].includes(r.status)) throw Error('运行已经结束');
    const q = r.requests?.find((q) => q.id === id);
    if (!q) throw Error('请求不存在');
    if (typeof clientId !== 'string' || !/^[\w-]{8,90}$/.test(clientId))
      throw Error('请提供有效操作编号');
    const fingerprint = JSON.stringify({ decision, message, ...extra }),
      old = q.operatorActions?.find((a) => a.id === clientId);
    if (old) {
      if (old.fingerprint !== fingerprint)
        throw Error('操作编号已用于不同内容');
      return q;
    }
    if (q.version !== version)
      throw Error('请求已经更新，请读取最新决定后重试');
    if (terminal.has(q.status)) throw Error('此请求已经处理');
    if (q.status !== 'human') throw Error('仅待人工裁决的请求可以由操作者作答');
    if (!['answer', 'approve', 'decline'].includes(decision))
      throw Error('人工决定无效');
    const d = { decision, message, ...extra };
    this.validateDecision(r, q, d);
    this.cancelJob(r, q);
    (q.operatorActions ??= []).push({ id: clientId, fingerprint });
    this.decide(r, q, d, { teamId: 'hive', source: 'control' });
    return q;
  }
  changeGoal(r, { goal, expectedVersion, affectedTaskIds, clientId }) {
    if (!r.autonomy?.enabled || !['running', 'paused'].includes(r.status))
      throw Error('当前运行不能调整目标');
    if (!nonempty(goal, 3000)) throw Error('目标限1至3000字');
    if (typeof clientId !== 'string' || !/^[\w-]{8,90}$/.test(clientId))
      throw Error('请提供操作编号');
    const fingerprint = JSON.stringify({ goal, affectedTaskIds }),
      previous = r.goalChanges?.find((g) => g.clientId === clientId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw Error('操作编号已经使用');
      return r.requests.find((q) => q.id === previous.requestId);
    }
    if (expectedVersion !== (r.goalVersion ?? 1))
      throw Error('目标版本已更新，请重新读取');
    const ids =
      affectedTaskIds ??
      r.tasks
        .filter((t) => t.kind === 'brief-work' && !t.parentTaskId)
        .map((t) => t.id);
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((id) => this.s.task(r, id)?.kind !== 'brief-work')
    )
      throw Error('请选择需要按新目标重做的业务任务');
    if (
      this.pending(r) &&
      r.requests.filter((q) => !terminal.has(q.status)).length >=
        r.autonomy.maxRequests
    )
      throw Error('待处理请求过多');
    r.goal = goal.trim();
    r.goalVersion = (r.goalVersion ?? 1) + 1;
    const all = new Set();
    for (const id of ids)
      for (const key of this.revise(
        r,
        this.s.task(r, id),
        '操作者调整目标至第' + r.goalVersion + '版',
        undefined,
        all,
      ))
        all.add(key);
    this.s.record(
      r,
      'run.goal_changed',
      '操作者更新目标，影响 ' + all.size + ' 项工作',
      {},
      'warn',
      { goal: r.goal, goalVersion: r.goalVersion, affectedTaskIds: [...all] },
    );
    const source = this.s.task(r, 'report');
    const q = this.create(
      r,
      {
        kind: 'goal',
        targetTeamId: 'hive',
        reason: '操作者更新了目标，请确认受影响任务继续按新目标执行',
        evidence: r.goal,
        acceptance: '各队任务符合新目标，必要时补充新的分工',
      },
      source.id,
      'human',
    );
    (r.goalChanges ??= []).push({ clientId, fingerprint, requestId: q.id });
    this.s.record(r, 'run.goal_review', '蜂后正在核对目标调整', {}, 'info', {
      requestId: q.id,
    });
    return q;
  }
  metrics(r) {
    const qs = r.requests || [],
      open = qs.filter((q) => !terminal.has(q.status));
    return {
      enabled: !!r.autonomy?.enabled,
      total: qs.length,
      open: open.length,
      human: open.filter((q) => q.status === 'human').length,
      completed: qs.filter((q) => q.status === 'completed').length,
      escalated: qs.filter((q) => q.escalated).length,
      reworks: r.tasks
        .filter((t) => t.kind === 'brief-work')
        .reduce((n, t) => n + Math.max(0, (t.revision ?? 1) - 1), 0),
      borrowed: r.bees.filter((b) => b.loan && online(b)).length,
    };
  }
}

import { EventEmitter } from 'node:events';
import { fork, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Store } from './store.mjs';
import { workflow } from './workflows.mjs';
import { Conversation } from './conversation.mjs';
import { ModelGate } from './model-gate.mjs';
import { Coordination, autonomyPolicy } from './coordination.mjs';
export const maximumTasks = 1024;
export const maximumCapacity = 1024;

const runIndexes = new WeakMap();
const processExists=pid=>{if(!Number.isSafeInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}};
function indexOf(r) {
  let index = runIndexes.get(r);
  if (index) return index;
  const teamTasks = new Map(),
    children = new Map(),
    consumers = new Map();
  for (const task of r.tasks) {
    if (!teamTasks.has(task.teamId)) teamTasks.set(task.teamId, []);
    teamTasks.get(task.teamId).push(task);
    for (const id of task.deps) {
      if (!consumers.has(id)) consumers.set(id, new Set());
      consumers.get(id).add(task);
    }
  }
  for (const team of r.teams) {
    if (!children.has(team.parentId)) children.set(team.parentId, []);
    children.get(team.parentId).push(team);
  }
  index = {
    tasks: new Map(r.tasks.map((t) => [t.id, t])),
    teams: new Map(r.teams.map((t) => [t.id, t])),
    bees: new Map(r.bees.map((b) => [b.id, b])),
    teamTasks,
    children,
    consumers,
  };
  runIndexes.set(r, index);
  return index;
}

const workerFile = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const active = (r) => r.status === 'running';
const online = (b) => b.status === 'online';
const getTask = (r, id) => indexOf(r).tasks.get(id);
const getTeam = (r, id) => indexOf(r).teams.get(id);
const getBee = (r, id) => indexOf(r).bees.get(id);
const mkTeam = (id, name, parentId) => ({
  id,
  name,
  parentId,
  leadId: null,
  status: 'active',
});
const mkTask = (id, kind, name, teamId, deps) => ({
  id,
  kind,
  name,
  teamId,
  deps,
  status: deps.length ? 'waiting' : 'ready',
  attempt: 0,
  owner: null,
  previousOwner: null,
  held: false,
  reason: '',
  retryAt: 0,
  createdAt: Date.now(),
  startedAt: null,
  finishedAt: null,
  blockedAt: null,
  result: null,
  failures: 0,
});

export class Swarm extends EventEmitter {
  constructor({
    dataDir,
    pace = 4300,
    tickMs = 300,
    recoverMs = 3800,
    timeout = 180000,
    harness = false,
    workerLimit = 16,
    modelConcurrency = 8,
    model = process.env.HIVE_MODEL || 'deepseek-v4-flash',
    store,
    models,
  }) {
    super();
    this.setMaxListeners(0);
    this.dataDir = dataDir;
    this.pace = pace;
    this.recoverMs = recoverMs;
    this.timeout = timeout;
    if (!Number.isInteger(workerLimit) || workerLimit < 1 || workerLimit > 128)
      throw Error('执行进程数应为 1 至 128');
    this.workerLimit = workerLimit;
    this.ownsModels = !models;
    this.models = models || new ModelGate(modelConcurrency);
    this.harness = harness;
    this.model = model;
    mkdirSync(dataDir, { recursive: true });
    this.ownsStore = !store;
    this.store = store || new Store(join(dataDir, 'hive.sqlite'));
    this.runs = new Map(this.store.all().map((r) => [r.id, r]));
    this.workers = new Map();
    this.stoppingWorkers=new Map();
    this.store.db.exec('CREATE TABLE IF NOT EXISTS legacy_pending_stops(workerId TEXT PRIMARY KEY,runId TEXT NOT NULL,pid INTEGER,helperPid INTEGER)');
    for(const stop of this.store.db.prepare('SELECT * FROM legacy_pending_stops').all())if(stop.pid&&!processExists(stop.pid)&&!processExists(stop.helperPid))this.store.db.prepare('DELETE FROM legacy_pending_stops WHERE workerId=?').run(stop.workerId);
    this.chat = new Conversation(this);
    this.coordination = new Coordination(this);
    this.atomic(() => {
      for (const r of this.runs.values()) {
        if (!active(r)) continue;
        for (const b of r.bees.filter(online))
          this.lose(r, b, '服务重新启动，原执行会话已结束');
        this.record(r, 'run.recovered', '蜂巢服务已恢复，继续处理未交付任务');
      }
    });
    this.chat.recover();
    this.timer = setInterval(() => {
      const runs = [...this.runs.values()].filter(active);
      const offset =
        (runs.findIndex((r) => r.id === this.lastDispatchedRun) + 1) %
        Math.max(1, runs.length);
      const allocations = this.allocations();
      for (let i = 0; i < runs.length; i++)
        this.atomic(() =>
          this.tick(runs[(offset + i) % runs.length], allocations),
        );
    }, tickMs);
  }
  atomic(work) {
    if (this.pending) return work();
    this.pending = [];
    try {
      const value = this.store.batch(work);
      const events = this.pending;
      this.pending = null;
      for (const event of events) this.emit(event.runId, event);
      return value;
    } finally {
      this.pending = null;
    }
  }
  record(r, kind, message, links = {}, level = 'info', data = {}) {
    const at = Date.now();
    const e = {
      runId: r.id,
      seq: ++r.seq,
      at,
      kind,
      level,
      message,
      ...links,
      data,
    };
    r.updatedAt = at;
    r.peakOnline = Math.max(r.peakOnline, r.bees.filter(online).length);
    this.store.persist(r, e);
    this.pending.push(e);
    return e;
  }
  create(options) {
    return this.atomic(() => this.createRun(options));
  }
  createRun(options = {}) {
    const {
      capacity = 8,
      mode = 'harness',
      drill = false,
      pace = this.pace,
    } = options;
    if (!Number.isFinite(pace) || pace < 0 || pace > 10000)
      throw Error('演练间隔应为 0 至 10000 毫秒');
    const type = options.workflow ?? (options.goal ? 'brief' : 'migration');
    const adapter = workflow(type),
      settings = adapter.prepare(options);
    const name =
      options.name ??
      (type === 'migration' ? '接口超时单位迁移' : settings.goal.slice(0, 48));
    if (typeof name !== 'string' || !name.trim() || name.length > 80)
      throw Error('运行名称应为 1 至 80 个字符');
    if (
      !Number.isInteger(capacity) ||
      capacity < 2 ||
      capacity > maximumCapacity
    )
      throw Error('并发名额应为 2 至 ' + maximumCapacity);
    if (
      !['local', 'harness'].includes(mode) ||
      (mode === 'harness' && !this.harness)
    )
      throw Error(
        '模型执行尚未配置，请配置 DEEPSEEK_API_KEY 和 DeepSeek Harness SDK。调度演练需要显式选择 local。',
      );
    if (typeof drill !== 'boolean') throw Error('故障演练开关无效');
    const at = Date.now();
    const r = {
      id: randomUUID(),
      name: name.trim(),
      ...settings,
      workflow: type,
      mode,
      ...(mode === 'harness' ? { model: this.model } : {}),
      capacity,
      pace,
      drill,
      drillDone: false,
      status: 'running',
      createdAt: at,
      updatedAt: at,
      finishedAt: null,
      seq: 0,
      peakOnline: 0,
      peakExecuting: 0,
      teams: [mkTeam('hive', '蜂后', null)],
      bees: [],
      tasks: [],
      ...(type === 'brief'
        ? {
            autonomy: autonomyPolicy(options, mode),
            requests: [],
            goalVersion: 1,
          }
        : {}),
    };
    this.runs.set(r.id, r);
    this.record(
      r,
      'run.created',
      '蜂巢已接收目标，分配 ' + capacity + ' 个同时在线名额',
      {},
      'info',
      { mode, ...(r.model ? { model: r.model } : {}) },
    );
    if (type === 'brief')
      this.chat.message(r, {
        channel: 'all',
        sender: 'human',
        author: '操作者',
        text: r.goal,
        purpose: 'goal',
      });
    this.addSpec(r, adapter.first);
    this.tick(r);
    return r;
  }
  addSpec(r, { id, kind, name, teamId, deps, gate, ...extra }) {
    const t = { ...mkTask(id, kind, name, teamId, [...deps]), ...extra };
    this.addTask(r, t);
    if (gate) {
      t.reviewGate = true;
      t.held = true;
      t.status = 'blocked';
      t.blockedAt = Date.now();
      t.reason = '交付前需要操作者确认';
      this.record(
        r,
        'task.held',
        name + '需要人工确认',
        { taskId: t.id, teamId },
        'warn',
        { review: true },
      );
      this.chat.message(r, {
        channel: 'all',
        sender: 'agent',
        author: '蜂后',
        text:
          '「' +
          name +
          '」需要人工确认。可以先查看各队成果，再从群里恢复此任务。',
        taskId: t.id,
        purpose: 'review',
        source: 'control',
      });
    }
  }
  addTask(r, t) {
    const index = indexOf(r);
    if (
      index.tasks.has(t.id) ||
      (t.kind === 'coordination'
        ? r.tasks.filter((x) => x.kind === 'coordination').length >= 4096
        : r.tasks.filter((x) => x.kind !== 'coordination').length >=
          maximumTasks + 2)
    )
      throw Error('任务编号重复或超过运行容量');
    if (r.autonomy?.enabled) t.revision ??= 1;
    r.tasks.push(t);
    index.tasks.set(t.id, t);
    if (!index.teamTasks.has(t.teamId)) index.teamTasks.set(t.teamId, []);
    index.teamTasks.get(t.teamId).push(t);
    for (const dep of t.deps) {
      if (!index.consumers.has(dep)) index.consumers.set(dep, new Set());
      index.consumers.get(dep).add(t);
    }
    this.record(
      r,
      'task.created',
      t.name + (t.deps.length ? '，等待前置交付' : '已进入任务队列'),
      { taskId: t.id, teamId: t.teamId },
      'info',
      { dependsOn: t.deps },
    );
  }
  team(r, id, name, parentId) {
    const index = indexOf(r);
    if (index.teams.has(id)) throw Error('团队编号重复');
    const team = mkTeam(id, name, parentId);
    if (r.autonomy?.enabled) {
      team.memberLimit = r.autonomy.initialMembers;
      team.memberMax = r.autonomy.maxMembers;
    }
    r.teams.push(team);
    index.teams.set(id, team);
    if (!index.children.has(parentId)) index.children.set(parentId, []);
    index.children.get(parentId).push(team);
    this.record(
      r,
      'team.created',
      getTeam(r, parentId).name + '组建了' + name,
      { teamId: id },
      'info',
      { parentId },
    );
    return team;
  }
  applyPlan(r, t) {
    const {
      teams = [],
      tasks = [],
      extend,
    } = workflow(r.workflow).expand(r, t);
    for (const g of teams) this.team(r, g.id, g.name, g.parentId);
    if (extend) {
      const task = getTask(r, extend.task);
      this.dependencies(r, task, [...task.deps, ...extend.deps]);
    }
    for (const item of tasks) this.addSpec(r, item);
    if (teams.length)
      this.chat.message(r, {
        channel: 'all',
        sender: 'agent',
        author: '蜂后',
        source: 'control',
        purpose: 'plan',
        taskId: t.id,
        text:
          '已组建' +
          teams.map((g) => '「' + g.name + '」').join('、') +
          '，本次派发 ' +
          tasks.length +
          ' 项任务。',
      });
  }
  allocations() {
    const now = Date.now(),
      allocations = new Map();
    for (const run of this.runs.values()) {
      if (!active(run)) continue;
      let running = 0,
        ready = 0;
      for (const task of run.tasks) {
        if (task.status === 'running') {
          running++;
          continue;
        }
        if (
          task.held ||
          task.waitingOn ||
          this.coordination.teamPaused(run, task.teamId) ||
          ['done', 'failed', 'stopped'].includes(task.status) ||
          task.retryAt > now
        )
          continue;
        if (task.deps.every((id) => getTask(run, id)?.status === 'done'))
          ready++;
      }
      if (running + ready)
        allocations.set(run.id, { running, demand: running + ready });
    }
    return allocations;
  }
  tick(r, allocations = this.allocations()) {
    const now = Date.now();
    this.coordination.tick(r, now);
    for (const b of r.bees.filter(online)) {
      const job = getTask(r, b.taskId);
      if (this.workers.has(r.id + b.id) && now - b.lastSeen > 15000)
        this.lose(r, b, '超过 15 秒没有收到心跳');
      else if (
        job &&
        (r.mode !== 'harness' || job.modelStartedAt) &&
        now - (job.modelStartedAt || job.startedAt) > this.timeout
      )
        this.lose(r, b, '本次执行超过任务时限');
      else if (
        r.drill &&
        !r.drillDone &&
        b.role === 'lead' &&
        workflow(r.workflow).drillTarget(job) &&
        now - job.startedAt >= Math.max(150, (r.pace ?? this.pace) / 3)
      ) {
        r.drillDone = true;
        this.lose(r, b, '故障演练中终止了队长进程');
      }
    }
    if (!active(r)) return;
    for (const team of r.teams) {
      const former = getBee(r, team.leadId);
      if (team.status !== 'active' || former?.status !== 'lost') continue;
      const successor = r.bees.find((b) => online(b) && b.teamId === team.id);
      if (successor) {
        successor.role = 'lead';
        successor.name = '替补队长 ' + successor.id;
        team.leadId = successor.id;
        former.successor = successor.id;
        this.record(
          r,
          'team.succeeded',
          successor.name + '接任' + team.name + '负责人',
          { teamId: team.id, beeId: successor.id },
          'info',
          { predecessor: former.id },
        );
      }
    }
    if (!r.bees.some((b) => online(b) && b.role === 'queen'))
      this.available(r, 'hive');
    const queue = r.autonomy?.enabled
      ? [
          ...r.tasks.filter((t) => t.kind === 'coordination'),
          ...r.tasks.filter((t) => t.kind !== 'coordination'),
        ]
      : r.tasks;
    for (const t of queue) {
      if (!active(r)) return;
      if (
        t.held ||
        t.waitingOn ||
        this.coordination.teamPaused(r, t.teamId) ||
        ['done', 'running', 'failed', 'stopped'].includes(t.status)
      )
        continue;
      if (t.retryAt > now) continue;
      const pending = t.deps
        .map((id) => getTask(r, id))
        .filter((d) => !d || d.status !== 'done');
      if (pending.length) {
        const bad = pending.find(
          (d) => d && ['blocked', 'failed'].includes(d.status),
        );
        const status = bad ? 'blocked' : 'waiting';
        const reason = bad
          ? '前置任务受阻 · ' + bad.name
          : '等待 ' +
            pending
              .slice(0, 3)
              .map((d) => d?.name || '前置产物')
              .join('、') +
            (pending.length > 3 ? ' 等 ' + pending.length + ' 项交付' : '');
        if (t.status !== status || t.reason !== reason) {
          t.status = status;
          t.reason = reason;
          t.blockedAt = bad ? t.blockedAt || now : null;
          this.record(
            r,
            bad ? 'task.blocked' : 'task.waiting',
            t.name + ' · ' + reason,
            { taskId: t.id, teamId: t.teamId },
            bad ? 'warn' : 'info',
            { dependsOn: pending.map((x) => x?.id) },
          );
        }
        continue;
      }
      if (t.status !== 'ready') {
        t.status = 'ready';
        t.reason = '';
        t.retryAt = 0;
        t.blockedAt = null;
        this.record(r, 'task.ready', t.name + '可以开始', {
          taskId: t.id,
          teamId: t.teamId,
        });
      }
      const occupied = [...this.workers.values()].filter(
        (h) => h.bee.taskId,
      ).length;
      const free = this.workerLimit - occupied;
      if (free <= 0) continue;
      const share = Math.floor(
        this.workerLimit / Math.max(1, allocations.size),
      );
      let reserved = 0;
      for (const [id, allocation] of allocations)
        if (id !== r.id)
          reserved += Math.max(
            0,
            Math.min(share, allocation.demand) - allocation.running,
          );
      if (free <= reserved) continue;
      const lead =
        t.kind === 'coordination'
          ? getBee(r, getTeam(r, t.teamId)?.leadId)
          : null;
      const b =
        t.kind === 'coordination' && online(lead || {}) && lead.taskId
          ? null
          : this.available(r, t.teamId, t.preferredBeeId);
      if (b) {
        this.assign(r, t, b);
        if (t.status === 'running' && allocations.has(r.id))
          allocations.get(r.id).running++;
      }
    }
    if (!active(r)) return;
    this.closeTeams(r);
    if (
      getTask(r, workflow(r.workflow).finalId)?.status === 'done' &&
      !this.coordination.pending(r)
    ) {
      try {
        workflow(r.workflow).publish(this.dataDir, r);
        this.finish(r, 'completed', workflow(r.workflow).complete);
      } catch (error) {
        this.finish(
          r,
          'failed',
          '验收已通过，但写入交付目录失败 · ' + error.message,
        );
      }
    }
  }
  available(r, teamId, preferred) {
    const chosen = getBee(r, preferred);
    if (chosen && online(chosen) && chosen.teamId === teamId && !chosen.taskId)
      return chosen;
    const free = r.bees.find(
      (b) => online(b) && b.teamId === teamId && !b.taskId,
    );
    if (free) return free;
    if (!this.coordination.canSpawn(r, teamId)) return null;
    if (r.bees.filter(online).length >= r.capacity) {
      const idle = r.bees.find(
        (b) =>
          online(b) && !b.taskId && b.teamId !== 'hive' && b.teamId !== teamId,
      );
      if (!idle) return null;
      this.retire(r, idle, '归还并发名额，交由有待办工作的团队使用');
    }
    return this.spawnBee(r, teamId);
  }
  spawnBee(r, teamId, extra = {}) {
    if (
      !this.coordination.canSpawn(r, teamId) ||
      r.bees.filter(online).length >= r.capacity
    )
      return null;
    const team = getTeam(r, teamId);
    const predecessor = getBee(r, team.leadId);
    const role =
      teamId === 'hive'
        ? 'queen'
        : !predecessor || !online(predecessor)
          ? 'lead'
          : 'worker';
    const id = 'B-' + String(r.bees.length + 1).padStart(3, '0');
    const title =
      role === 'queen'
        ? '蜂后'
        : role === 'lead'
          ? predecessor?.status === 'lost'
            ? '替补队长'
            : '队长'
          : '工蜂';
    const b = {
      id,
      name: title + ' ' + id,
      role,
      teamId,
      status: 'online',
      bornAt: Date.now(),
      lastSeen: Date.now(),
      endedAt: null,
      reason: '',
      taskId: null,
      ...extra,
    };
    r.bees.push(b);
    indexOf(r).bees.set(b.id, b);
    if (role !== 'worker') team.leadId = id;
    if (role !== 'worker' && predecessor?.status === 'lost')
      predecessor.successor = id;
    this.record(
      r,
      'bee.joined',
      b.name + '加入' + team.name,
      { teamId, beeId: id },
      'info',
      {
        role,
        ...(extra.requestId
          ? { requestId: extra.requestId, mission: extra.mission }
          : {}),
        predecessor: predecessor?.status === 'lost' ? predecessor.id : null,
      },
    );
    return b;
  }
  attachWorker(r, b) {
    const key = r.id + b.id;
    if (this.workers.has(key)) return true;
    const idle = [...this.workers.entries()].find(([, h]) => !h.bee.taskId);
    if (idle) {
      const [oldKey, handle] = idle;
      this.workers.delete(oldKey);
      handle.run = r;
      handle.bee = b;
      handle.key = key;
      handle.helperPid = 0;
      handle.abort = new AbortController();
      this.workers.set(key, handle);
      b.lastSeen = Date.now();
      return true;
    }
    if (this.workers.size >= this.workerLimit) return false;
    b.lastSeen = Date.now();
    const child = fork(workerFile, [], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const handle = {
      child,
      key,
      helperPid: 0,
      run: r,
      bee: b,
      abort: new AbortController(),
      permit: null,
    };
    this.executorStarts = (this.executorStarts || 0) + 1;
    this.workers.set(key, handle);
    child.on('message', (msg) => {
      const { run: r, bee: b, key } = handle;
      if(msg.type==='helper'&&this.stoppingWorkers.get(key)===handle){handle.helperPid=msg.pid;if(!this.closed)this.store.db.prepare('UPDATE legacy_pending_stops SET helperPid=? WHERE workerId=?').run(msg.pid,key);return;}
      if (this.workers.get(key) !== handle) return;
      if (msg.type === 'beat' && online(b)) {
        b.lastSeen = Date.now();
        return;
      }
      if (this.closed || !online(b) || this.workers.get(key) !== handle) return;
      this.atomic(() => {
        if (!online(b) || this.closed) return;
        b.lastSeen = Date.now();
        if (msg.type === 'helper') {
          handle.helperPid = msg.pid;
          return;
        }
        if (msg.type === 'beat') return;
        const t = getTask(r, msg.task);
        if (
          !t ||
          t.status !== 'running' ||
          t.owner !== b.id ||
          t.attempt !== msg.attempt ||
          b.taskId !== t.id
        )
          return;
        const links = { taskId: t.id, beeId: b.id, teamId: b.teamId };

        if (msg.type === 'model.request') {
          this.recordModel(r, 'queued', links);
          this.models
            .acquire(r.id + ':' + b.id + ':' + t.attempt, {
              runId: r.id,
              signal: handle.abort.signal,
            })
            .then((permit) => {
              if (
                this.closed ||
                !online(b) ||
                this.workers.get(key) !== handle ||
                t.status !== 'running' ||
                t.owner !== b.id
              ) {
                permit.release();
                return;
              }
              handle.permit = permit;
              this.atomic(() => {
                t.modelStartedAt = Date.now();
                this.recordModel(r, 'started', links, {
                  queueMs: permit.waitMs,
                });
              });
              child.send({
                op: 'model.permit',
                task: t.id,
                attempt: t.attempt,
              });
            })
            .catch((error) => {
              if (!this.closed && !handle.abort.signal.aborted && online(b))
                this.atomic(() => this.failAttempt(r, t, b, error.message));
            });
          return;
        }
        if (msg.type === 'model.metrics') {
          handle.permit?.release();
          handle.permit = null;
          this.recordModel(r, 'finished', links, msg.metrics);
          return;
        }
        if (msg.type === 'progress') {
          this.record(
            r,
            'task.progress',
            b.name + '已读取“' + t.name + '”的输入',
            links,
            'info',
            { attempt: t.attempt },
          );
          this.chat.message(r, {
            channel: t.teamId,
            sender: 'agent',
            author: b.name,
            beeId: b.id,
            taskId: t.id,
            purpose: 'work',
            source: 'worker',
            text:
              '我已领取「' +
              t.name +
              '」' +
              (msg.readCount
                ? '，读入 ' + msg.readCount + ' 条可见消息。'
                : '。'),
          });
        } else if (msg.type === 'failed') {
          handle.permit?.release();
          handle.permit = null;
          if (r.mode === 'harness') this.recordModel(r, 'failed', links);
          this.failAttempt(r, t, b, msg.message);
        } else if (msg.type === 'done') {
          try {
            if (!this.coordination.inputsCurrent(r, t)) {
              this.resetTask(r, t, '前置结果版本已变化');
              return;
            }
            if (this.coordination.consume(r, t, b, msg.result)) return;
            const w = workflow(r.workflow);
            const question = w.question?.(t, msg.result);
            if (question) {
              t.awaitingHuman = question;
              t.previousOwner = b.id;
              t.owner = null;
              t.held = true;
              t.status = 'blocked';
              t.reason = question;
              t.blockedAt = Date.now();
              b.taskId = null;
              this.record(r, 'task.question', question, links, 'warn', {
                attempt: t.attempt,
              });
              this.chat.message(r, {
                channel: t.teamId,
                sender: 'agent',
                author: b.name,
                beeId: b.id,
                taskId: t.id,
                text: question,
                purpose: 'question',
                source: r.mode === 'harness' ? 'harness' : 'worker',
              });
              return;
            }
            w.validate(t.kind, w.input(r, t), msg.result);
            if (this.coordination.review(r, t, b, msg.result)) return;
          } catch (err) {
            this.failAttempt(r, t, b, err.message);
            return;
          }
          this.deliver(r, t, b, msg.result);
        }
      });
    });
    child.on('error', () => {
      const { run: r, bee: b, key } = handle;
      if (!this.closed && online(b) && this.workers.get(key) === handle)
        this.atomic(() => this.lose(r, b, '工蜂进程启动或通信失败'));
    });
    child.on('exit', () => {
      const { run: r, bee: b, key } = handle;
      if (!this.closed && online(b) && this.workers.get(key) === handle)
        this.atomic(() => this.lose(r, b, '工蜂进程意外退出'));
    });
    return true;
  }
  deliver(r, t, b, result) {
    const links = { taskId: t.id, beeId: b?.id, teamId: t.teamId };
    t.result = result;
    t.status = 'done';
    t.finishedAt = Date.now();
    if (b?.taskId === t.id) b.taskId = null;
    t.reason = '';
    this.record(
      r,
      t.kind === 'contract' ? 'fact.published' : 'task.delivered',
      t.name +
        (t.kind === 'contract' ? '已共享给依赖它的团队' : '已交付并通过检查'),
      links,
      'info',
      { attempt: t.attempt },
    );
    this.applyPlan(r, t);
    const targets = new Set(
      [...(indexOf(r).consumers.get(t.id) || [])]
        .filter((x) => x.teamId !== t.teamId)
        .map((x) => x.teamId),
    );
    const content =
      typeof t.result?.handoff === 'string'
        ? t.result.handoff
        : '「' + t.name + '」已交付，可读取本次验收结果。';
    this.chat.message(r, {
      channel: t.teamId,
      sender: 'agent',
      author: b?.name || getTeam(r, t.teamId)?.name || '蜂后',
      beeId: b?.id,
      taskId: t.id,
      text: content,
      purpose: 'delivery',
      source:
        r.mode === 'harness' && typeof t.result?.handoff === 'string'
          ? 'harness'
          : 'worker',
    });
    for (const dest of targets)
      this.chat.message(r, {
        channel: dest,
        sender: 'agent',
        author: b?.name || getTeam(r, t.teamId)?.name || '蜂后',
        beeId: b?.id,
        taskId: t.id,
        fromTeamId: t.teamId,
        text: content,
        purpose: 'handoff',
        source:
          r.mode === 'harness' && typeof t.result?.handoff === 'string'
            ? 'harness'
            : 'worker',
      });
    this.coordination.afterDelivery(r, t);
  }
  task(r, id) {
    return getTask(r, id);
  }
  group(r, id) {
    return getTeam(r, id);
  }
  bee(r, id) {
    return getBee(r, id);
  }
  dependencies(r, t, deps) {
    for (const id of t.deps) indexOf(r).consumers.get(id)?.delete(t);
    t.deps = [...new Set(deps)];
    for (const id of t.deps) {
      if (!indexOf(r).consumers.has(id))
        indexOf(r).consumers.set(id, new Set());
      indexOf(r).consumers.get(id).add(t);
    }
    this.record(
      r,
      'task.dependencies',
      t.name + '更新前置交付',
      { taskId: t.id, teamId: t.teamId },
      'info',
      { dependsOn: t.deps },
    );
  }
  resetTask(r, t, reason, revision = false) {
    if (t.pendingRequest) {
      delete t.pendingRequest;
      delete t.waitingOn;
    }
    const b = getBee(r, t.owner);
    if (b?.taskId === t.id) {
      b.taskId = null;
      this.stopChild(r, b);
    }
    if (revision) {
      if (t.result || t.draft)
        (t.history ??= []).push({
          revision: t.revision ?? 1,
          result: t.result || t.draft,
          at: Date.now(),
          reason,
        });
      t.revision = (t.revision ?? 1) + 1;
    }
    t.previousOwner = t.owner || t.previousOwner;
    t.owner = null;
    t.result = null;
    t.draft = null;
    t.status = 'waiting';
    t.reason = reason;
    t.finishedAt = null;
    t.retryAt = 0;
    t.failures = 0;
    t.modelStartedAt = null;
    this.record(
      r,
      revision ? 'task.revised' : 'task.interrupted',
      t.name + ' · ' + reason,
      { taskId: t.id, teamId: t.teamId, beeId: b?.id },
      'warn',
      { revision: t.revision, dependsOn: t.deps },
    );
  }
  moveTask(r, t, teamId, requestId, invalidated = false) {
    const previousTeamId = t.teamId;
    this.resetTask(r, t, '已调整负责团队', !invalidated);
    indexOf(r).teamTasks.set(
      previousTeamId,
      (indexOf(r).teamTasks.get(previousTeamId) || []).filter((x) => x !== t),
    );
    t.teamId = teamId;
    if (!indexOf(r).teamTasks.has(teamId)) indexOf(r).teamTasks.set(teamId, []);
    indexOf(r).teamTasks.get(teamId).push(t);
    this.record(
      r,
      'task.moved',
      t.name + '转交给' + getTeam(r, teamId).name,
      { taskId: t.id, teamId, requestId },
      'info',
      { previousTeamId, revision: t.revision },
    );
  }
  assign(r, t, b) {
    if (!this.attachWorker(r, b)) return;
    this.executorAssignments = (this.executorAssignments || 0) + 1;
    this.lastDispatchedRun = r.id;
    t.modelStartedAt = null;
    t.inputVersions = Object.fromEntries(
      t.deps.map((id) => [id, getTask(r, id)?.revision ?? 1]),
    );
    t.goalVersion = r.goalVersion ?? 1;
    t.owner = b.id;
    t.attempt++;
    t.startedAt = Date.now();
    t.status = 'running';
    t.reason = '';
    t.blockedAt = null;
    b.taskId = t.id;
    const executing = [...this.workers.values()].filter(
      (h) => h.run === r && h.bee.taskId,
    ).length;
    r.peakExecuting = Math.max(r.peakExecuting || 0, executing);
    const links = { taskId: t.id, beeId: b.id, teamId: b.teamId };
    this.record(
      r,
      t.previousOwner ? 'task.reassigned' : 'task.started',
      b.name + (t.previousOwner ? '接手' : '开始') + '“' + t.name + '”',
      links,
      'info',
      {
        executorPid: this.workers.get(r.id + b.id).child.pid,
        attempt: t.attempt,
        previousBeeId: t.previousOwner,
        mode: r.mode,
        ...(r.model ? { model: r.model } : {}),
      },
    );
    const { child } = this.workers.get(r.id + b.id);
    const folder = join(
      this.dataDir,
      'workspaces',
      r.id,
      t.id,
      String(t.attempt),
    );
    child.send(
      {
        op: 'work',
        task: t.id,
        kind: t.kind,
        attempt: t.attempt,
        mode: r.mode,
        model: r.model || this.model,
        folder,
        pace: r.pace ?? this.pace,
        workflow: r.workflow,
        input:
          t.kind === 'coordination'
            ? this.coordination.input(r, t)
            : workflow(r.workflow).input(r, t),
        conversation: this.chat.context(r, t.teamId, t.id),
        instruction:
          t.kind === 'coordination'
            ? this.coordination.instruction
            : workflow(r.workflow).instructions[t.kind],
        maxTokens:
          t.kind === 'brief-plan'
            ? Math.min(
                16384,
                Math.max(4096, (r.input.steps?.length || 0) * 160),
              )
            : 4096,
      },
      (err) => {
        if (err && !this.closed && online(b))
          this.atomic(() => this.lose(r, b, '派发任务时连接已关闭'));
      },
    );
  }
  stopChild(r, b) {
    const key = r.id + b.id;
    const h = this.workers.get(key);
    if (!h) return;
    this.workers.delete(key);
    this.stoppingWorkers.set(key,h);
    this.store.db.prepare('INSERT OR REPLACE INTO legacy_pending_stops VALUES(?,?,?,?)').run(key,r.id,h.child.pid??null,h.helperPid||null);
    let exited=h.child.exitCode!==null||h.child.signalCode!=null,finished=false,resolveStop;
    h.stopped=new Promise(resolve=>resolveStop=resolve);
    let timer;
    const confirm=()=>{
      if(finished)return;
      if(this.closed){clearInterval(timer);return;}
      if(!exited||processExists(h.helperPid))return;
      finished=true;clearInterval(timer);this.stoppingWorkers.delete(key);this.store.db.prepare('DELETE FROM legacy_pending_stops WHERE workerId=?').run(key);resolveStop();
    };
    h.child.once('exit',()=>{exited=true;confirm();});
    h.child.once('close',()=>{exited=true;confirm();});
    timer=setInterval(confirm,100);timer.unref();
    h.abort.abort();
    h.permit?.release();
    if (
      h.helperPid &&
      process.platform === 'win32' &&
      h.child.pid &&
      h.child.exitCode === null
    ) {
      const kill = spawn(
        'taskkill',
        ['/PID', String(h.child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' },
      );
      kill.on('error', () => h.child.kill());
    } else {
      if (h.child.connected) h.child.disconnect();
      if (process.platform !== 'win32' && h.child.pid) {
        try {
          process.kill(-h.child.pid, 'SIGTERM');
        } catch {
          h.child.kill();
        }
      } else h.child.kill();
    }
    confirm();
  }
  hasStopping(runId){return !!this.store.db.prepare('SELECT 1 FROM legacy_pending_stops WHERE runId=? LIMIT 1').get(runId);}
  lose(r, b, why) {
    if (!active(r) || !online(b)) return;
    const t = getTask(r, b.taskId);
    b.status = 'lost';
    b.endedAt = Date.now();
    b.reason = why;
    b.taskId = null;
    this.record(
      r,
      'bee.lost',
      b.name + '异常退出 · ' + why,
      { beeId: b.id, teamId: b.teamId, taskId: t?.id },
      'error',
    );
    this.stopChild(r, b);
    if (t?.status === 'running' && t.owner === b.id)
      this.failAttempt(r, t, b, why);
  }
  failAttempt(r, t, b, reason) {
    t.failures++;
    t.lastError = reason;
    t.previousOwner = b.id;
    t.owner = null;
    b.taskId = null;
    t.reason = reason;
    t.blockedAt = Date.now();
    t.retryAt = t.blockedAt + this.recoverMs;
    t.status = t.failures >= 3 ? 'failed' : 'blocked';
    const message =
      t.name +
      ' · ' +
      reason +
      (t.status === 'failed' ? '，已用完三次尝试' : '，等待重新派发');
    this.record(
      r,
      t.status === 'failed' ? 'task.failed' : 'task.blocked',
      message,
      { beeId: b.id, taskId: t.id, teamId: t.teamId },
      'warn',
      { attempt: t.attempt, retryAt: t.retryAt },
    );
    if (t.status === 'failed' && r.autonomy?.enabled)
      this.coordination.failure(r, t, message);
    else if (t.status === 'failed') this.finish(r, 'failed', message);
  }
  retire(r, b, reason) {
    if (
      active(r) &&
      b.loan &&
      !b.taskId &&
      this.coordination.returnBee(r, b, reason)
    )
      return;
    b.status = 'retired';
    b.endedAt = Date.now();
    b.reason = reason;
    b.taskId = null;
    this.record(r, 'bee.retired', b.name + '正常收工 · ' + reason, {
      beeId: b.id,
      teamId: b.teamId,
    });
    this.stopChild(r, b);
  }
  closeTeams(r) {
    for (const team of [...r.teams].reverse()) {
      if (team.id === 'hive' || team.status !== 'active') continue;
      const own = indexOf(r).teamTasks.get(team.id) || [];
      const children = indexOf(r).children.get(team.id) || [];
      if (
        (!own.length && !children.length) ||
        !own.every((t) => ['done', 'stopped'].includes(t.status)) ||
        this.coordination.teamPending(r, team.id) ||
        children.some((g) => g.status !== 'closed')
      )
        continue;
      for (const b of r.bees.filter((b) => online(b) && b.teamId === team.id))
        this.retire(r, b, '本队交付已完成');
      team.status = 'closed';
      this.record(r, 'team.closed', team.name + '完成交付并解散', {
        teamId: team.id,
      });
    }
  }
  finish(r, status, message) {
    if (!active(r)) return;
    r.status = status;
    r.finishedAt = Date.now();
    for (const t of r.tasks)
      if (!['done', 'failed'].includes(t.status)) {
        t.status = 'stopped';
        t.reason = '本次运行已结束';
      }
    for (const b of r.bees.filter(online)) this.retire(r, b, '本次运行已结束');
    for (const team of r.teams) team.status = 'closed';
    this.chat.message(r, {
      channel: 'all',
      sender: 'agent',
      author: '蜂后',
      text: message,
      purpose: 'result',
      source: 'control',
    });
    this.record(
      r,
      'run.' + status,
      message,
      {},
      status === 'failed' ? 'error' : 'info',
    );
  }
  control(r, op, id) {
    this.workspace?.assertVisible('run',r.id);
    return this.atomic(() => this.command(r, op, id));
  }
  checkCommand(r, op, id, reason = '') {
    if (!['running', 'paused'].includes(r.status))
      throw Error('本次运行已经结束');
    if (['pause-team', 'resume-team'].includes(op)) {
      if (!getTeam(r, id) || id === 'hive') throw Error('请选择业务团队');
      if ((op === 'pause-team') === !!getTeam(r, id).paused)
        throw Error('操作与团队状态不符');
      return;
    }
    if (op === 'pause' || op === 'resume') {
      if ((op === 'pause') !== (r.status === 'running'))
        throw Error('操作与当前运行状态不符');
      return;
    }
    if (op === 'exit') {
      if (!active(r) || !online(getBee(r, id) || {}))
        throw Error('该成员已经离线');
      return;
    }
    const t = getTask(r, id);
    if (!t || ['done', 'failed', 'stopped'].includes(t.status))
      throw Error('此任务已结束或不存在');
    if (op === 'release' && t.awaitingHuman && !reason.trim())
      throw Error('请在群聊中回答成员的问题，再恢复任务');
    if (!['hold', 'release'].includes(op) || (op === 'hold') === t.held)
      throw Error('操作与当前任务状态不符');
  }
  command(r, op, id, reason = '') {
    this.checkCommand(r, op, id, reason);
    if (['pause-team', 'resume-team'].includes(op))
      return this.coordination.pauseTeam(r, id, op === 'pause-team', reason);
    if (op === 'pause') {
      this.coordination.freeze(r);
      r.status = 'paused';
      for (const t of r.tasks) {
        if (t.status !== 'running') continue;
        const previous = t.owner;
        t.previousOwner = previous;
        t.owner = null;
        t.status = 'waiting';
        t.reason = '蜂群已暂停，等待恢复';
        this.record(
          r,
          'task.interrupted',
          t.name + '随蜂群暂停',
          { taskId: t.id, teamId: t.teamId, beeId: previous },
          'warn',
        );
      }
      for (const b of r.bees.filter(online))
        this.retire(r, b, '操作者暂停蜂群');
      this.record(r, 'run.paused', reason || '操作者暂停了蜂群', {}, 'warn');
      return;
    }
    if (op === 'resume') {
      this.coordination.thaw(r);
      r.status = 'running';
      this.record(r, 'run.resumed', reason || '操作者恢复了蜂群调度');
      return;
    }

    if (op === 'exit') {
      const b = getBee(r, id);
      if (!b || !online(b)) throw Error('该成员已经离线');
      this.lose(r, b, '操作者终止了工蜂进程');
      return;
    }
    const t = getTask(r, id);
    if (!t || ['done', 'failed', 'stopped'].includes(t.status))
      throw Error('此任务已结束或不存在');
    if (op === 'hold' && !t.held) {
      const b = getBee(r, t.owner);
      if (t.status === 'running' && b) {
        t.previousOwner = b.id;
        t.owner = null;
        this.retire(r, b, '操作者中断了本次尝试');
      }
      t.held = true;
      t.status = 'blocked';
      t.reason = reason || '操作者挂起，等待手动恢复';
      t.blockedAt = Date.now();
      this.record(
        r,
        'task.held',
        t.name + '被手动挂起',
        { taskId: t.id, teamId: t.teamId },
        'warn',
      );
    } else if (op === 'release' && t.held) {
      if (t.awaitingHuman) {
        (t.answers ??= []).push({
          question: t.awaitingHuman,
          answer: reason.trim(),
        });
        delete t.awaitingHuman;
        this.record(
          r,
          'task.answered',
          '操作者回答了「' + t.name + '」的问题',
          { teamId: t.teamId, taskId: t.id },
        );
      }
      t.held = false;
      t.failures = 0;
      t.retryAt = 0;
      t.reason = '';
      t.blockedAt = null;
      t.status = 'waiting';
      this.record(r, 'task.released', t.name + '已解除人工挂起', {
        taskId: t.id,
        teamId: t.teamId,
      });
    } else throw Error('操作与当前任务状态不符');
  }

  recordModel(r, stage, links, metrics = {}) {
    const stats = (r.modelStats ??= {
      started: 0,
      completed: 0,
      failed: 0,
      durations: [],
      peak: 0,
      queueMs: 0,
    });
    if (stage === 'started') {
      stats.started++;
      stats.peak = Math.max(stats.peak, this.models.counts(r.id).active);
      stats.queueMs += metrics.queueMs || 0;
    }
    if (stage === 'finished') {
      stats.completed++;
      if (Number.isFinite(metrics.durationMs))
        stats.durations.push(metrics.durationMs);
    }
    if (stage === 'failed') stats.failed++;
    const names = {
      queued: '等待模型执行名额',
      started: '开始调用模型',
      finished: '模型已返回结果',
      failed: '模型调用失败',
    };
    this.record(
      r,
      'model.' + stage,
      names[stage],
      links,
      stage === 'failed' ? 'warn' : 'info',
      { model: r.model || this.model, ...metrics },
    );
  }
  metrics(r) {
    const statuses = {};
    for (const task of r.tasks)
      statuses[task.status] = (statuses[task.status] || 0) + 1;
    const models = this.models.counts(r.id),
      stats = r.modelStats;
    const sorted = [...(stats?.durations || [])].sort((a, b) => a - b);
    return {
      coordination: this.coordination.metrics(r),
      tasks: r.tasks.length,
      teams: r.teams.length - 1,
      statuses,
      executing: [...this.workers.values()].filter(
        (h) => h.run === r && h.bee.taskId,
      ).length,
      executionLimit: this.workerLimit,
      peakExecuting: r.peakExecuting ?? null,
      models: {
        ...models,
        instrumented: !!stats || r.mode === 'local',
        started: stats?.started || 0,
        completed: stats?.completed || 0,
        failed: stats?.failed || 0,
        peak: stats?.peak || 0,
        p95Ms: sorted.length
          ? sorted[Math.ceil(sorted.length * 0.95) - 1]
          : null,
        totalMs: sorted.reduce((n, v) => n + v, 0),
        queueMs: stats?.queueMs || 0,
      },
      retries: r.tasks.reduce((n, t) => n + Math.max(0, t.attempt - 1), 0),
      faults: r.bees.filter((b) => b.status === 'lost').length,
      elapsedMs: (r.finishedAt || Date.now()) - r.createdAt,
      memory: {
        rssBytes: process.memoryUsage().rss,
        heapBytes: process.memoryUsage().heapUsed,
      },
      executionPool: {
        spawned: this.executorStarts || 0,
        reused: Math.max(
          0,
          (this.executorAssignments || 0) - (this.executorStarts || 0),
        ),
        live: this.workers.size,
      },
    };
  }
  close() {
    if (this.closed) return;
    if (this.ownsModels) this.models.close();
    this.closed = true;
    this.chat.close();
    clearInterval(this.timer);
    for (const r of this.runs.values())
      for (const b of r.bees.filter(online)) this.stopChild(r, b);
    if (this.ownsStore) this.store.close();
  }
}

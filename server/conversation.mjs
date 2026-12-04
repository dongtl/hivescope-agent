import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runHarness } from './harness.mjs';

const safeText = (s, n) => typeof s === 'string' && s.length <= n;
const statusLabels = {
  running: '执行中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
};
const actionable = new Set(['hold', 'release', 'pause', 'resume']);
function visibleState(r, channel) {
  const tasks = r.tasks.filter(
    (t) => channel === 'all' || t.teamId === channel,
  );
  return {
    goal: r.goal,
    status: r.status,
    teams: r.teams
      .filter((g) => channel === 'all' || g.id === channel)
      .map((g) => g.name),
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.name,
      state: t.status,
      owner: t.owner,
      reason: t.reason,
    })),
    online: r.bees.filter(
      (b) =>
        b.status === 'online' && (channel === 'all' || b.teamId === channel),
    ).length,
  };
}
function localReply(state, req) {
  const tasks = state.tasks,
    done = tasks.filter((t) => t.state === 'done'),
    blocked = tasks.filter((t) => t.state === 'blocked'),
    doing = tasks.filter((t) => t.state === 'running');
  if (req.action === 'guidance')
    return (
      '已将补充要求登记到' +
      (req.taskId ? '指定任务' : '此频道') +
      '。后续领取任务时会读取它。正在执行的尝试可用「中断任务」重新派发。'
    );
  if (/阻塞|卡|等待|blocked/i.test(req.text) && blocked.length)
    return blocked
      .map((t) => '「' + t.title + '」' + (t.reason || '等待处理'))
      .join('；');
  if (/谁|负责|成员|在线/.test(req.text) && doing.length)
    return doing
      .map((t) => (t.owner || '待指派') + ' 正在执行「' + t.title + '」')
      .join('；');
  if (/交付|成果|结果/.test(req.text) && done.length)
    return (
      '已经交付 ' +
      done.length +
      ' 项，包括' +
      done
        .slice(-5)
        .map((t) => '「' + t.title + '」')
        .join('、') +
      '。可以在任务清单中打开原始成果。'
    );
  const lead =
    '当前' +
    statusLabels[state.status] +
    '，' +
    state.online +
    ' 只蜂在线，已交付 ' +
    done.length +
    ' / ' +
    tasks.length +
    ' 项。';
  const detail = blocked.length
    ? '待处理的是「' +
      blocked[0].title +
      '」' +
      (blocked[0].reason ? '，' + blocked[0].reason : '') +
      '。'
    : doing.length
      ? '正在推进「' + doing[0].title + '」。'
      : '';
  return (
    (req.action === 'status' ||
    /状态|进度|怎样|如何|怎么样|status/i.test(req.text)
      ? ''
      : '已收到你的消息。') +
    lead +
    detail
  );
}
export class Conversation {
  constructor(swarm) {
    this.swarm = swarm;
    this.chains = new Map();
    this.abort = new AbortController();
  }
  message(
    r,
    {
      channel = 'all',
      sender,
      author,
      text,
      purpose = 'talk',
      beeId,
      taskId,
      ...extra
    },
  ) {
    return this.swarm.record(
      r,
      'chat.message',
      text,
      {
        ...(channel !== 'all' ? { teamId: channel } : {}),
        ...(beeId ? { beeId } : {}),
        ...(taskId ? { taskId } : {}),
      },
      'info',
      { channel, sender, author, text, purpose, ...extra },
    );
  }
  context(r, channel, taskId, before) {
    const db = this.swarm.store;
    const recent = db.chatContext(r.id, channel, before, 20);
    const pinned = db.guidance(r.id, channel, taskId || '', before);
    const all = new Map([...recent, ...pinned].map((e) => [e.seq, e]));
    return [...all.values()]
      .sort((a, b) => a.seq - b.seq)
      .filter(
        (e) =>
          !(
            e.data.purpose === 'guidance' &&
            e.taskId &&
            taskId &&
            e.taskId !== taskId
          ),
      )
      .map((e) => ({
        seq: e.seq,
        channel: e.data.channel,
        sender: e.data.sender,
        author: e.data.author,
        purpose: e.data.purpose,
        text: e.data.text,
        taskId: e.taskId,
      }));
  }
  send(
    r,
    { channel = 'all', action = 'say', text = '', taskId = '', clientId },
  ) {
    if (
      !safeText(text, 1800) ||
      typeof clientId !== 'string' ||
      !/^[\w-]{8,90}$/.test(clientId) ||
      !['say', 'status', 'guidance', ...actionable].includes(action)
    )
      throw Error('消息格式无效，正文最多 1800 字');
    if (channel !== 'all' && !r.teams.some((t) => t.id === channel))
      throw Error('频道不存在');
    if (
      taskId &&
      !r.tasks.some(
        (t) => t.id === taskId && (channel === 'all' || t.teamId === channel),
      )
    )
      throw Error('任务不在当前频道');
    text = text.trim();
    if (!text && ['say', 'guidance'].includes(action))
      throw Error('请填写消息');
    const existing = this.swarm.store.chatRequest(r.id, clientId);
    if (existing) {
      if (
        existing.data.channel !== channel ||
        existing.data.action !== action ||
        (existing.taskId || '') !== taskId ||
        existing.data.original !== text
      )
        throw Error('消息编号已用于其他内容');
      return existing;
    }
    if (action === 'guidance' && !['running', 'paused'].includes(r.status))
      throw Error('已结束的运行不能追加执行要求');
    if ((action === 'pause' || action === 'resume') && channel !== 'all')
      throw Error('全局控制只能在全员群执行');
    if (actionable.has(action))
      this.swarm.checkCommand(r, action, taskId, text);
    const captions = {
      status: '同步当前进度',
      hold: '中断任务',
      release: '恢复任务',
      pause: '暂停整个蜂群',
      resume: '恢复蜂群调度',
      guidance: '补充执行要求',
    };
    const asyncReply = action === 'say' && r.mode === 'harness';
    const event = this.swarm.atomic(() => {
      const user = this.message(r, {
        channel,
        sender: 'human',
        author: '操作者',
        text: text || captions[action],
        purpose:
          action === 'guidance' || (action === 'hold' && text)
            ? 'guidance'
            : actionable.has(action)
              ? 'control'
              : 'talk',
        action,
        original: text,
        clientId,
        taskId,
        awaitReply: asyncReply,
      });
      if (actionable.has(action)) this.swarm.command(r, action, taskId, text);
      if (!asyncReply) {
        const reply = actionable.has(action)
          ? {
              hold: '任务已中断，旧尝试已失效。恢复后将带上补充要求重新领取。',
              release: '任务已解除挂起，满足依赖后会继续。',
              pause: '蜂群已暂停。已验收的成果已保留，进行中的尝试已停下。',
              resume: '蜂群已恢复调度。',
            }[action]
          : localReply(visibleState(r, channel), { action, text, taskId });
        this.message(r, {
          channel,
          sender: 'agent',
          author:
            channel === 'all'
              ? '蜂后'
              : r.teams.find((t) => t.id === channel).name,
          source: actionable.has(action) ? 'control' : 'local',
          text: reply,
          replyTo: user.seq,
          taskId,
        });
      }
      return user;
    });
    if (asyncReply) this.schedule(r, event);
    return event;
  }
  schedule(r, event) {
    const channel = event.data.channel,
      key = r.id;
    const pending = (this.chains.get(key) || Promise.resolve())
      .then(async () => {
        if (this.abort.signal.aborted) return;
        let text,
          permit,
          source = 'harness';
        try {
          this.swarm.atomic(() =>
            this.swarm.recordModel(r, 'queued', {
              teamId: channel === 'all' ? 'hive' : channel,
            }),
          );
          permit = await this.swarm.models.acquire(
            r.id + ':chat:' + event.seq,
            { runId: r.id, signal: this.abort.signal },
          );
          this.swarm.atomic(() =>
            this.swarm.recordModel(
              r,
              'started',
              {},
              { queueMs: permit.waitMs, chatSeq: event.seq },
            ),
          );
          const folder = join(
            this.swarm.dataDir,
            'workspaces',
            r.id,
            'chat',
            String(event.seq),
          );
          mkdirSync(folder, { recursive: true });
          const answer = await runHarness(
            {
              folder,
              model: r.model || this.swarm.model,
              instruction:
                '你是此频道的蜂群协调者，结合可见对话、任务状态与操作者交流。没有执行控制操作时不要声称已经改变任务。返回 {"text":"给群成员的回复"}。',
              input: {
                question: event.data.text,
                state: visibleState(r, channel),
              },
              conversation: this.context(r, channel, event.taskId, event.seq),
            },
            {
              signal: this.abort.signal,
              onMetrics: (metrics) =>
                this.swarm.atomic(() =>
                  this.swarm.recordModel(
                    r,
                    'finished',
                    {},
                    { ...metrics, chatSeq: event.seq },
                  ),
                ),
            },
          );
          if (!safeText(answer?.text, 8000) || !answer.text.trim())
            throw Error('模型回复格式无效');
          text = answer.text.trim();
        } catch (err) {
          if (this.abort.signal.aborted) return;
          this.swarm.atomic(() =>
            this.swarm.recordModel(r, 'failed', {}, { chatSeq: event.seq }),
          );
          source = 'error';
          text = '此条回复未完成。' + err.message;
        } finally {
          permit?.release();
        }
        if (!this.abort.signal.aborted)
          this.swarm.atomic(() =>
            this.message(r, {
              channel,
              sender: source === 'error' ? 'system' : 'agent',
              author:
                channel === 'all'
                  ? '蜂后'
                  : r.teams.find((t) => t.id === channel)?.name || '团队',
              source,
              text,
              replyTo: event.seq,
              taskId: event.taskId,
            }),
          );
      })
      .catch((err) => {
        if (!this.abort.signal.aborted)
          console.error('聊天回复写入失败', err.message);
      });
    this.chains.set(key, pending);
    pending.finally(() => {
      if (this.chains.get(key) === pending) this.chains.delete(key);
    });
  }
  recover() {
    for (const e of this.swarm.store.unanswered()) {
      const r = this.swarm.runs.get(e.runId);
      if (r) this.schedule(r, e);
    }
  }
  close() {
    this.abort.abort();
  }
}

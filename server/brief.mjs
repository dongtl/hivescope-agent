import { renameSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const text = (value, limit) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
export function normalizePlan(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 1024)
    throw Error('计划应包含 1 至 1024 项任务');
  return steps.map((s, i) => {
    if (
      !s ||
      !text(s.title, 160) ||
      !Array.isArray(s.team) ||
      !s.team.length ||
      s.team.length > 8 ||
      s.team.some((n) => !text(n, 40))
    )
      throw Error('每个任务需要标题和 1 至 8 层团队名称');
    const after = s.after ?? [];
    if (
      !Array.isArray(after) ||
      after.some((n) => !Number.isInteger(n) || n < 1 || n > i) ||
      new Set(after).size !== after.length
    )
      throw Error('依赖必须指向不同的前序任务编号');
    if (s.question !== undefined && !text(s.question, 800))
      throw Error('需要人工回答的问题限 800 字');
    return {
      title: s.title.trim(),
      team: s.team.map((n) => n.trim()),
      after,
      ...(s.question ? { question: s.question.trim() } : {}),
      ...(s.instructions
        ? { instructions: String(s.instructions).slice(0, 1800) }
        : {}),
      ...(s.acceptance
        ? { acceptance: String(s.acceptance).slice(0, 1800) }
        : {}),
    };
  });
}
const stepsOf = (goal) => {
  const parts = goal
    .split(/[\n。；;]+/u)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 12);
  return (parts.length ? parts : [goal]).map((p, i) => ({
    title: p.slice(0, 150),
    team: [p.slice(0, 10) + (p.length > 10 ? '…' : '') + '组'],
    after: [],
  }));
};
function expand(r, t) {
  if (t.kind !== 'brief-plan') return {};
  const teams = [],
    tasks = [],
    paths = new Map();
  for (const [i, s] of normalizePlan(t.result.steps).entries()) {
    let parent = 'hive';
    const path = [];
    for (const part of s.team) {
      path.push(part);
      const key = JSON.stringify(path);
      if (!paths.has(key)) {
        const id = 'group-' + (paths.size + 1);
        paths.set(key, id);
        teams.push({ id, name: part, parentId: parent });
      }
      parent = paths.get(key);
    }
    tasks.push({
      id: 'work-' + (i + 1),
      kind: 'brief-work',
      name: s.title,
      ...(s.question ? { question: s.question } : {}),
      instructions: s.instructions || '',
      acceptance: s.acceptance || '',
      teamId: parent,
      deps: ['plan', ...s.after.map((n) => 'work-' + n)],
    });
  }
  tasks.push({
    id: 'report',
    kind: 'brief-report',
    name: '汇总团队交付',
    teamId: 'hive',
    deps: tasks.map((t) => t.id),
    gate: r.review === true,
  });
  return { teams, tasks };
}
function input(r, t) {
  const fields = { goal: r.goal };
  if (t.kind === 'brief-plan')
    return { ...fields, outline: r.input.steps, material: r.input.material };
  const deps = t.deps
    .filter((id) => id !== 'plan')
    .map((id) => {
      const d = r.tasks.find((x) => x.id === id);
      return {
        task: id,
        title: d?.name || id,
        revision: d?.revision ?? 1,
        body: d?.result?.body || '',
      };
    });
  if (t.kind === 'brief-work')
    return {
      ...fields,
      title: t.name,
      question: t.question,
      answers: t.answers || [],
      material: r.input.material,
      prerequisites: deps,
      revision: t.revision ?? 1,
      acceptance: t.acceptance || '',
      instructions: t.instructions || '',
      corrections: t.corrections || [],
      previousResult: t.history?.at(-1)?.result,
      peerReplies: t.peerNotes || [],
      delegated: !!t.delegated,
      lastError: t.lastError,
      ...(r.autonomy?.enabled
        ? {
            collaborationEnabled: true,
            ownTeamId: t.teamId,
            ownMaterial: (r.input.teamInputs || [])
              .filter((m) => {
                const parts = [];
                let g = r.teams.find((g) => g.id === t.teamId);
                while (g && g.id !== 'hive') {
                  parts.unshift(g.name);
                  g = r.teams.find((p) => p.id === g.parentId);
                }
                return m.team.every((p, i) => p === parts[i]);
              })
              .map((m) => m.text),
            teamDirectory: r.teams.map((g) => ({
              id: g.id,
              name: g.name,
              parentId: g.parentId,
              paused: !!g.paused,
            })),
            taskDirectory: r.tasks
              .filter((x) => x.kind === 'brief-work')
              .slice(0, 200)
              .map((x) => ({
                id: x.id,
                title: x.name,
                teamId: x.teamId,
                revision: x.revision ?? 1,
                status: x.status,
              })),
            budget: {
              globalCapacity: r.capacity,
              teamLimit: r.teams.find((g) => g.id === t.teamId)?.memberLimit,
              maxMembers: r.autonomy.maxMembers,
            },
          }
        : {}),
    };
  return { ...fields, deliveries: deps };
}
const instructions = {
  'brief-plan':
    '作为蜂后规划工作。框架会在业务任务完成后自动生成最终汇总任务。如果 outline 有内容，分工和依赖已由操作者指定，只需审核并返回 {"approved":true,"summary":"简要执行说明"}，无需复述或追加任务。若确有无法执行的问题，返回 {"approved":false,"reason":"具体原因"}。outline 为空时，根据目标与材料规划业务团队和任务，按依赖拓扑排序，返回 {"steps":[{"team":["团队","可选下级"],"title":"具体业务交付","after":[前序任务的一基编号]}]}。任务最多 1024 项、团队最多 8 层。最终汇总由框架统一处理。',
  'brief-work':
    '作为负责该任务的成员，结合目标、可见对话、操作人补充、材料与前置交付直接完成任务。返回 {"title":"当前任务标题","body":"可供下一团队使用的实质性成果","handoff":"给下游团队的一句交接消息"}。若有未回答的 question，或完成任务缺少必须由操作人决定的信息，可返回 {"askHuman":"一个具体问题"} 挂起任务。answers 是操作者对既往问题的答复。只依据已有材料描述可验证事实。reason、evidence、body、handoff 必须用操作者能理解的业务语言，不要把内部字段名当作工作原因。collaborationEnabled=true 时可以发起结构化协作：返回 {"request":{"kind":"help|revision|split|staff|transfer|conflict","targetTeamId":"teamDirectory中的真实ID","targetTaskId":"可选的真实任务ID","targetRevision":1,"reason":"具体问题","evidence":"证据","acceptance":"可核对的完成条件","count":2,"plan":[{"team":["可选下级团队"],"title":"具体工作","after":[],"instructions":"要求","acceptance":"条件"}]}}。help 找具备材料的其他团队，revision 请求前置任务的负责团队返工，split 请求本队长局部拆分，staff 请求本队长增员（必须有可并行的工作，可附 plan），transfer 请求新团队接手，conflict 提交分歧。不要凭空编造团队ID。ownMaterial 只属于本队，peerReplies 是其他团队明确共享的答复，可以引用。缺少其他团队材料时优先 help；真正需要人类决定才 askHuman。收到 peerReplies 后据此完成，不要重复相同请求；前置结果有问题可以 revision。delegated=true 表示已拆分，本任务要汇总子任务成果，禁止再次 split。corrections 是已接受的返工要求，必须落实。lastError 表示上次结构检查失败，需要修正。',
  'brief-report':
    '将已完成团队的交付整理成最终成果，纳入可见的人工补充。返回 {"title":"成果标题","body":"完整汇总","sources":["每项交付的任务ID"]}。sources 必须覆盖全部输入交付。',
};
function local(kind, data, conversation = []) {
  if (kind === 'brief-plan')
    return { steps: data.outline.length ? data.outline : stepsOf(data.goal) };
  const hints = conversation
    .filter((m) => m.sender === 'human' && m.purpose === 'guidance')
    .map((m) => m.text);
  const guidance = hints.length
    ? '\n\n执行要求\n' + [...new Set(hints)].join('\n')
    : '';
  if (kind === 'brief-work') {
    if (data.question && !data.answers?.length)
      return { askHuman: data.question };
    const body = [
      data.title,
      data.material || data.goal,
      ...(data.answers || []).map((a) => a.question + '\n' + a.answer),
      ...data.prerequisites.map((d) => d.title + '\n' + d.body),
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 12000);
    return {
      title: data.title,
      body: body + guidance,
      handoff: '已整理「' + data.title + '」的材料，后续任务可读取本次交付。',
    };
  }
  return {
    title: data.goal.slice(0, 100),
    body:
      data.deliveries
        .map((d) => d.title + '\n' + d.body)
        .join('\n\n')
        .slice(0, 42000) + guidance,
    sources: data.deliveries.map((d) => d.task),
  };
}
function validate(t, data, result) {
  if (t === 'brief-plan') {
    if (result?.approved === false)
      throw Error(
        '蜂后审核未通过 · ' +
          (typeof result.reason === 'string'
            ? result.reason.slice(0, 800)
            : '请检查指定分工'),
      );
    const plan = normalizePlan(result?.steps);
    if (
      data.outline.length &&
      JSON.stringify(plan) !== JSON.stringify(data.outline)
    )
      throw Error('规划与操作者指定的分工不符');
    return;
  }
  if (!result || !text(result.title, 180) || !text(result.body, 65536))
    throw Error('交付需要可读标题和正文');
  if (
    t === 'brief-work' &&
    (result.title !== data.title || !text(result.handoff, 1200))
  )
    throw Error('任务名称或交接消息与本次工作不符');
  if (
    t === 'brief-report' &&
    (!Array.isArray(result.sources) ||
      result.sources.length !== data.deliveries.length ||
      !data.deliveries.every((d) => result.sources.includes(d.task)))
  )
    throw Error('汇总遗漏团队交付');
}
export const brief = {
  accept(kind, data, result) {
    if (
      kind === 'brief-plan' &&
      data.outline.length &&
      result?.approved === true
    )
      return { ...result, steps: data.outline };
    return result;
  },
  question(t, result) {
    return t.kind === 'brief-work' && text(result?.askHuman, 800)
      ? result.askHuman.trim()
      : null;
  },
  prepare(o) {
    if (!text(o.goal, 3000)) throw Error('请输入 1 至 3000 字的协作目标');
    const material = o.material ?? '';
    if (typeof material !== 'string' || material.length > 9000)
      throw Error('输入材料限 9000 字');
    if (o.review !== undefined && typeof o.review !== 'boolean')
      throw Error('人工确认设置无效');
    const teamInputs = o.teamInputs ?? [];
    if (
      !Array.isArray(teamInputs) ||
      teamInputs.length > 128 ||
      teamInputs.some(
        (m) =>
          !m ||
          !Array.isArray(m.team) ||
          !m.team.length ||
          m.team.length > 8 ||
          m.team.some((n) => !text(n, 40)) ||
          !text(m.text, 9000),
      ) ||
      teamInputs.reduce((n, m) => n + m.text.length, 0) > 64000
    )
      throw Error('团队材料格式无效或总量超过64000字');
    return {
      goal: o.goal.trim(),
      input: {
        material: material.trim(),
        teamInputs: teamInputs.map((m) => ({
          team: m.team.map((x) => x.trim()),
          text: m.text.trim(),
        })),
        steps:
          o.steps === undefined || (Array.isArray(o.steps) && !o.steps.length)
            ? []
            : normalizePlan(o.steps),
      },
      review: o.review === true,
    };
  },
  first: {
    id: 'plan',
    kind: 'brief-plan',
    name: '规划协作分工',
    teamId: 'hive',
    deps: [],
  },
  expand,
  input,
  instructions,
  local,
  validate,
  drillTarget: (t) => t?.kind === 'brief-work',
  finalId: 'report',
  complete: '各队成果已汇总，最终交付已保存',
  publish(dir, r) {
    const base = join(dir, 'workspaces', r.id),
      target = join(base, 'delivery');
    if (existsSync(join(target, 'report.json'))) return;
    const draft = join(base, '.publishing');
    mkdirSync(draft, { recursive: true });
    const report = r.tasks.find((t) => t.id === 'report').result;
    writeFileSync(join(draft, 'report.json'), JSON.stringify(report, null, 2));
    writeFileSync(
      join(draft, 'report.md'),
      report.title + '\n\n' + report.body + '\n',
    );
    renameSync(draft, target);
  },
};

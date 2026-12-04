import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const catalog = JSON.parse(
  readFileSync(new URL('../examples/modules.json', import.meta.url), 'utf8'),
);
export const maximumModules = catalog.length;
export const scenarioGoal =
  '将 SDK 的超时单位从秒迁移到毫秒，同步更新示例与文档。';
export const manifest = (count) => structuredClone(catalog.slice(0, count));

export function jobInput(run, task) {
  const source = run.input;
  const scope = { goal: run.goal, capacity: run.capacity };
  const artifact = (id) => run.tasks.find((t) => t.id === id)?.result;
  switch (task.kind) {
    case 'plan':
      return {
        ...scope,
        deliverables: ['code', 'docs', 'qa'],
        moduleCount: source.length,
      };
    case 'split':
      return {
        ...scope,
        modules: source.map(({ id, area }) => ({ id, area })),
      };
    case 'contract':
      return {
        from: 'timeoutSeconds',
        to: 'timeoutMs',
        secondsToMilliseconds: 1000,
      };
    case 'module':
      return {
        file: source.find((m) => m.id === task.moduleId),
        contract: artifact('contract'),
      };
    case 'docs':
      return { contract: artifact('contract'), exampleSeconds: 8 };
    case 'verify':
      return {
        source,
        contract: artifact('contract'),
        outputs: run.tasks
          .filter((t) => t.kind === 'module')
          .map((t) => t.result),
        documentation: artifact('docs'),
      };
    default:
      throw Error('未知任务类型');
  }
}

export function localResult(kind, input) {
  switch (kind) {
    case 'plan':
      return {
        teams: input.deliverables,
        note: '代码队负责共享约定与调用模块，文档队更新示例，验收队检查交付。',
      };
    case 'split': {
      const groups = new Map();
      for (const file of input.modules) {
        const name =
          input.modules.length >= 4 && input.capacity >= 4
            ? file.area + '小队'
            : '代码迁移队';
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(file.id);
      }
      return { groups: Array.from(groups, ([name, ids]) => ({ name, ids })) };
    }
    case 'contract':
      return { from: 'timeoutSeconds', to: 'timeoutMs', factor: 1000 };
    case 'module': {
      const { id, config } = input.file;
      const { [input.contract.from]: seconds, ...other } = config;
      return {
        id,
        config: {
          ...other,
          [input.contract.to]: seconds * input.contract.factor,
        },
      };
    }
    case 'docs':
      return {
        text: '新版参数 timeoutMs 以毫秒为单位。原先的 8 秒应写为 timeoutMs: 8000。',
      };
    case 'verify':
      return { checked: input.source.length, passed: true };
    default:
      throw Error('未知执行类型');
  }
}

export const instructions = {
  plan: '根据目标安排三个交付团队。返回 {"teams":["code","docs","qa"],"note":"你的分工说明"}。',
  split:
    '把输入中每个模块分配且仅分配一次。根据模块领域和并发预算决定分几个队。返回 {"groups":[{"name":"队名","ids":["模块ID"]}]}。小任务可全部交给代码迁移队。',
  contract:
    '从输入提取单位变更，返回 {"from":"原字段","to":"新字段","factor":换算倍率}。',
  module:
    '只更改输入 config 中约定的超时字段和数值，保留其他字段，返回 {"id":"原模块ID","config":{}}。',
  docs: '编写新的简短中文使用示例，说明秒与毫秒换算，示范给定秒值。返回 {"text":"文档正文"}。',
  verify:
    '逐一核对输入输出、标识、未修改字段、单位和文档。返回 {"checked":已检查模块数,"passed":布尔值}。',
};

const fail = (message) => {
  throw Error(message);
};
function equal(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return a === b;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}
export function validate(kind, data, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result))
    fail('交付必须是 JSON 对象');
  if (kind === 'plan') {
    if (
      !Array.isArray(result.teams) ||
      result.teams.length !== 3 ||
      !data.deliverables.every((k) => result.teams.includes(k)) ||
      typeof result.note !== 'string' ||
      !result.note.trim()
    )
      fail('团队计划缺少交付职责');
  } else if (kind === 'split') {
    if (
      !Array.isArray(result.groups) ||
      !result.groups.length ||
      result.groups.length > data.modules.length
    )
      fail('拆队计划为空或规模超出输入');
    const ids = [];
    for (const g of result.groups) {
      if (
        typeof g?.name !== 'string' ||
        !g.name.trim() ||
        g.name.length > 48 ||
        !Array.isArray(g.ids) ||
        !g.ids.length
      )
        fail('小队名称或负责范围无效');
      ids.push(...g.ids);
    }
    if (
      new Set(result.groups.map((g) => g.name)).size !== result.groups.length ||
      ids.length !== data.modules.length ||
      !data.modules.every((m) => ids.includes(m.id))
    )
      fail('拆队计划遗漏或重复分配了模块');
  } else if (kind === 'docs') {
    if (
      typeof result.text !== 'string' ||
      !result.text.includes('timeoutMs') ||
      !result.text.includes('8000') ||
      !/毫秒|milliseconds/i.test(result.text)
    )
      fail('文档缺少新版字段、单位或 8 秒换算示例');
  } else if (kind === 'verify') {
    if (
      !Array.isArray(data.outputs) ||
      data.outputs.length !== data.source.length
    )
      fail('模块交付数量不完整');
    for (const file of data.source)
      validate(
        'module',
        { file, contract: data.contract },
        data.outputs.find((m) => m?.id === file.id),
      );
    validate('docs', {}, data.documentation);
    if (result.passed !== true || result.checked !== data.source.length)
      fail('验收报告与实际交付不符');
  } else if (!equal(result, localResult(kind, data)))
    fail(
      kind === 'module'
        ? '配置与原始输入不一致，或超时换算不正确'
        : '共享约定的字段或倍率有误',
    );
}

export function publishDelivery(dataDir, run) {
  const base = join(dataDir, 'workspaces', run.id);
  const target = join(base, 'delivery');
  if (existsSync(join(target, 'verification.json'))) return;
  const draft = join(base, '.publishing');
  mkdirSync(join(draft, 'modules'), { recursive: true });
  for (const task of run.tasks.filter((t) => t.kind === 'module')) {
    writeFileSync(
      join(draft, 'modules', task.moduleId + '.json'),
      JSON.stringify(task.result.config, null, 2) + '\n',
    );
  }
  const outcome = (id) => run.tasks.find((t) => t.id === id).result;
  writeFileSync(join(draft, 'README.md'), outcome('docs').text + '\n');
  writeFileSync(
    join(draft, 'contract.json'),
    JSON.stringify(outcome('contract'), null, 2) + '\n',
  );
  writeFileSync(
    join(draft, 'verification.json'),
    JSON.stringify(outcome('verify'), null, 2) + '\n',
  );
  renameSync(draft, target);
}

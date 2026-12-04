import { brief } from './brief.mjs';
import {
  jobInput,
  instructions,
  manifest,
  maximumModules,
  scenarioGoal,
  localResult,
  validate,
  publishDelivery,
} from './scenario.mjs';
const labels = { code: '代码迁移队', docs: '文档队', qa: '验收队' };
const item = (id, kind, name, teamId, deps) => ({
  id,
  kind,
  name,
  teamId,
  deps,
});
const migration = {
  prepare({ count = 6 }) {
    if (!Number.isInteger(count) || count < 1 || count > maximumModules)
      throw Error('无效的输入模块数量');
    return { goal: scenarioGoal, input: manifest(count) };
  },
  first: item('plan', 'plan', '规划团队与交付目标', 'hive', []),
  input: jobInput,
  instructions,
  local: localResult,
  validate,
  publish: publishDelivery,
  finalId: 'verify',
  drillTarget: (t) => t?.kind === 'split',
  complete: '验收通过，已生成新版配置、文档和验收报告',
  expand(r, t) {
    if (t.kind === 'plan')
      return {
        teams: t.result.teams.map((id) => ({
          id,
          name: labels[id],
          parentId: 'hive',
        })),
        tasks: [
          item('split', 'split', '检查调用模块并划分小队', 'code', ['plan']),
          item('contract', 'contract', '发布新版超时参数约定', 'code', [
            'plan',
          ]),
          item('docs', 'docs', '更新示例与文档', 'docs', ['contract']),
          item('verify', 'verify', '整体验收', 'qa', ['split', 'docs']),
        ],
      };
    if (t.kind !== 'split') return {};
    const teams = [],
      tasks = [];
    for (const [i, g] of t.result.groups.entries()) {
      const id = t.result.groups.length === 1 ? 'code' : 'batch-' + (i + 1);
      if (id !== 'code') teams.push({ id, name: g.name, parentId: 'code' });
      for (const moduleId of g.ids) {
        const m = r.input.find((x) => x.id === moduleId);
        tasks.push({
          ...item('module-' + m.id, 'module', m.label + '调用迁移', id, [
            'contract',
          ]),
          moduleId,
        });
      }
    }
    return {
      teams,
      tasks,
      extend: { task: 'verify', deps: tasks.map((t) => t.id) },
    };
  },
};
const registry = new Map([
  ['brief', brief],
  ['migration', migration],
]);
export function workflow(id = 'migration') {
  const w = registry.get(id);
  if (!w) throw Error('未知工作流');
  return w;
}

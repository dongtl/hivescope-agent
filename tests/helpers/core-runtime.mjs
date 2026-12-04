import { join } from 'node:path';
import { Store } from '../../server/store.mjs';
import { CoreStore } from '../../server/core/repository.mjs';
import { Runtime } from '../../server/core/runtime.mjs';
import { coreWorkspace } from './core-workspace.mjs';
let serial = 0;
export function runtimeFixture(t, options = {}) {
  let store;
  const dataDir = coreWorkspace(t, () => store?.close());
  store = new Store(join(dataDir, 'hive.sqlite'));
  const repository = new CoreStore(store);
  const runtime = new Runtime({ repository, clock: options.clock || Date.now });
  const human = { kind: 'human', id: 'local-user', scopeId: 'local' };
  const command = (kind, payload, actor = human, commandId = 'cmd-' + ++serial) => runtime.command({ commandId, actor, kind, payload });
  return { dataDir, store, repository, runtime, human, command };
}
export async function startFixture(t, options = {}) {
  const f = runtimeFixture(t, options);
  const c = await f.command('conversation.create', { title: '开放任务' });
  const started = await f.command('execution.start', { conversationId: c.result.conversationId, goal: '完成输入对应的工作', inputs: [], acceptance: { description: '提供可检查成果' } });
  const executionId = started.result.executionId;
  const queen = f.runtime.snapshot(executionId).agents[0];
  const actor = agent => ({ kind: 'agent', id: agent.id, scopeId: agent.scopeId, activationId: agent.activationId });
  return { ...f, conversationId: c.result.conversationId, executionId, queen, actor };
}
export const work = (executionId, teamId, extra = {}) => ({ executionId, teamId, title: '独立工作', goal: '计算并形成成果', dependencyIds: [], inputs: [], acceptance: { description: '数值与来源一致' }, capabilities: ['file.read', 'file.write'], writeHints: [], ...extra });

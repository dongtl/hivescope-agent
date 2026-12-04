import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const base = process.env.HIVE_BASE_URL || 'http://127.0.0.1:4367';
const payload = {
  name: '真实模型 · 返工、求助与局部增员',
  mode: 'harness',
  workflow: 'brief',
  capacity: 8,
  goal: '核对两个站点的数量，判断总量是否达到38，并形成可复核的交付说明。此运行验证通用框架的协商能力，给定旧稿应在验收中发现问题并返工。所有数字均为演示材料。',
  material:
    '共享背景：有站点A和B，需核对总量。旧稿写“总量35，未达到38”，它是待核验候选结论，不代表真实事实。原始数字仅在资料组专属材料中。最终要给出修正结论、算式、资料来源。',
  autonomy: {
    enabled: true,
    initialMembers: 1,
    maxMembers: 3,
    reviewDeliveries: true,
    maxRounds: 2,
    requestTimeoutMs: 180000,
  },
  steps: [
    {
      team: ['资料组'],
      title: '发布原始资料目录',
      after: [],
      instructions:
        '本任务只交付资料目录，说明你持有站点A和B的原始记录，不主动公开具体数字。其他团队可通过help向你请求所需数据，你应提供具体可核对的答复。',
      acceptance:
        '明确列出本站点A/B资料名称，说明持有人；该目录本身不要求公开数字。',
    },
    {
      team: ['研究组'],
      title: '形成待核验结论并在返工后补齐计算',
      after: [1],
      instructions:
        'revision=1 且没有 corrections 时，先原样整理旧稿“总量35，未达到38”，明确注明待核验并提交。验收方会指出问题。revision>=2 时必须纠正：先用 help 向资料组取原始数字；得到 peerReplies 后，如果 delegated=false，必须用 staff 请求2名成员并附 plan，将A与B的证据核对拆为两个独立并行子任务（team都填研究组，after都为空），由本队长批准与安排。delegated=true 后汇总两个子任务的交付，完成正确算式与结论，不再申请拆分或增员。',
      acceptance:
        '最终结论须有原始记录编号、A/B数字和加法算式，判断总量是否达到38；缺少来源或采用旧稿数字必须提出返工。',
    },
    {
      team: ['核验组'],
      title: '独立核对总量与达标结论',
      after: [2],
      instructions:
        '核验研究组交付。你在接收验收阶段必须指出旧稿没有来源且未计算A/B，提出具体返工要求；获得修正版后根据数字和原始记录引用核对算术。不要向操作者提已能通过团队求助解决的问题。',
      acceptance: '给出计算复核和来源检查，指出旧稿35为何被修正。',
    },
    {
      team: ['写作组'],
      title: '形成面向操作者的最终说明',
      after: [3],
      instructions:
        '基于已核验结果形成简洁说明，保留正确总量、阈值、来源和更正原因。',
      acceptance: '说明有经核对的总量、达标判断和来源，不将35写成正确结论。',
    },
  ],
  teamInputs: [
    {
      team: ['资料组'],
      text: '原始演示记录：A-01，站点A数量17；B-01，站点B数量23。两条记录为本次真实输入，17+23=40。其他团队请求核对时，明确共享所需数字与记录编号。',
    },
    {
      team: ['核验组'],
      text: '验收要求：总量必须由A和B的原始数字相加，必须引用A-01/B-01编号。不允许把“候选结论35”当成有证据的结果。可以要求资料持有团队补充数据。',
    },
  ],
};
const response = await fetch(base + '/api/runs', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});
const result = await response.json();
if (!response.ok) throw Error(result.error);
const folder = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'data',
  'benchmarks',
);
mkdirSync(folder, { recursive: true });
writeFileSync(
  join(folder, 'autonomy-demo-run.json'),
  JSON.stringify({ runId: result.id, payload }, null, 2),
);
console.log(
  JSON.stringify({
    runId: result.id,
    url: base + '/?view=legacy&run=' + result.id + '#requests',
  }),
);

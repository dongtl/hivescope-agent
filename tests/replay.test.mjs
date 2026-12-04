import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Run the browser's actual projection logic on every supported Node release.
const source = await readFile(
  new URL('../web/scene.ts', import.meta.url),
  'utf8',
);
const js = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
  },
}).outputText.replace('import { tr } from "./i18n";', 'import {translate} from '+JSON.stringify(new URL('../shared/i18n.mjs',import.meta.url).href)+'; const tr=(key,values=[])=>translate(key,values,"zh-CN");');
const { sceneAt, teamTree, lastHandoff, checkpoints, onlineTrace, isMilestone } =
  await import(
    'data:text/javascript;base64,' + Buffer.from(js).toString('base64')
  );

const run = {
  teams: [
    { id: 'hive', name: '蜂后', parentId: null, status: 'closed' },
    { id: 'code', name: '代码队', parentId: 'hive', status: 'closed' },
    { id: 'leaf', name: '交易小队', parentId: 'code', status: 'closed' },
  ],
};
function event(seq, kind, fields = {}) {
  return {
    seq,
    kind,
    runId: 'test',
    at: seq * 1000,
    message: kind,
    level: 'info',
    data: {},
    ...fields,
  };
}
const code = { teamId: 'code' },
  split = { ...code, taskId: 'split' };
const rows = [
  event(1, 'run.created'),
  event(2, 'bee.joined', { teamId: 'hive', beeId: 'queen' }),
  event(3, 'team.created', { ...code, data: { parentId: 'hive' } }),
  event(4, 'task.created', { ...split, data: { dependsOn: [] } }),
  event(5, 'bee.joined', { ...code, beeId: 'lead' }),
  event(6, 'task.started', { ...split, beeId: 'lead' }),
  event(7, 'bee.lost', { ...split, beeId: 'lead' }),
  event(8, 'task.blocked', { ...split, beeId: 'lead' }),
  event(9, 'bee.joined', {
    ...code,
    beeId: 'next',
    data: { predecessor: 'lead' },
  }),
  event(10, 'team.succeeded', {
    ...code,
    beeId: 'next',
    data: { predecessor: 'lead' },
  }),
  event(11, 'task.reassigned', {
    ...split,
    beeId: 'next',
    data: { previousBeeId: 'lead' },
  }),
  event(12, 'team.created', { teamId: 'leaf', data: { parentId: 'code' } }),
  event(13, 'task.delivered', { ...split, beeId: 'next' }),
  event(14, 'run.completed'),
];
test('replay reconstructs a prefix without leaking the final team tree or later deliveries', () => {
  assert.deepEqual(sceneAt(run, rows, 0), { teams: [], bees: [], tasks: [] });
  const atLoss = sceneAt(run, rows, 7);
  assert.deepEqual(
    atLoss.teams.map((t) => [t.id, t.status]),
    [
      ['hive', 'active'],
      ['code', 'active'],
    ],
  );
  assert.deepEqual(
    atLoss.bees.map((b) => [b.id, b.status]),
    [
      ['queen', 'online'],
      ['lead', 'lost'],
    ],
  );
  assert.equal(atLoss.tasks[0].status, 'running');
  assert.equal(sceneAt(run, rows, 8).tasks[0].status, 'blocked');
  assert.equal(sceneAt(run, rows, 11).tasks[0].status, 'running');
  const final = sceneAt(run, rows, 14);
  assert.equal(final.tasks[0].status, 'done');
  assert.ok(final.teams.every((g) => g.status === 'closed'));
  assert.deepEqual(
    final.bees.map((b) => b.status),
    ['retired', 'lost', 'retired'],
  );
});
test('handoff duration uses the same task and former owner, independent of earlier leadership succession', () => {
  assert.equal(lastHandoff(rows.slice(0, 6)), null);
  assert.equal(lastHandoff(rows.slice(0, 10)).next, undefined);
  assert.equal(
    lastHandoff([
      ...rows.slice(0, 10),
      event(11, 'task.reassigned', {
        ...code,
        taskId: 'other',
        beeId: 'third',
        data: { previousBeeId: 'lead' },
      }),
    ]).next,
    undefined,
  );
  const trace = lastHandoff(rows);
  assert.deepEqual(
    [trace.loss.seq, trace.next.seq, trace.next.at - trace.loss.at],
    [7, 11, 4000],
  );
  const idle = rows
    .slice(0, 10)
    .map((e) =>
      e.seq === 7 ? event(7, 'bee.lost', { ...code, beeId: 'lead' }) : e,
    );
  assert.equal(lastHandoff(idle).next.seq, 9);
});
test('historical group totals include each descendant once, and failure stops outstanding work', () => {
  const failed = [
    ...rows.slice(0, 12),
    event(13, 'task.created', {
      teamId: 'leaf',
      taskId: 'doc',
      data: { dependsOn: ['split'] },
    }),
    event(14, 'task.failed', split),
    event(15, 'run.failed'),
  ];
  const tree = teamTree(sceneAt(run, failed, 15));
  assert.equal(tree.byId.get('hive').total, 2);
  assert.equal(tree.byId.get('code').failed, 1);
  assert.equal(tree.byId.get('hive').online, 0);
  assert.equal(tree.byId.get('hive').lost, 1);
  assert.equal(tree.byId.get('leaf').depth, 2);
  assert.deepEqual(
    sceneAt(run, failed, 15).tasks.map((t) => t.status),
    ['failed', 'stopped'],
  );
  assert.equal(
    checkpoints(rows).find((mark) => mark.label === '首次退出').event.seq,
    7,
  );
  assert.deepEqual(
    onlineTrace(rows.slice(0, 11)).map((p) => p.count),
    [0, 1, 2, 1, 2],
  );
});

test('replay follows coordination blocks, revisions, lending and team pauses without future state', () => {
  const e = [
    ...rows.slice(0, 6),
    event(7, 'request.created', { ...split, data: { kind: 'review' } }),
    event(8, 'team.paused', { ...code }),
    event(9, 'bee.moved', {
      teamId: 'hive',
      beeId: 'lead',
      data: { previousTeamId: 'code' },
    }),
    event(10, 'task.revised', { ...split, data: { revision: 2 } }),
    event(11, 'team.resumed', { ...code }),
    event(12, 'bee.returned', {
      ...code,
      beeId: 'lead',
      data: { previousTeamId: 'hive' },
    }),
    event(13, 'task.moved', {
      taskId: 'split',
      teamId: 'hive',
      data: { previousTeamId: 'code' },
    }),
    event(14, 'request.completed', {
      taskId: 'split',
      teamId: 'hive',
      data: { kind: 'review' },
    }),
  ];
  assert.equal(sceneAt(run, e, 7).tasks[0].status, 'reviewing');
  assert.equal(
    sceneAt(run, e, 8).teams.find((g) => g.id === 'code').paused,
    true,
  );
  assert.equal(
    sceneAt(run, e, 9).bees.find((b) => b.id === 'lead').teamId,
    'hive',
  );
  assert.equal(sceneAt(run, e, 10).tasks[0].status, 'waiting');
  assert.equal(
    sceneAt(run, e, 11).teams.find((g) => g.id === 'code').paused,
    false,
  );
  assert.equal(
    sceneAt(run, e, 12).bees.find((b) => b.id === 'lead').teamId,
    'code',
  );
  assert.equal(sceneAt(run, e, 13).tasks[0].teamId, 'hive');
  assert.equal(isMilestone(event(15,'chat.message',{data:{purpose:'coordination',sender:'agent'}})),true);
});

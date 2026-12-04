import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const project = join(dirname(fileURLToPath(import.meta.url)), '..'),
  base = process.env.HIVE_URL || 'http://127.0.0.1:4367';
const reference = JSON.parse(
  await readFile(
    join(project, 'data/benchmarks/autonomy-demo-run.json'),
    'utf8',
  ),
);
const r = await (await fetch(base + '/api/runs/' + reference.runId)).json();
assert.equal(r.status, 'completed');
assert.equal(r.mode, 'harness');
const events = [];
let cursor = 0;
while (cursor < r.seq) {
  const page = await (
    await fetch(
      base + '/api/runs/' + r.id + '/events?limit=2000&after=' + cursor,
    )
  ).json();
  assert.ok(page.length);
  events.push(...page);
  cursor = page.at(-1).seq;
}
const staff = r.requests.find((q) => q.kind === 'staff'),
  help = r.requests.find((q) => q.kind === 'help');
assert.equal(staff.memberIds.length, 2);
assert.equal(staff.workIds.length, 2);
assert.equal(help.status, 'completed');
assert.ok(
  r.requests.some(
    (q) =>
      q.kind === 'review' && q.responses.some((d) => d.decision === 'counter'),
  ),
);
const intervals = staff.workIds.map((id) => {
  const start = events.find(
      (e) => e.kind === 'model.started' && e.taskId === id,
    ),
    end = events.find((e) => e.kind === 'model.finished' && e.taskId === id);
  assert.ok(start && end);
  assert.ok(staff.memberIds.includes(start.beeId));
  return { taskId: id, beeId: start.beeId, start: start.at, end: end.at };
});
const overlap =
  Math.min(...intervals.map((i) => i.end)) -
  Math.max(...intervals.map((i) => i.start));
assert.ok(overlap > 0, '新增成员应确实并行调用模型');
const delivered = events.filter((e) => e.kind === 'task.delivered');
assert.equal(delivered.length, r.tasks.length);
assert.equal(new Set(delivered.map((e) => e.taskId)).size, r.tasks.length);
for (const t of r.tasks)
  assert.ok(
    events.some((e) => e.kind === 'model.finished' && e.taskId === t.id),
    '缺少真实模型完成记录 ' + t.id,
  );
assert.ok(r.requests.every((q) => q.status === 'completed'));
assert.equal(r.telemetry.models.failed, 0);
const beforeHelp = JSON.parse(
  await readFile(
    join(project, 'data/workspaces', r.id, 'work-2', '2', 'input.json'),
    'utf8',
  ),
);
assert.deepEqual(beforeHelp.ownMaterial, []);
assert.ok(!JSON.stringify(beforeHelp).includes('站点A数量17'));
const helperJob = r.tasks.find((t) => t.requestId === help.id),
  helperInput = JSON.parse(
    await readFile(
      join(project, 'data/workspaces', r.id, helperJob.id, '1', 'input.json'),
      'utf8',
    ),
  );
assert.ok(helperInput.ownMaterial.some((s) => s.includes('站点A数量17')));
const final = r.tasks.find((t) => t.id === 'report').result;
assert.match(final.body, /17/);
assert.match(final.body, /23/);
assert.match(final.body, /40/);
const result = {
  runId: r.id,
  model: r.model,
  status: r.status,
  elapsedMs: r.telemetry.elapsedMs,
  modelCalls: r.telemetry.models.completed,
  businessTasks: r.tasks.filter((t) => t.kind === 'brief-work').length,
  coordinationTasks: r.tasks.filter((t) => t.kind === 'coordination').length,
  totalTasks: r.tasks.length,
  requests: r.requests.length,
  unresolved: 0,
  newMembers: staff.memberIds,
  parallelWork: intervals,
  overlapMs: overlap,
  reworkRequests: r.requests.filter((q) => q.stage === 'rework').length,
  invalidatedBusinessTasks: r.tasks.filter(
    (t) => t.kind === 'brief-work' && (t.revision ?? 1) > 1,
  ).length,
  duplicateDeliveries:
    delivered.length - new Set(delivered.map((e) => e.taskId)).size,
  inputIsolationVerified: true,
  metrics: r.telemetry,
  requestIds: { staff: staff.id, help: help.id },
  url: base + '/?view=legacy&run=' + r.id + '#requests=' + staff.id,
};
await writeFile(
  join(project, 'data/benchmarks/autonomy-' + r.id + '.json'),
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));

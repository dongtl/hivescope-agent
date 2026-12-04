import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

const { chromium } = createRequire(import.meta.url)(
  process.env.HIVE_PLAYWRIGHT || 'playwright',
);
const base = process.env.HIVE_URL || 'http://127.0.0.1:4367';
const rows = await (await fetch(base + '/api/runs')).json();
const id =
  process.env.HIVE_SCALE_RUN ||
  rows.find((r) => r.name.startsWith('千任务调度压测'))?.id;
assert.ok(id, '请先运行千任务压测');
const endpoint = base + '/api/runs/' + id;
const snapshot = async () => await (await fetch(endpoint)).json();
let run = await snapshot();
const deadline = Date.now() + 240000;
while (run.status === 'running' && Date.now() < deadline) {
  await sleep(1000);
  run = await snapshot();
}
assert.equal(run.status, 'completed', '规模运行未成功结束');
assert.equal(run.tasks.length, 1002);
const events = [];
let cursor = 0;
while (cursor < run.seq) {
  const page = await (
    await fetch(endpoint + '/events?limit=2000&after=' + cursor)
  ).json();
  events.push(...page);
  cursor = page.at(-1).seq;
}
const errors = [];
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HIVE_BROWSER
    ? { executablePath: process.env.HIVE_BROWSER }
    : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 1000 },
    locale: 'zh-CN',
  });
  page.on('pageerror', (e) => errors.push(e.message));
  const began = performance.now();
  await page.goto(base + '/?view=legacy&run=' + id);
  await page.getByText('实时连接', { exact: true }).waitFor({ timeout: 90000 });
  await page.locator('.runtime-metrics').waitFor();
  await page.getByLabel('查看团队范围').waitFor();
  const loadMs = Math.round(performance.now() - began);
  assert.ok((await page.locator('.colony [data-place]').count()) <= 9);
  const department = run.teams.find(
    (g) => g.parentId === 'hive' && run.teams.some((c) => c.parentId === g.id),
  );
  await page.getByLabel('查看团队范围').selectOption(department.id);
  await page.getByLabel('下一批团队').click();
  await page.getByLabel('上一批团队').click();
  await page.screenshot({ path: 'docs/scale-overview.png' });
  const nav = (name) =>
    page
      .getByRole('navigation')
      .getByRole('tab', { name, exact: true })
      .click();
  await nav('任务清单');
  assert.equal(await page.locator('tbody tr').count(), 100);
  const first = await page.locator('tbody tr').first().textContent();
  await page
    .getByRole('group', { name: '任务分页' })
    .getByRole('button', { name: '下一页' })
    .click();
  assert.notEqual(await page.locator('tbody tr').first().textContent(), first);
  await page.getByLabel('搜索任务').fill('记录 1000');
  await page.waitForFunction(
    () => document.querySelectorAll('tbody tr').length === 1,
  );
  await nav('日志与诊断');
  await page.waitForFunction(
    () => document.querySelectorAll('.raw-event').length === 100,
  );
  await page
    .getByRole('group', { name: '事件分页' })
    .getByRole('button', { name: '下一页' })
    .click();
  assert.equal(await page.locator('.raw-event').count(), 100);
  await page.screenshot({ path: 'docs/scale-events.png' });
  await page.getByLabel('搜索事件').fill('work-1000');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.raw-event').length > 0 &&
      document.querySelectorAll('.raw-event').length < 100,
  );
  const fault =
    events.find((e) => e.kind === 'bee.lost' && e.taskId) ||
    events.find((e) => e.kind === 'task.started' && e.taskId !== 'plan');
  await page.goto(base + '/?view=legacy&run=' + id + '#replay=' + fault.seq);
  await page
    .locator('[data-event-seq="' + fault.seq + '"]')
    .waitFor({ timeout: 90000 });
  await page.screenshot({ path: 'docs/scale-replay.png' });
  await page.getByLabel('回放范围').selectOption('all');
  await page.getByRole('button', { name: '播放全部事件', exact: true }).click();
  const frames = await page.evaluate(async () => {
    const samples = [];
    let previous = performance.now();
    for (let i = 0; i < 61; i++)
      await new Promise((resolve) =>
        requestAnimationFrame((now) => {
          if (i > 0) samples.push(now - previous);
          previous = now;
          resolve(undefined);
        }),
      );
    return samples;
  });
  await page.getByRole('button', { name: '暂停回放', exact: true }).click();
  await page.waitForFunction(
    () =>
      location.hash ===
      '#replay=' +
        document
          .querySelector('[data-event-seq]')
          ?.getAttribute('data-event-seq'),
  );
  const stopped = await page.evaluate(async () => {
    const el = document.querySelector('.raster-inner');
    const before = el.style.getPropertyValue('--head');
    await new Promise((r) => setTimeout(r, 250));
    return [before, el.style.getPropertyValue('--head')];
  });
  assert.equal(stopped[0], stopped[1]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/?view=legacy&run=' + id);
  await page.locator('.org-list-row').first().waitFor({ timeout: 90000 });
  await page.getByRole('button', { name: '蜂群现场', exact: true }).click();
  await page.getByLabel('查看团队范围').waitFor({ timeout: 90000 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({ path: 'docs/scale-mobile.png' });
  assert.deepEqual(errors, []);
  frames.sort((a, b) => a - b);
  const result = {
    id,
    events: run.seq,
    tasks: run.tasks.length,
    teams: run.teams.length - 1,
    loadMs,
    visibleTeamNodes: 9,
    eventPageSize: 100,
    taskPageSize: 100,
    playbackAverageFPS: Math.round(
      1000 / (frames.reduce((n, v) => n + v, 0) / frames.length),
    ),
    playbackFrameP95Ms:
      Math.round(frames[Math.ceil(frames.length * 0.95) - 1] * 10) / 10,
    mobile: true,
    errors,
  };
  await mkdir('data/qa', { recursive: true });
  await writeFile(
    'data/qa/scale-browser.json',
    JSON.stringify(result, null, 2) + '\n',
  );
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const { chromium } = createRequire(import.meta.url)(
  process.env.HIVE_PLAYWRIGHT || 'playwright',
);
const base = process.env.HIVE_URL,
  dir = resolve(process.env.HIVE_CAPTURE_DIR || 'data/qa/autonomy');
if(!base)throw Error('HIVE_URL must point to an isolated legacy test instance');
await mkdir(dir, { recursive: true });
const fixture = JSON.parse(
  await readFile(resolve('data/benchmarks/autonomy-demo-run.json'), 'utf8'),
);
async function json(path, data) {
  const res = await fetch(
    base + '/api/' + path,
    data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {},
  );
  const value = await res.json();
  assert.ok(res.ok, value.error);
  return value;
}
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error('等待状态超时');
}
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HIVE_BROWSER
    ? { executablePath: process.env.HIVE_BROWSER }
    : {}),
});
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/?view=legacy&run=' + fixture.runId + '#requests');
  await page.getByRole('heading', { name: '让协商推动工作' }).waitFor();
  await page.getByLabel('协作请求状态').selectOption('all');
  await page.locator('.coord-row').first().waitFor();
  assert.ok((await page.locator('.coord-row').count()) >= 4);
  const staff = page
    .locator('.coord-row')
    .filter({ hasText: '增员申请' })
    .first();
  await staff.click();
  await page.getByRole('heading', { name: '实际新增的工作' }).waitFor();
  assert.equal(await page.locator('.coord-work>button').count(), 2);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: join(dir, 'coordination-desktop.png'),
    fullPage: true,
  });
  const url = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: join(dir, 'coordination-mobile.png'),
    fullPage: true,
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 2,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: '从请求发起时回放' }).click();
  await page.getByRole('heading', { name: '协作回放', exact: true }).waitFor();
  await page.locator('.replay-inspector').waitFor();
  assert.ok(
    await page
      .locator('.replay-inspector')
      .textContent()
      .then((s) => s.includes('发起协作')),
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: join(dir, 'coordination-replay.png'),
    fullPage: true,
  });
  const local = await json('runs', {
    name: '界面验证 · 协作与人工裁决',
    mode: 'local',
    pace: 650,
    capacity: 4,
    goal: '核对两条记录并整理说明',
    autonomy: { enabled: true, reviewDeliveries: false },
    steps: [
      { team: ['记录组'], title: '核对记录A' },
      { team: ['整理组'], title: '整理记录B' },
    ],
  });
  await until(async () => {
    const r = await json('runs/' + local.id);
    return r.tasks.find((t) => t.id === 'work-1');
  });
  await page.goto(base + '/?view=legacy&run=' + local.id + '#requests');
  await page.getByRole('button', { name: '发起协作', exact: true }).click();
  const form = page.getByRole('dialog', { name: '发起协作' });
  await form.getByLabel('来源任务').selectOption('work-1');
  await form.getByLabel('请求类型').selectOption('conflict');
  await form.getByLabel('接收团队').selectOption('group-2');
  await form
    .getByLabel('原因与证据')
    .fill('两条记录使用不同口径，请确定以原始记录为准。');
  await form.getByLabel('怎样算完成').fill('给出唯一的核验口径并继续工作。');
  await form.getByRole('button', { name: '交给相关团队处理' }).click();
  await page.getByRole('heading', { name: '需要你确定执行口径' }).waitFor();
  await page.getByLabel('人工裁决方式').selectOption('answer');
  await page
    .getByLabel('人工裁决内容')
    .fill('采用原始记录口径，明确标注无法核实的内容。');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: join(dir, 'human-decision.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: '提交决定', exact: true }).click();
  await until(async () => {
    const r = await json('runs/' + local.id);
    return r.requests[0]?.status === 'completed';
  });
  await page.getByRole('button', { name: '调整目标', exact: true }).click();
  const goal = page.getByRole('dialog', { name: '调整目标' });
  await goal
    .getByLabel('新的目标')
    .fill('以原始记录为准核对两条记录，保留来源。');
  await goal.getByLabel('核对记录A', { exact: true }).check();
  assert.match(await goal.locator('.coord-impact').textContent(), /2 项任务/);
  await goal.getByRole('button', { name: '保存目标并交给蜂后核对' }).click();
  await until(async () => {
    const r = await json('runs/' + local.id);
    return r.goalVersion === 2;
  });
  await page
    .getByRole('navigation')
    .getByRole('tab', { name: '组沟通', exact: true })
    .click();
  await page
    .locator('.room-channels button')
    .filter({ hasText: '记录组' })
    .click();
  await page.getByRole('log').waitFor();
  await page
    .locator('.message-foot')
    .getByRole('button', { name: '查看协作请求', exact: false })
    .first()
    .waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: join(dir, 'coordination-chat.png'),
    fullPage: true,
  });
  const done = await until(async () => {
    const r = await json('runs/' + local.id);
    return r.status === 'completed' ? r : null;
  }, 20000);
  assert.equal(done.tasks.find((t) => t.id === 'work-1').revision, 2);
  assert.ok(done.requests.every((q) => q.status === 'completed'));
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    runId: fixture.runId,
    operatorRunId: local.id,
    requestsRendered: await page.locator('.chat-line').count(),
    mobileOverflow: false,
    consoleErrors: errors,
    url,
  };
  await writeFile(
    join(dir, 'browser-validation.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
}

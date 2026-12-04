// Mutating legacy smoke: the caller must supply an isolated test instance.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.HIVE_PLAYWRIGHT || 'playwright');
const url = process.env.HIVE_URL;
if(!url)throw Error('HIVE_URL must point to an isolated legacy test instance');
const folder = resolve(process.env.HIVE_CAPTURE_DIR || 'data/qa');
await mkdir(folder, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HIVE_BROWSER
    ? { executablePath: process.env.HIVE_BROWSER }
    : {}),
});
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1320, height: 1000 },
    locale: 'zh-CN',
  });
  page.on('pageerror', (e) => errors.push(e.message));
  // Developer compatibility API prepares an old run; the product has no run form.
  const response = await fetch(url + '/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode:'local',workflow:'migration',count:8,capacity:8,drill:true }),
  });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  await page.goto(url+'/?view=legacy&run='+encodeURIComponent(id));
  await page.getByRole('navigation',{name:'工作视图',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'新建运行',exact:true}).count(),0);
  assert.equal(await page.locator('.hs-sidebar').count(),1);
  const api = url + '/api/runs/' + id;
  const nav = (name) =>
    page
      .getByRole('navigation')
      .getByRole('tab', { name, exact: true })
      .click();
  await nav('任务清单');
  await page
    .getByRole('button', { name: '整体验收', exact: false })
    .first()
    .click();
  await page.getByRole('button', { name: '演练任务阻塞' }).click();
  await page.getByRole('button', { name: '解除挂起' }).waitFor();
  await nav('协作现场');
  await page
    .getByRole('button', { name: /交易小队/ })
    .first()
    .waitFor({ timeout: 65000 });
  await page.locator('.handoff-path .to').first().waitFor();
  await page.locator('.block-item').getByText('整体验收').waitFor();
  await page.screenshot({ path: join(folder, 'overview.png'), fullPage: true });
  const events = await (await fetch(api + '/events?after=0')).json();
  const loss = events.find((e) => e.kind === 'bee.lost');
  const reassigned = events.find(
    (e) => e.kind === 'task.reassigned' && e.taskId === loss.taskId,
  );
  assert.ok(reassigned && reassigned.seq > loss.seq);
  const expectedOnline = new Set();
  for (const event of events.filter((e) => e.seq <= loss.seq)) {
    if (event.kind === 'bee.joined') expectedOnline.add(event.beeId);
    if (['bee.lost', 'bee.retired'].includes(event.kind))
      expectedOnline.delete(event.beeId);
  }
  const cursor = async (n) => {
    await page.locator('[data-event-seq="' + n + '"]').waitFor();
  };
  await page.getByRole('button', { name: '回看当时' }).click();
  await cursor(loss.seq);
  assert.equal(
    Number(await page.locator('[data-stat="online"]').innerText()),
    expectedOnline.size,
  );
  assert.equal(await page.getByRole('button', { name: /交易小队/ }).count(), 0);
  await page
    .locator('.graph-node.gn-loss')
    .filter({ hasText: loss.beeId })
    .waitFor();
  assert.ok((await page.url()).endsWith('#replay=' + loss.seq));
  await page.reload();
  await cursor(loss.seq);
  await page.screenshot({ path: join(folder, 'replay.png'), fullPage: true });
  await page.getByRole('button', { name: '下一条事件' }).click();
  await cursor(loss.seq + 1);
  await page.getByLabel('选择回放事件').focus();
  await page.keyboard.press('ArrowLeft');
  await cursor(loss.seq);
  await page.getByRole('button', { name: '任务接手', exact: true }).click();
  await cursor(reassigned.seq);
  await page
    .locator('.graph-node.gn-handoff')
    .filter({ hasText: reassigned.beeId })
    .waitFor();
  await page.getByRole('button', { name: '开始运行', exact: true }).click();
  await cursor(events[0].seq);
  await page.getByRole('button', { name: '播放关键事件' }).click();
  await page.waitForFunction(
    (n) =>
      Number(
        document
          .querySelector('[data-event-seq]')
          ?.getAttribute('data-event-seq'),
      ) > n,
    events[0].seq,
  );
  await page.getByRole('button', { name: '暂停回放' }).click();
  await page.getByRole('button', { name: '返回运行总览' }).click();
  assert.equal(new URL(page.url()).hash, '');
  await page.getByRole('button', { name: /异常退出.*只蜂/ }).click();
  await page.getByRole('heading', { name: '成员名册' }).waitFor();
  await page.locator('.member-list button').first().click();
  await page.getByText('退出原因', { exact: true }).waitFor();
  await nav('任务清单');
  await page.getByRole('button', { name: '检查调用模块并划分小队' }).click();
  await page.getByText('任务接手', { exact: true }).first().waitFor();
  await page
    .locator('.artifact-group')
    .filter({ hasText: '交易小队' })
    .waitFor();
  assert.equal(await page.locator('.raw-delivery[open]').count(), 0);
  await page.screenshot({ path: join(folder, 'handoff.png'), fullPage: true });
  await page.locator('.artifact-group').getByRole('button').first().click();
  await page
    .locator('.config-fields')
    .getByText('timeoutMs', { exact: true })
    .waitFor();
  await nav('日志与诊断');
  await page.getByLabel('事件类别').selectOption('handoff');
  await page.locator('.raw-event summary').first().click();
  assert.match(
    await page.locator('.raw-event[open] pre').first().innerText(),
    /runId/,
  );
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    locale: 'zh-CN',
  });
  await mobile.goto(url + '/?view=legacy&run=' + id);
  await mobile.getByRole('heading', { name: '团队协作图' }).waitFor();
  assert.ok(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    'mobile width',
  );
  await mobile.screenshot({ path: join(folder, 'mobile.png'), fullPage: true });
  assert.equal(
    await mobile
      .getByRole('button', { name: '分层列表' })
      .getAttribute('aria-pressed'),
    'true',
  );
  await mobile.getByRole('button', { name: '组织图', exact: true }).click();
  assert.ok(
    await mobile.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    'mobile map scroll is contained',
  );
  await mobile.getByRole('button', { name: '回看当时' }).click();
  await mobile.locator('[data-event-seq="' + loss.seq + '"]').waitFor();
  for (const width of [360, 768, 1024]) {
    await mobile.setViewportSize({ width, height: 844 });
    assert.ok(
      await mobile.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      'replay width ' + width,
    );
  }
  await mobile.close();
  await nav('任务清单');
  await page.getByRole('button', { name: '整体验收' }).first().click();
  await page.getByRole('button', { name: '解除挂起' }).click();
  await page
    .getByRole('heading', { name: '已验收的交付物' })
    .waitFor({ timeout: 90000 });
  await page.getByText('已核对 8 个模块', { exact: true }).waitFor();
  await nav('协作现场');
  await page
    .locator('.hs-record-heading')
    .getByText('已完成', { exact: true })
    .waitFor({ timeout: 15000 });
  await page.getByText('当前没有受阻任务', { exact: true }).waitFor();
  await page.locator('.handoff-path .to').waitFor();
  const result = await (await fetch(api + '/artifacts/verify')).json();
  assert.deepEqual(result, { checked: 8, passed: true });
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      run: id,
      verification: result,
      lossSeq: loss.seq,
      reassignedSeq: reassigned.seq,
      handoffMs: reassigned.at - loss.at,
      replay: true,
      desktop: true,
      mobile: true,
      pageErrors: errors,
    }),
  );
} finally {
  await browser.close();
}

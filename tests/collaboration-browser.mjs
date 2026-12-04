import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(
  process.env.HIVE_PLAYWRIGHT || 'playwright',
);
const base = process.env.HIVE_URL,
  dir = resolve(process.env.HIVE_CAPTURE_DIR || 'data/qa');
if(!base)throw Error('HIVE_URL must point to an isolated legacy test instance');
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HIVE_BROWSER
    ? { executablePath: process.env.HIVE_BROWSER }
    : {}),
});
const errs = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 960 },
    locale: 'zh-CN',
  });
  page.on('pageerror', (err) => errs.push(err.message));
  const response=await fetch(base+'/api/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({workflow:'brief',mode:'local',goal:'把社区读书会的访谈与场地资料整理成活动简报',name:'社区读书会 · 活动简报',material:'读书会计划周六 14:00 开始，活动室容量待会务组确认。访谈记录提到应为新成员预留 4 个名额。',steps:[{team:['内容编辑','访谈组'],title:'摘录访谈要点',after:[]},{team:['会务组'],title:'汇编场地信息',question:'场地最终能容纳多少人？',after:[]},{team:['内容编辑','核对组'],title:'核对时间和名额',after:[1,2]}],autonomy:{enabled:false},review:true,capacity:8,count:6,drill:false})});
  assert.equal(response.status, 201);
  const { id } = await response.json();
  const url = base + '/?view=legacy&run=' + id,
    endpoint = base + '/api/runs/' + id;
  await page.goto(url);
  const snap = async () => await (await fetch(endpoint)).json();
  const nav = (name) =>
    page
      .getByRole('navigation')
      .getByRole('tab', { name, exact: true })
      .click();
  await nav('组沟通');
  async function until(fn, timeout = 60000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const value = await fn();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 90));
    }
    throw Error('等待运行状态超时');
  }
  const act = async (action, text = '', task) => {
    await page.getByLabel('消息操作').selectOption(action);
    if (task) await page.getByLabel('群聊目标任务').selectOption(task);
    await page.getByLabel('群聊消息').fill(text);
    const pending = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' && res.url().endsWith('/messages'),
    );
    await page.locator('.chat-compose button.primary').click();
    const sent = await pending;
    assert.equal(sent.status(), 200, await sent.text());
  };
  await until(async () =>
    (await snap()).tasks.some(
      (t) => t.id === 'work-1' && t.status === 'running',
    ),
  );
  await act('hold', '请保留受访者关于新成员名额的原话。', 'work-1');
  await until(
    async () => (await snap()).tasks.find((t) => t.id === 'work-1').held,
  );
  await act('pause', '等待操作者确认');
  await until(async () => (await snap()).status === 'paused');
  await act('status');
  await page
    .locator('.chat-text')
    .filter({ hasText: '当前已暂停' })
    .first()
    .waitFor();
  await page.screenshot({ path: join(dir, 'chat.png'), fullPage: true });
  await act('resume');
  await act('release', '', 'work-1');
  await until(
    async () =>
      (await snap()).tasks.find((t) => t.id === 'work-2')?.awaitingHuman,
  );
  await page
    .locator('.room-channels button')
    .filter({ hasText: '会务组' })
    .click();
  await page.getByRole('button', { name: '去处理' }).click();
  assert.equal(await page.getByLabel('消息操作').inputValue(), 'release');
  assert.equal(await page.getByLabel('群聊目标任务').inputValue(), 'work-2');
  assert.equal(
    await page.locator('.chat-compose button.primary').isDisabled(),
    true,
  );
  await act('release', '最终按 24 人安排。', 'work-2');
  await page
    .locator('.room-channels button')
    .filter({ hasText: '全员' })
    .click();
  await until(
    async () =>
      (await snap()).tasks.find((t) => t.id === 'work-3')?.status === 'done',
  );
  await act('release', '批准汇总', 'report');
  const done = await until(async () => {
    const r = await snap();
    return r.status === 'completed' ? r : null;
  });
  assert.equal(done.tasks.length, 5);
  assert.match(
    done.tasks.find((t) => t.id === 'work-2').result.body,
    /最终按 24 人安排/,
  );
  assert.match(
    done.tasks.find((t) => t.id === 'work-1').result.body,
    /保留受访者/,
  );
  const events = await (
    await fetch(endpoint + '/events?after=0&limit=2000')
  ).json();
  const flight = events.find(
    (e) =>
      e.kind === 'chat.message' && e.data.fromTeamId && e.taskId === 'work-1',
  );
  assert.ok(flight);
  await page.goto(url + '#replay=' + flight.seq);
  await page.locator('[data-event-seq="' + flight.seq + '"]').waitFor();
  await page.locator('.colony .chat-flight').waitFor();
  await page.screenshot({
    path: join(dir, 'colony-replay.png'),
    fullPage: true,
  });
  await page.getByLabel('回放范围').selectOption('all');
  await page.getByLabel('回放速度').selectOption('2');
  await page.getByRole('button', { name: '开始运行', exact: true }).click();
  await page.getByRole('button', { name: '播放全部事件' }).click();
  const moving = await page.evaluate(async () => {
    const t = document.querySelector('.raster-inner');
    const p = t.style.getPropertyValue('--head');
    await new Promise((r) => setTimeout(r, 320));
    return [p, t.style.getPropertyValue('--head')];
  });
  assert.notEqual(...moving);
  await page.getByRole('button', { name: '暂停回放' }).click();
  const still = await page.evaluate(async () => {
    const t = document.querySelector('.raster-inner');
    const p = t.style.getPropertyValue('--head');
    await new Promise((r) => setTimeout(r, 180));
    return [p, t.style.getPropertyValue('--head')];
  });
  assert.equal(...still);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(()=>document.querySelector('.motion-toggle')?.disabled===true);
  assert.equal(await page.locator('.motion-toggle').isDisabled(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + '#chat=' + flight.data.channel);
  await page.getByRole('log').waitFor();
  await page
    .locator('.chat-text')
    .filter({ hasText: '已整理' })
    .first()
    .waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({ path: join(dir, 'chat-mobile.png'), fullPage: true });
  assert.deepEqual(errs, []);
  console.log(
    JSON.stringify({
      id,
      teams: done.teams.filter((t) => t.id !== 'hive').map((t) => t.name),
      tasks: done.tasks.length,
      events: done.seq,
      flight: flight.seq,
      channel: flight.data.channel,
      desktop: true,
      mobile: true,
      moving,
      still,
      errors: errs,
    }),
  );
} finally {
  await browser.close();
}

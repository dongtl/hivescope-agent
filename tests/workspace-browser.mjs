import {clickWorkTab} from './helpers/work-tabs.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { conversationApp } from './helpers/conversation-app.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT || 'playwright');
const cleanups = [], errors = [], checks = [];
const f = await conversationApp({ after: fn => cleanups.push(fn) }, { respond: async ({ value, invoke }) => {
  if (value.message.text.startsWith('开始')) {
    await invoke('hive.startExecution', { goal: value.message.text, acceptance: { verifierId: 'human' } });
    // Seed actual committed team/delegation records; this is an explicit UI fixture, not a claim of model autonomy.
    const execution=f.repository.list('execution')[0],s=f.runtime.read(execution.id),actor={kind:'human',id:'local-user',scopeId:'workspace-test'};
    const team=(await f.runtime.command({commandId:'fixture-team-'+execution.id,actor,kind:'team.create',payload:{executionId:execution.id,parentId:s.teams[0].id,name:'资料核对组',inputs:[]}})).result;
    await f.runtime.command({commandId:'fixture-task-'+execution.id,actor,kind:'task.delegate',payload:{executionId:execution.id,teamId:team.teamId,parentTaskId:s.tasks[0].id,title:'核对原始资料',goal:'读取原始资料并记录核对结果',inputs:[],dependencyIds:[],acceptance:{verifierId:'human',description:'用户核对来源'},capabilities:[],writeHints:[]}});
    return '已组织工作，可以继续沟通。';
  }
  return '这是普通讨论，尚未创建工作。';
} });
const old = f.app.swarm.create({ name: '资料整理的原始记录', mode: 'local', count: 1, capacity: 2 });
const folder = resolve('data/qa/unified-workbench'); await mkdir(folder, { recursive: true });
let browser, report = { passed: false, checks, errors };
try {
  browser = await chromium.launch({ headless: true, ...(process.env.HIVE_BROWSER ? { executablePath: process.env.HIVE_BROWSER } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' }); page.setDefaultTimeout(6000); page.on('pageerror', e => errors.push(e.message));
  await page.goto(f.base);
  await page.getByRole('textbox', { name: '给主助手发消息' }).waitFor();
  await page.getByRole('button', { name: '工作记录', exact: true }).waitFor();
  assert.equal(await page.getByText('旧版运行记录', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '工作记录', exact: true }).click();
  await page.getByRole('heading', { name: '工作记录', exact: true }).waitFor();
  await page.getByRole('button', { name: '打开工作 ' + old.name, exact: true }).click();
  await page.getByRole('navigation', { name: '工作视图' }).waitFor();
  assert.equal(await page.locator('.hs-sidebar').count(), 1); assert.equal(await page.locator('.side-rail').count(), 0);
  for (const name of ['协作现场','组沟通','任务清单','成员名册','协作请求','资料与成果','日志与诊断','协作回放']) assert.ok(await page.getByRole('tab', { name, exact: true }).isVisible(), name);
  await clickWorkTab(page,{ name: '日志与诊断', exact: true }); await page.getByLabel('搜索事件').waitFor();
  await clickWorkTab(page,{ name: '协作回放', exact: true }); await page.getByRole('heading', { name: '协作回放', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '新建运行', exact: true }).count(), 0);
  await page.reload(); await page.getByRole('heading', { name: '协作回放', exact: true }).waitFor();
  await page.getByRole('button', { name: '新对话', exact: true }).click(); await page.getByRole('textbox', { name: '给主助手发消息' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('run'), false);
  await page.goBack(); await page.getByRole('heading', { name: '协作回放', exact: true }).waitFor();
  await page.goto(f.base + '/?view=legacy&run=' + old.id + '#replay=1'); await page.getByRole('heading', { name: '协作回放', exact: true }).waitFor();
  assert.equal(await page.locator('.hs-sidebar').count(), 1); assert.equal(new URL(page.url()).searchParams.get('view'), null);
  checks.push('history and old URLs use one product shell; logs, replay, refresh and browser back preserve record identity');
  let indexMode='failed';
  await page.route('**/api/workspace/works',route=>indexMode==='normal'?route.continue():route.fulfill({status:indexMode==='failed'?503:200,contentType:'application/json',body:JSON.stringify(indexMode==='failed'?{error:'工作记录暂时不可用'}:{works:[]})}));
  await page.getByRole('button',{name:'工作记录',exact:true}).click();await page.getByRole('alert').filter({hasText:'工作记录暂时不可用'}).waitFor();
  indexMode='empty';await page.getByRole('button',{name:'重新读取',exact:true}).click();await page.getByRole('heading',{name:'还没有工作记录',exact:true}).waitFor();
  indexMode='normal';await page.getByRole('button',{name:'刷新工作记录',exact:true}).click();await page.getByRole('button',{name:'打开工作 '+old.name,exact:true}).waitFor();await page.unroute('**/api/workspace/works');
  checks.push('failed index is distinct from empty index and can recover through retry');
  if (process.env.HIVE_WORKSPACE_PHASE === 'entry') { report.passed = true; }
  else {
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    const input = page.getByRole('textbox', { name: '给主助手发消息' }); await input.fill('先讨论一下'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await page.getByText('这是普通讨论，尚未创建工作。', { exact: true }).waitFor(); assert.equal(f.repository.list('execution').length, 0);
    await input.fill('开始核对资料'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await page.getByRole('button', { name: '查看日志与诊断', exact: true }).click();
    await page.getByRole('heading', { name: '日志与诊断', exact: true }).waitFor();
    const conversationId = new URL(page.url()).searchParams.get('conversation'), executionId = f.service.snapshot(conversationId).conversation.executionIds[0];
    for (const name of ['协作现场','组沟通','任务清单','成员名册','协作请求','资料与成果','日志与诊断','协作回放']) await clickWorkTab(page,{name,exact:true});
    await clickWorkTab(page,{name:'日志与诊断',exact:true});
    await page.getByLabel('搜索日志').fill('task.delegated'); await page.locator('[data-log-row]').first().click();
    await page.getByRole('heading', { name: '事件详情', exact: true }).waitFor();
    const seq = Number(await page.locator('[data-event-detail]').getAttribute('data-event-detail')); assert.ok(seq > 0);
    await page.getByRole('button', { name: '回看此事件', exact: true }).click();
    await page.waitForFunction(seq => Number(document.querySelector('.hs-execution')?.getAttribute('data-cursor')) === seq, seq);
    await page.getByRole('button', { name: '暂停工作', exact: true }).waitFor({ state: 'visible' }); assert.ok(await page.getByRole('button', { name: '暂停工作', exact: true }).isDisabled());
    await page.getByRole('button', { name: '回到现场', exact: true }).first().click();
    await clickWorkTab(page,{ name: '任务清单', exact: true }); await page.getByLabel('搜索任务').waitFor(); await page.locator('[data-task-row]').first().click();
    await page.getByRole('heading', { name: '任务详情', exact: true }).waitFor();
    await clickWorkTab(page,{ name: '成员名册', exact: true }); await page.getByLabel('搜索成员').waitFor(); assert.ok(await page.locator('[data-member-row]').count() > 0);
    await clickWorkTab(page,{ name: '协作请求', exact: true }); await page.getByRole('heading', { name: '协作请求', exact: true }).waitFor();
    await clickWorkTab(page,{ name: '资料与成果', exact: true }); await page.getByRole('heading', { name: /已发布成果/ }).waitFor();
    await clickWorkTab(page,{ name: '组沟通', exact: true }); await page.getByLabel('沟通频道').waitFor();
    await page.getByRole('textbox', { name: '给主助手发消息' }).fill('开始另一项独立工作'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="查看工作"]')?.options.length === 2);
    const ids = f.service.snapshot(conversationId).conversation.executionIds;
    await page.getByLabel('查看工作').selectOption(ids[0]); await page.getByRole('button', { name: '查看日志与诊断', exact: true }).click();
    await page.waitForFunction(id => document.querySelector('.hs-execution')?.getAttribute('data-execution-id') === id, ids[0]);
    assert.equal(await page.getByLabel('当前工作').inputValue(), '', 'inspection selection must not choose a message target');
    await page.reload(); await page.getByRole('heading', { name: '日志与诊断', exact: true }).waitFor(); assert.equal(new URL(page.url()).searchParams.get('execution'), ids[0]);
    await page.getByRole('button', { name: '工作记录', exact: true }).click(); await page.getByLabel('搜索工作').fill('开始核对资料');
    await page.getByRole('button', { name: '打开工作 开始核对资料', exact: true }).click(); await page.getByRole('textbox', { name: '给主助手发消息' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('conversation'), conversationId); assert.equal(new URL(page.url()).searchParams.get('execution'), executionId);
    checks.push('chat-started work exposes all inspection views, searchable event details, replay, multi-work identity and conversation link');
    for (const [width, height] of [[1440,1000],[1280,800],[390,844]]) {
      await page.setViewportSize({ width, height }); await page.getByRole('button', { name: '查看日志与诊断', exact: true }).click();
      if (width === 390) await page.getByRole('button', { name: '展开工作区', exact: true }).click();
      await page.getByLabel('搜索日志').waitFor(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: join(folder, 'workbench-' + width + '.png'), animations: 'disabled' });
      if(width===390){await page.locator('[data-log-row]').first().click();const detail=page.locator('[data-event-detail]');assert.equal(await detail.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.top<innerHeight&&r.bottom>0;}),true,'selected event details must enter the mobile viewport');await page.getByRole('button',{name:'关闭事件详情',exact:true}).click();}
      if (width === 390) { await page.getByRole('button', { name: '收起工作区', exact: true }).click(); await page.getByRole('button', { name: '关闭协作详情', exact: true }).click(); const box=await input.boundingBox(); assert.ok(box.y>=0&&box.y+box.height<=height); }
    }
    checks.push('desktop and mobile inspection remains reachable and returns to conversation');
    report.passed = true;
  }
  assert.deepEqual(errors, []);
} catch (e) { report.passed = false; report.failure = e.stack; process.exitCode = 1; }
finally { await browser?.close(); const json=JSON.stringify(report,null,2);await writeFile(join(folder,'report-'+(process.env.HIVE_WORKSPACE_PHASE||'full')+'-'+new Date().toISOString().replaceAll(':','-')+'.json'),json);await writeFile(join(folder, 'report.json'),json); console.log(JSON.stringify(report)); for (const fn of cleanups.reverse()) await fn(); }

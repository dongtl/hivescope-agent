import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { conversationApp } from './helpers/conversation-app.mjs';
import { navigationChecks } from './helpers/conversation-navigation.mjs';
import { conversationReviewChecks } from './helpers/conversation-review.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.HIVE_PLAYWRIGHT || 'playwright');
const cleanup = [], errors = []; let available = true, browser;
const f = await conversationApp({ after: fn => cleanup.push(fn) }, { capability: () => ({ ready: available, model: 'fixture', code: available ? null : 'MODEL_NOT_CONFIGURED', issue: available ? null : '模型连接测试失败' }), respond: async ({ value, invoke }) => {
  if (value.message.text.startsWith('开始')) { const r = await invoke('hive.startExecution', { goal: '核对用户的原始资料并交付', attachmentIds: value.message.attachmentIds, acceptance: { verifierId: 'human' } }); assert.equal(r.state, 'succeeded'); return '工作已登记。'; }
  if (value.message.text.startsWith('补充')) { const r = await invoke('hive.revise', { goal: value.message.text }); assert.equal(r.state, 'succeeded'); return '新要求已登记。'; }
  if(value.message.text==='review pause'){await invoke('hive.control',{action:'pause'});return '已暂停。';}
  if(value.message.text==='review question'){await invoke('hive.askHuman',{question:'选择哪份资料？',options:['甲','乙']});return '请回答';}
  return '我们可以继续讨论，你也可以直接添加资料。';
} });
const captures = resolve('data/qa/v2-ui'); await mkdir(captures, { recursive: true });
try {
  browser = await chromium.launch({ headless: true, ...(process.env.HIVE_BROWSER ? { executablePath: process.env.HIVE_BROWSER } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' }); page.on('pageerror', e => errors.push(e.message));
  await page.goto(f.base);
  await page.getByRole('textbox', { name: '给主助手发消息' }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: join(captures, 'conversation-welcome.png'), animations: 'disabled' });
  await page.getByRole('textbox', { name: '给主助手发消息' }).fill('先聊一下'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByText('我们可以继续讨论，你也可以直接添加资料。', { exact: true }).first().waitFor();
  const id = new URL(page.url()).searchParams.get('conversation'); assert.ok(id); assert.equal(f.repository.list('execution').length, 0);
  const file = join(captures, '这是用户自己上传的一个很长文件名用于检查页面不会被撑破.csv'); await writeFile(file, 'amount\n12\n30\n');
  await page.getByLabel('上传资料').setInputFiles(file);
  await page.getByText('可读取', { exact: true }).first().waitFor(); assert.equal(f.repository.list('execution').length, 0);
  available = false; await page.getByRole('textbox', { name: '给主助手发消息' }).fill('失败的回答保留输入'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByRole('button', { name: '重试这条消息' }).waitFor(); available = true; await page.getByRole('button', { name: '重试这条消息' }).click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="重试这条消息"]'));
  await page.getByRole('textbox', { name: '给主助手发消息' }).fill('开始核对资料'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByRole('button', { name: '展开协作', exact: true }).click();
  await page.getByRole('heading', { name: '蜂巢现场', exact: true }).waitFor();
  await page.screenshot({ path: join(captures, 'conversation-scene.png'), animations: 'disabled' });
  const executionId = f.service.snapshot(id).conversation.executionIds[0]; assert.ok(executionId);
  assert.equal(await page.locator('input[name="agentCount"],input[name="capacity"],input[name="teamBudget"]').count(), 0);
  await page.getByRole('tab', { name: '组沟通', exact: true }).click();
  await page.getByLabel('沟通频道').selectOption(f.runtime.read(executionId).teams[0].id);
  await page.getByRole('textbox', { name: '给当前频道发消息' }).fill('先告诉我进展'); await page.getByRole('button', { name: '发送到当前频道' }).click();
  await page.getByText('fixture worker has not delivered', { exact: true }).waitFor();
  const messages = f.runtime.read(executionId).messages; assert.ok(messages.some(m => m.text === '先告诉我进展' && m.channel === 'team')); assert.ok(messages.some(m => m.replyTo));
  await page.getByRole('button', { name: '暂停当前团队' }).click();
  await page.waitForFunction(() => document.body.textContent.includes('指定范围已暂停'));
  assert.ok(f.runtime.read(executionId).controls.some(c => c.action === 'pause' && c.target.kind === 'team' && c.state === 'settled'));
  await page.getByRole('textbox', { name: '给主助手发消息' }).fill('补充：汇总中注明数据来源'); await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByText('新要求已登记，相关工作正在按新版本调整。', { exact: true }).waitFor();
  assert.ok(f.runtime.read(executionId).tasks.some(t => t.goal.includes('注明数据来源')));
  for (const [width, height] of [[1440,1000],[1280,800],[390,844]]) {
    await page.setViewportSize({ width, height }); if(width<=1280){const collapse=page.getByRole('button',{name:'收起协作',exact:true});if(await collapse.isVisible())await collapse.click();} await page.screenshot({ path: join(captures, `conversation-${width}.png`), fullPage: true, animations: 'disabled' });
    assert.ok(await page.getByRole('textbox', { name: '给主助手发消息' }).isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'page must not overflow horizontally');
    const input = await page.getByRole('textbox', { name: '给主助手发消息' }).boundingBox(); assert.ok(input.y >= 0 && input.y + input.height <= height, 'main input remains inside viewport');
    if (width === 390) { await page.getByRole('button', { name: '打开对话列表' }).click(); await page.getByRole('button', { name: '新对话', exact: true }).waitFor(); await page.getByRole('button', { name: '关闭对话列表' }).click(); }
  }
  await page.reload(); await page.getByText('补充：汇总中注明数据来源', { exact: true }).waitFor();
  const oldRun=f.app.swarm.create({mode:'local',count:1,capacity:2});await page.goto(f.base+'/?run='+oldRun.id+'#replay=1');await page.getByRole('heading',{name:'协作回放',exact:true}).waitFor({timeout:4000});await page.getByRole('navigation',{name:'工作视图',exact:true}).waitFor();assert.equal(await page.locator('.hs-sidebar').count(),1);assert.equal(await page.locator('.side-rail').count(),0);assert.equal(await page.getByRole('button',{name:'新建运行',exact:true}).count(),0,'history must not reintroduce the cancelled run-creation form');await page.getByRole('button',{name:'打开对话列表',exact:true}).click();await page.getByRole('button',{name:'新对话',exact:true}).click();await page.getByRole('textbox',{name:'给主助手发消息'}).waitFor();
  await navigationChecks(page,f);
  await conversationReviewChecks(page,f,value=>{available=value;});
  assert.deepEqual(errors, []); console.log('PASS new_chat_upload_work_followup; team_chat_and_partial_pause; refresh; legacy; navigation isolation; 3 viewports');
} finally { await browser?.close(); for (const fn of cleanup.reverse()) await fn(); }

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {projectApp} from './helpers/project-app.mjs';
import {clickWorkTab} from './helpers/work-tabs.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');
const longCode='const value = "'+'x'.repeat(400)+'";';
const source=[
 '# Delivery report',
 '',
 'Completed **5,000 orders** with *verified* results and ~~old data~~.',
 'Next line remains readable.',
 '',
 'Footnote evidence[^1].',
 '',
 '- Evidence: `C:\\work\\summary.json`',
 '- [x] Check complete',
 '- [ ] Follow-up pending',
 '',
 '1. Read the source',
 '2. Verify the totals',
 '',
 '> Only accepted results are delivered.',
 '',
 '| Metric | Value | Source A | Source B | Source C | Source D | Source E | Source F |',
 '| --- | ---: | --- | --- | --- | --- | --- | --- |',
 '| Orders | 5000 | accepted | accepted | accepted | accepted | accepted | accepted |',
 '| Net revenue | 543750.00 | checked | checked | checked | checked | checked | checked |',
 '',
 '[Documentation](https://example.com/guide)',
 '[Unsafe link](javascript:alert%281%29)',
 '',
 '<img src=x onerror="window.markdownXss=1">',
 '<script>window.markdownXss=1</script>',
 '',
 '```js',
 'const sample = "<script>alert(1)</script>";',
 longCode,
 '```',
 '',
 '[^1]: Evidence for this message only.',
].join('\n');
const cleanup=[],errors=[],folder=resolve('data/qa/markdown');
const f=await projectApp({after:fn=>cleanup.push(fn)},{respond:()=>source});
await f.runtime.executor.close();
await mkdir(folder,{recursive:true});
let browser;
const actor={kind:'human',id:'local-user',scopeId:'markdown-fixture'};
async function assertRendered(container) {
 await container.getByRole('heading',{name:'Delivery report',exact:true}).waitFor();
 assert.equal(await container.locator('strong').filter({hasText:'5,000 orders'}).count(),1);
 assert.equal(await container.locator('em').filter({hasText:'verified'}).count(),1);
 assert.equal(await container.locator('del').filter({hasText:'old data'}).count(),1);
 assert.equal(await container.getByRole('table').getByRole('cell',{name:'5000',exact:true}).count(),1);
 assert.equal(await container.locator('ol').first().locator(':scope>li').count(),2);
 const body=container.locator('.hm-markdown').first(),heading=await body.getByRole('heading',{name:'Delivery report',exact:true}).boundingBox(),paragraph=await body.locator('p').first().boundingBox();
 assert.ok(heading&&paragraph&&paragraph.y>=heading.y+heading.height-1,'Markdown paragraphs must follow the heading vertically inside chat cards');
 assert.equal(await container.locator('blockquote').innerText(),'Only accepted results are delivered.');
 const checks=container.getByRole('checkbox');
 assert.equal(await checks.count(),2);
 assert.equal(await checks.nth(0).isChecked(),true);
 assert.equal(await checks.nth(1).isChecked(),false);
 assert.equal(await checks.nth(0).isDisabled(),true);
 assert.equal(await container.locator('ul>li').first().evaluate(el=>getComputedStyle(el).listStyleType),'disc','ordinary bullets in mixed task lists remain visible');
 assert.equal(await checks.nth(0).evaluate(el=>getComputedStyle(el.closest('li')).listStyleType),'none','task items use their checkbox instead of a duplicate bullet');
 assert.ok((await container.locator('pre code').innerText()).includes(longCode));
 assert.ok((await container.locator('pre code').innerText()).includes('<script>alert(1)</script>'));
 assert.equal(await container.locator('script,img[onerror],iframe').count(),0);
 assert.ok(!/^javascript:/i.test(await container.getByText('Unsafe link',{exact:true}).getAttribute('href')||''));
 const link=container.getByRole('link',{name:'Documentation',exact:true});
 assert.equal(await link.getAttribute('href'),'https://example.com/guide');
 assert.equal(await link.getAttribute('target'),'_blank');
 assert.ok((await link.getAttribute('rel')).includes('noopener'));
}
try {
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'en'});
 page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
 await page.goto(f.base+'/?lang=en');
 const input=page.getByRole('textbox',{name:'Message the main assistant',exact:true});
 const human='Keep **my literal input** and C:\\work\\file_name.txt exactly.';
 await input.fill(human);
 await page.getByRole('button',{name:'Send message',exact:true}).click();
 const assistant=page.locator('.hs-message.assistant').first();
 await assertRendered(assistant);
 assert.equal(await page.locator('.hs-message.user .hs-message-text').innerText(),human);
 assert.equal(await page.locator('.hs-message.user strong').filter({hasText:'my literal input'}).count(),0);
 const id=new URL(page.url()).searchParams.get('conversation');
 f.service.persistence.mutate(id,'conversation.question',(s,emit)=>{s.questions.push({id:'markdown-question',question:source,options:[],status:'pending'});emit('conversation.question',{});});
 const question=page.locator('.hs-question');
 await assertRendered(question);
 const footnotes=await page.locator('.hm-markdown').evaluateAll(bodies=>bodies.map(body=>[...body.querySelectorAll('[data-footnote-ref]')].map(link=>({targetOwn:body.contains(document.getElementById(decodeURIComponent(link.hash.slice(1)))),labelOwn:body.contains(document.getElementById(link.getAttribute('aria-describedby')))}))));
 assert.equal(footnotes.length,2);
 assert.ok(footnotes.every(refs=>refs.length===1&&refs.every(v=>v.targetOwn&&v.labelOwn)),JSON.stringify(footnotes));
 const ids=await page.locator('.hm-markdown [id]').evaluateAll(nodes=>nodes.map(node=>node.id));
 assert.equal(new Set(ids).size,ids.length,'separate messages must not share footnote IDs');
 for(const width of [390,768,1440]) {
  await page.setViewportSize({width,height:1000});
  const sizes=await page.evaluate(()=>({
   viewport:innerWidth,document:document.documentElement.scrollWidth,
   messages:document.querySelector('.hs-messages').clientWidth,
   messageScroll:document.querySelector('.hs-messages').scrollWidth,
   tables:[...document.querySelectorAll('.hs-message.assistant table')].map(el=>({client:el.parentElement.clientWidth,scroll:el.parentElement.scrollWidth,overflow:getComputedStyle(el.parentElement).overflowX})),
   code:[...document.querySelectorAll('.hs-message.assistant pre')].map(el=>({client:el.clientWidth,scroll:el.scrollWidth,overflow:getComputedStyle(el).overflowX})),
  }));
  assert.ok(sizes.document<=width+1,JSON.stringify(sizes));
  assert.ok(sizes.messageScroll<=sizes.messages+1,JSON.stringify(sizes));
  assert.ok(sizes.tables.every(v=>['auto','scroll'].includes(v.overflow)),JSON.stringify(sizes));
  if(width===390)assert.ok(sizes.tables.every(v=>v.client<v.scroll),JSON.stringify(sizes));
  assert.ok(sizes.code.every(v=>v.client<v.scroll&&['auto','scroll'].includes(v.overflow)),JSON.stringify(sizes));
  await page.screenshot({path:join(folder,'chat-'+width+'.png'),animations:'disabled'});
 }
 const executionId=(await f.runtime.command({commandId:'markdown-work',actor,kind:'execution.start',payload:{conversationId:id,goal:'Markdown collaboration evidence',inputs:[],acceptance:{kind:'draft'}}})).result.executionId;
 const snapshot=f.runtime.read(executionId);
 f.runtime.update(executionId,{kind:'fixture.markdown_message'},s=>{
  const message={id:'markdown-agent-message',channel:'all',teamId:s.teams[0].id,sender:{kind:'agent',id:s.agents[0].id,scopeId:s.agents[0].scopeId},text:source,createdAt:Date.now()};
  s.messages.push(message);
 });
 const fence=f.runtime.leaseTask({executionId,taskId:snapshot.tasks[0].id,agentId:snapshot.agents[0].id});
 const candidateRef=await f.runtime.artifacts.stageCandidate({fence,files:[{path:'report.md',content:source}]});
 const verificationRef=await f.runtime.artifacts.verifyCandidate({candidateRef,acceptance:snapshot.tasks[0].acceptance});
 await f.runtime.submitCandidate({commandId:'markdown-draft',fence,candidateRef,verificationRef});
 f.runtime.update(executionId,{kind:'fixture.native_settled'},s=>{s.tasks[0].nativeStopConfirmed=true;s.agents[0].status='idle';});
 await page.goto(f.base+'/?conversation='+id+'&execution='+executionId+'&panel=chat&lang=en');
 const group=page.locator('[data-group-message="markdown-agent-message"]');
 await assertRendered(group);
 for(const width of [390,768,1440]){
  await page.setViewportSize({width,height:1000});
  const bounds=await group.evaluate(el=>({card:el.clientWidth,body:el.querySelector('.hm-markdown').clientWidth,scroll:el.scrollWidth}));
  assert.ok(bounds.scroll<=bounds.card+1,JSON.stringify(bounds));
  await assertRendered(group);
 }
 await page.setViewportSize({width:1440,height:1000});
 await clickWorkTab(page,{name:'Sources and outputs',exact:true});
 await page.getByRole('button',{name:'Preview report.md',exact:true}).click();
 const preview=page.locator('.hu-output-preview');
 await assertRendered(preview);
 await preview.getByRole('button',{name:'Source',exact:true}).click();
 assert.equal(await preview.locator('pre').innerText(),source);
 await preview.getByRole('button',{name:'Rendered',exact:true}).click();
 await preview.getByRole('heading',{name:'Delivery report',exact:true}).waitFor();
 await page.getByLabel('Language / 语言').selectOption('zh-CN');
 await preview.getByRole('button',{name:'原文',exact:true}).click();
 assert.equal(await preview.locator('pre').innerText(),source);
 assert.equal(await page.evaluate(()=>window.markdownXss),undefined);
 assert.deepEqual(errors,[]);
 console.log('PASS Markdown in main replies, team chat and output preview; literal user text, safe content, source toggle, bilingual labels and 390/768/1440 layouts');
} finally {
 await browser?.close();
 for(const finish of cleanup.reverse())await finish();
}

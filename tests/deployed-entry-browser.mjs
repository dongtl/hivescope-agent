// Read-only acceptance of the normal product address. Guard writes before navigation.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');
const url=process.env.HIVE_URL||'http://127.0.0.1:4367',folder=resolve(process.env.HIVE_CAPTURE_DIR||'data/qa/deployed-entry');await mkdir(folder,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});
const report={url,mode:'read-only-unified-product',passed:false,blockedWrites:0,checks:[],errors:[]};
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});page.setDefaultTimeout(7000);
 page.on('pageerror',e=>report.errors.push(e.message));await page.route('**/api/**',route=>{if(!['GET','HEAD'].includes(route.request().method())){report.blockedWrites++;return route.abort('blockedbyclient');}return route.continue();});
 const get=async path=>{const res=await fetch(url+path);assert.equal(res.status,200);return res.json();};
 const beforeRuns=await get('/api/runs'),beforeConversations=await get('/api/conversations');
 await page.goto(url+'/');await page.getByRole('textbox',{name:'给主助手发消息'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'工作记录',exact:true}).count(),1);assert.equal(await page.getByRole('button',{name:'新建运行',exact:true}).count(),0);assert.equal(await page.getByText('旧版运行记录',{exact:true}).count(),0);assert.equal(await page.getByLabel('上传资料').count(),1);report.checks.push('normal address opens chat with one work-history entry and no version or run-creation choice');
 for(const[width,height]of[[1440,1000],[390,844]]){await page.setViewportSize({width,height});const box=await page.getByRole('textbox',{name:'给主助手发消息'}).boundingBox();assert.ok(box.y>=0&&box.y+box.height<=height);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:join(folder,'chat-'+width+'.png'),animations:'disabled'});}report.checks.push('desktop and mobile composer stay inside the viewport');
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'工作记录',exact:true}).click();await page.getByRole('heading',{name:'工作记录',exact:true}).waitFor();
 const index=await get('/api/workspace/works');assert.ok(Array.isArray(index.works));assert.equal(index.works.filter(w=>w.kind==='run').length,beforeRuns.length);await page.screenshot({path:join(folder,'history.png'),animations:'disabled'});report.checks.push('unified work index preserves all existing run records');
 if(beforeRuns[0]){
  const run=beforeRuns[0];await page.getByLabel('搜索工作').fill(run.id);await page.getByRole('button',{name:'打开工作 '+run.name,exact:true}).click();await page.locator('[data-run-id="'+run.id+'"]').waitFor();
  assert.equal(await page.locator('.hs-sidebar').count(),1);assert.equal(await page.locator('.side-rail').count(),0);
  for(const name of ['协作现场','组沟通','任务清单','成员名册','协作请求','资料与成果','日志与诊断','协作回放'])assert.ok(await page.getByRole('tab',{name,exact:true}).isVisible());
  await page.getByRole('tab',{name:'日志与诊断',exact:true}).click();await page.getByLabel('搜索事件').waitFor();await page.screenshot({path:join(folder,'history-logs.png'),animations:'disabled'});
  await page.getByRole('tab',{name:'协作回放',exact:true}).click();await page.getByRole('heading',{name:'协作回放',exact:true}).waitFor();await page.screenshot({path:join(folder,'history-replay.png'),animations:'disabled'});
  for(const route of ['/?run='+encodeURIComponent(run.id)+'#replay=1','/?view=legacy&run='+encodeURIComponent(run.id)+'#replay=1']){await page.goto(url+route);await page.getByRole('heading',{name:'协作回放',exact:true}).waitFor();assert.equal(await page.locator('.hs-sidebar').count(),1);assert.equal(new URL(page.url()).searchParams.get('view'),null);assert.equal(new URL(page.url()).hash,'#replay=1');}
  report.checks.push('original records expose all inspection views in the sole shell and old replay links keep their cursor');
 }
 await page.goto(url+'/?view=legacy');await page.getByRole('heading',{name:'工作记录',exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.get('view'),'history');await page.getByRole('button',{name:'新对话',exact:true}).click();await page.getByRole('textbox',{name:'给主助手发消息'}).waitFor();assert.equal(new URL(page.url()).searchParams.has('run'),false);
 if(beforeConversations[0]){const c=beforeConversations[0],snapshot=await get('/api/conversations/'+c.id);await page.goto(url+'/?conversation='+encodeURIComponent(c.id));await page.getByRole('textbox',{name:'给主助手发消息'}).waitFor();await page.waitForFunction(count=>document.querySelectorAll('.hs-message').length===count,snapshot.messages.length);assert.equal(await page.locator('.hs-sidebar').count(),1);report.checks.push('existing conversation opens its persisted messages inside the same workbench');}
 const afterRuns=await get('/api/runs'),afterConversations=await get('/api/conversations');
 const records=items=>items.map(({id,status,createdAt})=>({id,status,createdAt})).sort((a,b)=>a.id.localeCompare(b.id));assert.deepEqual(records(afterRuns),records(beforeRuns));assert.deepEqual(afterConversations.map(c=>c.id).sort(),beforeConversations.map(c=>c.id).sort());
 assert.equal(report.blockedWrites,0);assert.deepEqual(report.errors,[]);report.recordCount=beforeRuns.length;report.passed=true;
}catch(e){report.failure=e.stack;process.exitCode=1;}finally{await browser.close();await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}

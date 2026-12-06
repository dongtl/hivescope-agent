import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {hiveSceneApp} from './helpers/hive-preview.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright'),f=await hiveSceneApp(),folder=resolve('data/qa/unified-hive-development/ui');await mkdir(folder,{recursive:true});let browser;const errors=[];
try{
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const page=await browser.newPage({viewport:{width:1440,height:960},locale:'en'});page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
 await page.goto(f.base+'/?conversation='+f.conversation.id+'&execution='+f.execution.id+'&lang=en');await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10000');
 assert.equal(await page.locator('.hu-progress dd').first().innerText(),'37');assert.ok(await page.locator('[data-agent-id]').count()<=80);assert.equal(await page.locator('[data-team-id]').count(),7);
 await page.screenshot({path:join(folder,'hive-wide.png'),animations:'disabled'});
 await page.getByLabel('Search teams or members',{exact:true}).fill('Member 1023');await page.locator('[data-agent-id="agent-1023"]').click();await page.getByRole('heading',{name:'Member 1023',exact:true}).waitFor();
 f.push('scope.shared',{fromTeamId:'team-1',toTeamId:'team-2'},true);await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10001');assert.equal(await page.getByRole('heading',{name:'Member 1023',exact:true}).count(),1);
 await page.getByLabel('Search teams or members',{exact:true}).fill('');await page.getByLabel('Replay position',{exact:true}).fill('1');await page.getByLabel('Replay position',{exact:true}).dispatchEvent('input');await page.waitForFunction(()=>document.querySelector('[data-view-seq]')?.getAttribute('data-view-seq')==='1');
 const head=f.push('fixture.next',{status:'recorded'},true);await page.waitForFunction(seq=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')===String(seq),head.seq);assert.equal(await page.locator('[data-view-seq]').getAttribute('data-view-seq'),'1');
 await page.getByRole('button',{name:'Return to live',exact:true}).first().click();await page.emulateMedia({reducedMotion:'reduce'});
 const gaps=await page.evaluate(()=>new Promise(resolve=>{let last=performance.now();const values=[];function frame(now){values.push(now-last);last=now;if(values.length<90)requestAnimationFrame(frame);else resolve(values.slice(1));}requestAnimationFrame(frame);}));
 for(const width of [1024,390]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:join(folder,'hive-'+width+'.png'),animations:'disabled'});}
 assert.deepEqual(errors,[]);assert.deepEqual(f.writes,[]);const report={fixture:'58 teams, 1024 identities, 37 observed provider requests, 10000+ events; simulated layout only, zero model calls',frameGapP95Ms:[...gaps].sort((a,b)=>a-b)[Math.ceil(gaps.length*.95)-1],errors,writes:f.writes};await writeFile(join(folder,'hive-layout-performance.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await browser?.close();await f.close();}

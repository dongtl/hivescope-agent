import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, join, sep } from 'node:path';
import os from 'node:os';
import { swarmFixture } from './fixtures/swarm-view.mjs';
const { chromium }=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');
const f=swarmFixture(), streams=new Set(), pages=[], writes=[];
const send=(res,data)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));};
const conversation={id:'fixture-conversation',title:'千成员性能验收（模拟数据）',executionIds:['fixture-execution']};
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/api/config')return send(res,{v2:{ready:true,model:'浏览器模拟数据'}});
 if(url.pathname==='/api/workspace/version')return send(res,{version:0});
 if(url.pathname==='/api/workspace/works')return send(res,{works:[{kind:'execution',id:'fixture-execution',conversationId:conversation.id,title:conversation.title,goal:conversation.title,status:'running',createdAt:1,updatedAt:1}]});
 if(url.pathname==='/api/conversations')return send(res,[conversation]);
 if(url.pathname==='/api/conversations/'+conversation.id)return send(res,{conversation,messages:[],attachments:[],questions:[],unresolvedEffects:[],headSeq:0,activity:'idle',capability:{ready:true,model:'浏览器模拟数据'}});
 if(url.pathname.endsWith('/stream')){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.flushHeaders();if(url.pathname.includes('/executions/')){streams.add(res);res.on('close',()=>streams.delete(res));}return;}
 if(url.pathname==='/api/executions/fixture-execution')return send(res,{...f.snapshot,headSeq:f.events.length});
 if(url.pathname.endsWith('/events')){const after=Number(url.searchParams.get('after')||0),limit=Number(url.searchParams.get('limit')||500);pages.push(limit);return send(res,{events:f.events.filter(e=>e.seq>after).slice(0,limit),headSeq:f.events.length});}
 if(req.method==='POST'){writes.push(url.pathname);return send(res,{result:{status:'registered'}});}
 const root=resolve('dist'),path=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));if(!path.startsWith(root+sep))throw Error('path');res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(path)]||'application/octet-stream'});res.end(await readFile(path));
 }catch{res.writeHead(404);res.end();}});
server.listen(0,'127.0.0.1');await once(server,'listening');let browser;
const folder=resolve('data/qa/v2-swarm');await mkdir(folder,{recursive:true});
try{
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});
 const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1,locale:'zh-CN'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port+'/?conversation=fixture-conversation');await page.getByRole('button',{name:'展开协作',exact:true}).click();
 await page.getByRole('button',{name:'放大蜂群视图'}).click({timeout:5000});await page.getByLabel('回放位置').waitFor();
 await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10000');
 assert.ok(await page.locator('[data-agent-id]').count()<=120);await page.getByText('1000', {exact:true}).first().waitFor();
 await page.getByLabel('回放位置').fill('9500');await page.getByLabel('回放位置').dispatchEvent('input');await page.getByRole('button',{name:'播放回放'}).click();
 const frameGaps=await page.evaluate(()=>new Promise(resolveFrames=>{let last=performance.now();const gaps=[];function tick(now){gaps.push(now-last);last=now;if(gaps.length<120)requestAnimationFrame(tick);else resolveFrames(gaps.slice(1));}requestAnimationFrame(tick);}));
 const pause=page.getByRole('button',{name:'暂停回放'});if(await pause.count())await pause.click();
 const seeks=[];for(const cursor of [1,55,800,1999,4999,7500,9999,3300,0,9990,6123,500,8456,1500,3200,9700,4400,6100,2000,9000]){const elapsed=await page.evaluate(async cursor=>{const input=document.querySelector('[aria-label="回放位置"]');const start=performance.now();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(cursor));input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-start;},cursor);seeks.push(elapsed);}
 await page.getByLabel('回放位置').fill('1');await page.getByLabel('回放位置').dispatchEvent('input');await page.waitForFunction(()=>document.querySelector('[data-view-seq]')?.getAttribute('data-view-seq')==='1');assert.equal(await page.locator('[data-agent-id]').count(),0,'future members must not appear at event1');
 f.push('fixture.missed',[]);
 const next=f.push('agent.created',[{kind:'agent',id:'late-agent',body:{id:'late-agent',teamId:'team-2',name:'后来加入的成员',status:'idle',role:'worker'}}]);for(const res of streams)res.write('id: '+next.seq+'\ndata: '+JSON.stringify(next)+'\n\n');
 await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10002');assert.equal(await page.locator('[data-view-seq]').getAttribute('data-view-seq'),'1');assert.equal(await page.locator('[data-agent-id="late-agent"]').count(),0);
 for(const res of streams)res.end();f.push('fixture.offline',[]);
 await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10003');assert.equal(await page.locator('[data-view-seq]').getAttribute('data-view-seq'),'1');
 await page.getByRole('button',{name:'回到现场',exact:true}).first().click();await page.getByLabel('定位异常成员').click();await page.getByRole('heading',{name:'成员 1000',exact:true}).waitFor();
 await page.getByRole('button',{name:'事件记录',exact:true}).click();assert.ok(await page.locator('[data-timeline-row]').count()<=140);
 await page.emulateMedia({reducedMotion:'reduce'});await page.getByRole('button',{name:'团队与成员',exact:true}).click();await page.getByRole('heading',{name:'成员名册',exact:true}).waitFor();assert.ok(await page.locator('[data-member-row]').count()<=40);await page.getByRole('tab',{name:'协作现场',exact:true}).click();assert.ok(await page.getByLabel('定位异常成员').isEnabled());await page.screenshot({path:join(folder,'swarm-1440.png'),animations:'disabled',fullPage:true});
 await page.getByLabel('回放位置').fill('500');await page.getByLabel('回放位置').dispatchEvent('input');await page.reload();await page.getByRole('heading',{name:'协作现场',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('[data-view-seq]')?.getAttribute('data-view-seq')==='500');
 assert.deepEqual(errors,[]);assert.ok(pages.every(n=>n<=500));assert.equal(writes.length,0);
 const p95=values=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];const report={fixture:'1000 logical agents / 10000 events; no real model',browser:browser.version(),os:os.platform()+' '+os.release(),cpus:os.cpus()[0]?.model,viewport:'1440×1000 DPR1; no CPU throttling',seekP95Ms:p95(seeks),frameGapP95Ms:p95(frameGaps),seekSamples:seeks,frameSamples:frameGaps.length,targets:{seekMs:250,frameMs:32}};await writeFile(join(folder,'performance.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));assert.ok(report.seekP95Ms<=250);assert.ok(report.frameGapP95Ms<=32);
}finally{await browser?.close();for(const res of streams)res.end();server.closeAllConnections();await new Promise(r=>server.close(r));}

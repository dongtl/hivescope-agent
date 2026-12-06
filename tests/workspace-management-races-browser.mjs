import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {conversationApp} from './helpers/conversation-app.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const cleanup=[],f=await conversationApp({after:fn=>cleanup.push(fn)}),folder='data/qa/workspace-management-validation';await mkdir(folder,{recursive:true});
const report={passed:false,checks:[],errors:[]};let browser;
try{
 const id=(await f.create()).conversation.id;await f.service.sendMessage(id,{clientId:'external-delete-source',text:'persisted original message'});await f.service.whenIdle(id);
 const old=f.app.swarm.create({mode:'local',count:1,capacity:2});f.app.swarm.control(old,'pause');
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const a=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'}),b=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});for(const p of[a,b]){p.setDefaultTimeout(5000);p.on('pageerror',e=>report.errors.push(e.message));}
 await a.goto(f.base+'/?conversation='+id);await a.getByLabel('给主助手发消息').fill('draft survives deletion in the other window');await b.goto(f.base+'/');
 const title=f.service.snapshot(id).conversation.title;if(!process.env.HIVE_RACE_INDEX_ONLY){await b.getByRole('button',{name:'管理对话 '+title,exact:true}).click();await b.getByRole('menuitem',{name:'删除对话',exact:true}).click();await b.getByRole('button',{name:'移到回收站',exact:true}).click();
 await a.getByText('这段对话已移到回收站',{exact:true}).waitFor();assert.equal(await a.locator('.hs-message').count(),0);assert.equal(await a.getByLabel('给主助手发消息').inputValue(),'draft survives deletion in the other window');assert.equal(await a.getByRole('button',{name:'发送消息',exact:true}).isDisabled(),true);
 await a.getByRole('button',{name:'回收站',exact:true}).click();await a.getByRole('button',{name:'恢复对话 '+title,exact:true}).click();await a.getByRole('button',{name:title,exact:true}).click();assert.equal(await a.getByLabel('给主助手发消息').inputValue(),'draft survives deletion in the other window');report.checks.push('another window observes deletion, clears old content, disables sending and keeps a recoverable draft through restore');}
 await b.getByRole('button',{name:'工作记录',exact:true}).click();await b.getByRole('button',{name:'打开工作 '+old.name,exact:true}).waitFor();
 const captured=(await f.request('/api/workspace/works')).data,entered=deferred(),release=deferred();let intercept=true;
 await b.route('**/api/workspace/works',async route=>{if(intercept){intercept=false;entered.resolve();await release.promise;await route.fulfill({json:captured});}else await route.continue();});
 await b.getByRole('button',{name:'工作记录',exact:true}).click();await entered.promise;
 await b.getByRole('button',{name:'管理工作记录 '+old.name,exact:true}).click();await b.getByRole('menuitem',{name:'删除工作记录',exact:true}).click();const response=b.waitForResponse(r=>r.url().endsWith('/'+old.id+'/delete'));await b.getByRole('button',{name:'移到回收站',exact:true}).click();await response;release.resolve();
 await b.getByRole('dialog').waitFor({state:'detached'});await b.getByRole('button',{name:'打开工作 '+old.name,exact:true}).waitFor({state:'detached',timeout:1500});report.checks.push('an index captured before delete cannot overwrite the mandatory post-commit refresh');
 assert.deepEqual(report.errors,[]);report.passed=true;
}catch(e){report.failure=e.stack;process.exitCode=1;}finally{await browser?.close();for(const fn of cleanup.reverse())await fn();await writeFile(folder+'/races-browser-'+new Date().toISOString().replaceAll(':','-')+'.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));}

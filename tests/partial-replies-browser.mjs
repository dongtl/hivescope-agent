import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {projectApp} from './helpers/project-app.mjs';
import {createChatWork,settleChat} from '../server/core/team-chat.mjs';
import {clickWorkTab} from './helpers/work-tabs.mjs';
const cleanup=[],f=await projectApp({after:fn=>cleanup.push(fn)}),actor={kind:'human',id:'local-user',scopeId:'partial-replies-fixture'};let browser;
try{
 await f.runtime.executor.close();const conversationId=(await f.create()).conversation.id;
 const executionId=(await f.runtime.command({commandId:'partial-work',actor,kind:'execution.start',payload:{conversationId,goal:'Partial recipients',inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;
 const team=f.runtime.read(executionId).teams[0],extra='partial-peer';f.runtime.update(executionId,{kind:'fixture.member'},s=>{const a=s.agents.find(x=>x.id===team.leadId);a.name='Alice';s.agents.push({...a,id:extra,name:'Bob',activationId:'partial-bob',status:'idle'});});
 const messageId=(await f.runtime.command({commandId:'partial-source',actor,kind:'team.message',payload:{executionId,teamId:team.id,channel:'team',text:'Both members should reply',replyRequested:true,recipientIds:[team.leadId,extra]}})).result.messageId;
 f.runtime.update(executionId,{kind:'team.chat_scheduled'},(s,emit)=>createChatWork(s,emit,Date.now()));
 const tasks=f.runtime.read(executionId).tasks.filter(t=>t.chatMessageId===messageId),first=tasks[0],second=tasks[1];
 const fence=f.runtime.leaseTask({executionId,taskId:first.id,agentId:first.preferredAgentId});f.runtime.update(executionId,{kind:'fixture.partial_reply'},(s,emit)=>{settleChat(s,f.runtime.assertFence(s,fence),'Alice has replied',emit,Date.now());const t=s.tasks.find(x=>x.id===second.id);t.status='blocked';t.reason='NATIVE_TURN_FAILED';t.nativeStopConfirmed=true;});
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const page=await browser.newPage({viewport:{width:1440,height:960},locale:'en'});page.setDefaultTimeout(5000);
 await page.goto(f.base+'/?conversation='+conversationId+'&execution='+executionId+'&panel=chat&lang=en');await clickWorkTab(page,{name:'Team chat',exact:true});await page.getByLabel('Communication channel',{exact:true}).selectOption(team.id);
 let source=page.locator('[data-group-message="'+messageId+'"]');await source.getByRole('status').waitFor();assert.match(await source.innerText(),/Bob/);await source.getByRole('button',{name:'Retry team reply',exact:true}).waitFor();await source.getByRole('button',{name:'Cancel team reply',exact:true}).waitFor();
 await source.getByRole('button',{name:'Retry team reply',exact:true}).click();await page.waitForFunction(id=>document.querySelector('[data-group-message="'+id+'"] .hs-reply-state')?.textContent.includes('Awaiting team reply'),messageId);assert.equal(f.runtime.read(executionId).tasks.find(t=>t.id===first.id).taskVersion,first.taskVersion);assert.equal(f.runtime.read(executionId).tasks.find(t=>t.id===second.id).taskVersion,second.taskVersion+1);
 f.runtime.update(executionId,{kind:'fixture.running_reply'},s=>{s.tasks.find(x=>x.id===second.id).status='running';});await page.reload();await page.getByLabel('Communication channel',{exact:true}).selectOption(team.id);source=page.locator('[data-group-message="'+messageId+'"]');await source.getByRole('button',{name:'Cancel team reply',exact:true}).waitFor();assert.match(await source.getByRole('status').innerText(),/Team is replying/);assert.match(await source.getByRole('button',{name:'Cancel team reply',exact:true}).innerText(),/Stop this reply/);
 await page.getByLabel('Language / 语言').selectOption('zh-CN');await source.getByRole('status').getByText('团队正在回复',{exact:false}).waitFor();
 f.runtime.update(executionId,{kind:'fixture.all_replied'},s=>{s.tasks.find(x=>x.id===second.id).status='done';s.messages.find(m=>m.id===messageId).replyHandled=true;});await page.reload();await page.getByLabel('Communication channel',{exact:true}).selectOption(team.id);source=page.locator('[data-group-message="'+messageId+'"]');assert.equal(await source.getByRole('status').count(),0);assert.equal(await source.getByRole('button',{name:'Cancel team reply',exact:true}).count(),0);
 console.log('PASS partial addressed replies preserve unfinished member state, actual retry, stop, bilingual display and final completion');
}finally{await browser?.close();for(const fn of cleanup.reverse())await fn();}


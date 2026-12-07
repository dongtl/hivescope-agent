import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {conversationApp} from './helpers/conversation-app.mjs';
const cleanup=[],errors=[];let browser,turns=0;
const f=await conversationApp({after:fn=>cleanup.push(fn)},{respond:async({invoke})=>{if(++turns===1)return 'Finished without registration';await invoke('hive.startExecution',{goal:'Actually registered on retry',attachmentIds:[],acceptance:{kind:'draft'}},'retry-real-registration');return 'Delivered';}});
try{
 await f.runtime.executor.close();const id=(await f.create()).conversation.id,input={clientId:'typed-work-browser-retry',text:'Run the requested swarm work',attachmentIds:[],locale:'en',workIntent:{schemaVersion:1,kind:'work',action:'start'}};
 await f.service.sendMessage(id,input);await f.service.whenIdle(id);assert.equal(f.service.snapshot(id).messages[0].routingReceipt.state,'not_registered');
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const page=await browser.newPage({viewport:{width:1100,height:850}});page.on('pageerror',e=>errors.push(e.message));await page.goto(f.base+'/?conversation='+id+'&lang=en');
 const draft=page.getByRole('textbox',{name:'Message the main assistant'});await draft.fill('Keep my newer draft');
 const response=page.waitForResponse(r=>r.url().endsWith('/messages')&&r.request().method()==='POST');await page.getByRole('button',{name:'Retry this message',exact:true}).click();const res=await response;assert.equal(res.status(),202,await res.text());const body=res.request().postDataJSON();assert.deepEqual(body.workIntent,input.workIntent);assert.equal(body.clientId,input.clientId);assert.equal(body.locale,'en');await f.service.whenIdle(id);
 await page.waitForFunction(()=>!document.querySelector('[aria-label="Retry this message"]'));const s=f.service.snapshot(id),m=s.messages.find(m=>m.role==='user');assert.equal(m.routingReceipt.state,'registered');assert.equal(m.attempts,2);assert.equal(s.conversation.executionIds.length,1);assert.equal(s.messages.some(m=>m.workDelivery),false);assert.equal(await draft.inputValue(),'Keep my newer draft');assert.deepEqual(errors,[]);console.log('PASS typed work retry preserves original intent/id/locale and newer composer draft; actual registration is not delivery');
}finally{await browser?.close();for(const fn of cleanup.reverse())await fn();}

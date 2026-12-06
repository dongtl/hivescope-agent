import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {hiveSceneApp} from './helpers/hive-preview.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright'),f=await hiveSceneApp(),folder=resolve('data/qa/unified-hive-development/ui/responsive');await mkdir(folder,{recursive:true});let browser;const errors=[];
for(let i=0;i<42;i++)f.messages.push({id:'chat-'+i,role:i%2?'assistant':'user',text:'Recorded original conversation '+i+'\n'+'A long paragraph for independent scrolling. '.repeat(7),createdAt:Date.now()+i});
try{
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});const page=await browser.newPage({viewport:{width:1440,height:960},locale:'en',reducedMotion:'reduce'});page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));await page.goto(f.base+'/?conversation='+f.conversation.id+'&execution='+f.execution.id+'&lang=en');await page.waitForFunction(()=>document.querySelector('[data-live-head]')?.getAttribute('data-live-head')==='10000');
 const input=page.getByLabel('Message the main assistant',{exact:true});await input.fill('Draft survives every layout');const separator=page.getByRole('separator',{name:'Resize collaboration panel',exact:true}),before=Number(await separator.getAttribute('aria-valuenow'));await separator.focus();await page.keyboard.press('ArrowLeft');assert.ok(Number(await separator.getAttribute('aria-valuenow'))>before);
 await page.locator('.hs-messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});f.messages.push({id:'chat-new',role:'assistant',text:'New result arrives without stealing the reading position',createdAt:Date.now()});f.push('fixture.new_chat_message',{},true);await page.getByText('New result arrives without stealing the reading position',{exact:true}).waitFor();assert.ok(await page.locator('.hs-messages').evaluate(el=>el.scrollTop)<20,'incoming messages must preserve a reader above the bottom');await page.getByRole('button',{name:'Scroll to latest messages',exact:true}).click();assert.ok(await page.locator('.hs-messages').evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)<50);
 for(const lang of ['en','zh-CN']){
  await page.getByLabel('Language / 语言').selectOption(lang);
  for(const [width,height] of [[1440,960],[1024,768],[390,740],[1024,600]]){
   await page.setViewportSize({width,height});await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);if(width===1024)assert.equal(await page.locator('.hs-conversation').isVisible(),false,'compact workbench must have one dominant reading surface');
   const bounds=await page.locator('.hu-work-toolbar').boundingBox();assert.ok(bounds.height<=78);assert.ok(await page.locator('.hu-team-name').first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize)*el.getScreenCTM().a)>=10,'team names must remain readable in the actual container');assert.ok(await page.locator('.hp-process .hs-timeline').isVisible(),'replay controls remain available on compact screens');await page.screenshot({path:join(folder,lang+'-'+width+'-'+height+'.png'),animations:'disabled'});
  }
 }
 await page.setViewportSize({width:1440,height:960});await page.getByLabel('Language / 语言').selectOption('en');assert.equal(await input.inputValue(),'Draft survives every layout');assert.deepEqual(errors,[]);assert.deepEqual(f.writes,[]);console.log('PASS bilingual responsive surfaces, keyboard resizing, readable compact hive and independent incoming-message scroll');
}finally{await browser?.close();await f.close();}

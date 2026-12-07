import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {conversationApp} from './helpers/conversation-app.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.HIVE_PLAYWRIGHT||'playwright');
const cleanup=[],errors=[];
const f=await conversationApp({after:fn=>cleanup.push(fn)},{respond:async({value,invoke})=>{
 if(value.message.text==='write'){await invoke('file.write',{path:'candidate/review.txt',content:'checked write'},'write-for-review');return 'Written';}
 return 'Conversation recovered without repeating the write.';
}});
const id=(await f.create()).conversation.id;
f.repository.db.exec("CREATE TRIGGER lose_browser_write BEFORE UPDATE ON core_entities WHEN NEW.kind='conversationToolReceipt' AND json_extract(NEW.body,'$.receipt.state')='succeeded' BEGIN SELECT RAISE(ABORT,'injected browser receipt failure'); END;");
try{await f.service.sendMessage(id,{clientId:'browser-lost-write',text:'write'});await f.service.whenIdle(id);}
finally{f.repository.db.exec('DROP TRIGGER lose_browser_write');}
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.HIVE_BROWSER?{executablePath:process.env.HIVE_BROWSER}:{})});
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'en'});page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
 await page.goto(f.base+'/?conversation='+id+'&lang=en');
 const review=page.locator('.hs-native-effects');
 await review.getByRole('heading',{name:'Unconfirmed operations',exact:true}).waitFor();
 await review.getByText('candidate/review.txt',{exact:false}).waitFor();
 assert.equal(await review.getByRole('button',{name:'Record verified results',exact:true}).isDisabled(),true);
 await page.getByLabel('Language / 语言').selectOption('zh-CN');await review.getByRole('heading',{name:'待核实的操作',exact:true}).waitFor();
 await page.setViewportSize({width:390,height:1000});
 const width=await review.evaluate(el=>({client:el.clientWidth,scroll:el.scrollWidth}));assert.ok(width.scroll<=width.client+1,JSON.stringify(width));
 await page.getByLabel('Language / 语言').selectOption('en');
 await review.getByLabel('Verified result',{exact:true}).selectOption('succeeded');
 await review.getByLabel('Evidence from actual files or logs',{exact:true}).fill('Compared candidate/review.txt and the original write log.');
 await review.getByRole('button',{name:'Record verified results',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.hs-native-effects'));
 await page.getByRole('textbox',{name:'Message the main assistant',exact:true}).fill('continue');
 await page.getByRole('button',{name:'Send message',exact:true}).click();
 await page.getByText('Conversation recovered without repeating the write.',{exact:true}).waitFor();
 const state=f.service.persistence.load(id);assert.equal(state.toolReceipts.filter(row=>row.receipt.tool==='file.write').length,1);
 assert.equal(state.toolReceipts[0].receipt.reconciliationProof,'human-reviewed-mcp-effect');
 assert.deepEqual(errors,[]);console.log('PASS actual MCP write uncertainty is reviewable, evidence-gated and bilingual on desktop/mobile; chat resumes without replay');
}finally{await browser?.close();for(const finish of cleanup.reverse())await finish();}

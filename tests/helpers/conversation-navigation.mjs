import assert from 'node:assert/strict';
export async function navigationChecks(page,f){
 await page.setViewportSize({width:1440,height:1000});await page.goto(f.base);
 let entered,release;const blocked=new Promise(r=>{entered=r;}),barrier=new Promise(r=>{release=r;});
 await page.route('**/api/conversations/*/messages',async route=>{entered();await barrier;await route.continue();},{times:1});
 await page.getByRole('textbox',{name:'给主助手发消息'}).fill('发给原对话的消息');await page.getByRole('button',{name:'发送消息',exact:true}).click();await blocked;
 const original=new URL(page.url()).searchParams.get('conversation');
 await page.getByRole('button',{name:'新对话',exact:true}).first().click();await page.getByRole('textbox',{name:'给主助手发消息'}).fill('新对话的草稿不能被原请求清空');
 const responded=page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname.endsWith('/messages'));release();await responded;await f.service.whenIdle(original);await page.waitForTimeout(150);
 assert.equal(await page.getByRole('textbox',{name:'给主助手发消息'}).inputValue(),'新对话的草稿不能被原请求清空');assert.equal(new URL(page.url()).searchParams.get('conversation'),null);
 let uploadEntered,uploadRelease;const uploadBlocked=new Promise(r=>{uploadEntered=r;}),uploadBarrier=new Promise(r=>{uploadRelease=r;});const queued=[];
 const observed=request=>{if(request.headers()['x-file-name']==='queued-after-switch.txt')queued.push(request.url());};page.on('request',observed);
 await page.route('**/api/conversations/*/attachments?*',async route=>{if(route.request().headers()['x-file-name']==='held-before-switch.txt'){uploadEntered();await uploadBarrier;await route.abort().catch(()=>{});}else await route.continue();});
 await page.getByLabel('上传资料').setInputFiles([{name:'held-before-switch.txt',mimeType:'text/plain',buffer:Buffer.from('first private file')},{name:'queued-after-switch.txt',mimeType:'text/plain',buffer:Buffer.from('second private file')}]);await uploadBlocked;
 const uploadConversation=new URL(page.url()).searchParams.get('conversation');await page.getByRole('button',{name:'新对话',exact:true}).first().click();uploadRelease();await page.waitForTimeout(250);
 assert.equal(queued.length,0,'queued files must not upload into a newly selected conversation');assert.equal(new URL(page.url()).searchParams.get('conversation'),null);
 await page.goBack();await page.waitForURL(url=>url.searchParams.get('conversation')===uploadConversation);await page.goForward();await page.waitForURL(url=>!url.searchParams.has('conversation'));
 page.off('request',observed);await page.unroute('**/api/conversations/*/attachments?*');
}

import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {conversationApp} from './helpers/conversation-app.mjs';
import {createChatWork} from '../server/core/team-chat.mjs';
import {createApp} from '../server/main.mjs';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const command=(f,kind,payload)=>f.runtime.command({commandId:crypto.randomUUID(),actor:{kind:'human',id:'local-user',scopeId:'management-race'},kind,payload});
const manage=(f,kind,id,action,body={})=>f.request(`/api/workspace/items/${kind}/${id}/${action}`,{clientId:crypto.randomUUID(),...body});
async function paused(f,id){const e=(await command(f,'execution.start',{conversationId:id,goal:'verify deletion ordering',inputs:[],acceptance:{verifierId:'human'}})).result.executionId;await command(f,'control.pause',{executionId:e,target:{kind:'execution',id:e}});await Promise.all(f.runtime.pendingControls||[]);return e;}
async function oldPaused(f){const old=f.app.swarm.create({mode:'local',count:1,capacity:2});f.app.swarm.control(old,'pause');await Promise.all([...f.app.swarm.stoppingWorkers?.values()||[]].map(h=>h.stopped));return old;}

test('pending and ready team replies prevent deleting a paused work or its conversation',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const id=(await f.create()).conversation.id,e=await paused(f,id);
 await command(f,'team.message',{executionId:e,teamId:f.runtime.read(e).teams[0].id,text:'reply after capacity returns',replyRequested:true});
 assert.equal((await manage(f,'execution',e,'delete')).res.status,409);assert.equal((await manage(f,'conversation',id,'delete')).res.status,409);
 f.runtime.update(e,{kind:'fixture.chat_ready'},(s,emit)=>createChatWork(s,emit,Date.now()));
 assert.equal(f.runtime.read(e).tasks.at(-1).status,'ready');assert.equal((await manage(f,'execution',e,'delete')).res.status,409);
});
test('a persisted bound message and direct late commits cannot target a deleted work',async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const id=(await f.create()).conversation.id,e=await paused(f,id);
 await f.service.sendMessage(id,{clientId:'bound-message-race',text:'continue this work'});await f.service.whenIdle(id);const messageId=f.service.snapshot(id).messages[0].id;
 f.service.persistence.mutate(id,'fixture.bound',s=>{s.messages.find(m=>m.id===messageId).boundExecutionId=e;});
 assert.equal((await manage(f,'execution',e,'delete')).res.status,200);
 assert.throws(()=>f.service.target({conversationId:id,messageId},{}),e=>['SCOPE_DENIED','RECORD_NOT_FOUND'].includes(e.code));
 await assert.rejects(command(f,'control.resume',{executionId:e,target:{kind:'execution',id:e}}),e=>e.code==='RECORD_NOT_FOUND');
 assert.throws(()=>f.runtime.update(e,{kind:'fixture.late_review'},s=>{s.execution.status='running';}),e=>e.code==='RECORD_NOT_FOUND');
 assert.equal(f.runtime.read(e).execution.status,'paused');
});
for(const kind of ['execution','run'])test(`${kind} control body finishing after deletion cannot resume hidden work`,async t=>{
 const f=await conversationApp(t);await f.runtime.executor.close();const id=(await f.create()).conversation.id,item=kind==='execution'?await paused(f,id):await oldPaused(f),recordId=kind==='execution'?item:item.id;
 const entered=deferred(),workspace=f.app.coordinator.workspace,original=workspace.isDeleted.bind(workspace);workspace.isDeleted=(k,i)=>{const result=original(k,i);if(k===kind&&i===recordId)entered.resolve();return result;};
 const payload=JSON.stringify(kind==='execution'?{clientId:crypto.randomUUID(),action:'resume'}:{op:'resume'}),path=kind==='execution'?'/api/executions/':'/api/runs/';
 const response=new Promise((resolve,reject)=>{const req=http.request(f.base+path+recordId+'/control',{method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(payload)}},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));});req.on('error',reject);req.write(payload.slice(0,8));entered.promise.then(async()=>{try{assert.equal((await manage(f,kind,recordId,'delete')).res.status,200);req.end(payload.slice(8));}catch(e){req.destroy();reject(e);}});});
 assert.equal(await response,404);assert.equal(kind==='execution'?f.runtime.read(recordId).execution.status:item.status,'paused');
});
test('legacy process stops block deletion until exit evidence, even after the active map is empty',async t=>{
 const f=await conversationApp(t),old=await oldPaused(f),bee=old.bees[0],child=new EventEmitter();Object.assign(child,{pid:undefined,exitCode:null,signalCode:null,connected:false,kill(){return true;}});
 const handle={run:old,bee,child,abort:new AbortController(),helperPid:0};f.app.swarm.workers.set(old.id+bee.id,handle);f.app.swarm.stopChild(old,bee);
 assert.equal(f.app.swarm.workers.size,0);assert.equal((await manage(f,'run',old.id,'delete')).res.status,409);
 child.exitCode=0;child.emit('exit',0,null);child.emit('close',0,null);assert.equal((await manage(f,'run',old.id,'delete')).res.status,200);
});
test('restore retries are bound to a deletion generation and cannot undo a later delete',async t=>{
 const f=await conversationApp(t),old=await oldPaused(f),first=await manage(f,'run',old.id,'delete');assert.ok(first.data.deletionId);
 const request={clientId:'stable-restore-operation',deletionId:first.data.deletionId};assert.equal((await manage(f,'run',old.id,'restore',request)).res.status,200);
 const second=await manage(f,'run',old.id,'delete');assert.notEqual(first.data.deletionId,second.data.deletionId);
 assert.equal((await manage(f,'run',old.id,'restore',request)).res.status,200);assert.equal((await f.request('/api/runs/'+old.id)).res.status,404);
 assert.equal((await manage(f,'run',old.id,'restore',{deletionId:first.data.deletionId})).res.status,409);
 assert.equal((await manage(f,'run',old.id,'restore',{deletionId:second.data.deletionId})).res.status,200);
 assert.ok((await f.request('/api/workspace/version')).data.version>=4);
});
test('an unconfirmed legacy stop stays protected across a coordinator restart',async t=>{
 const f=await conversationApp(t),old=await oldPaused(f),bee=old.bees[0],child=new EventEmitter();Object.assign(child,{pid:undefined,exitCode:null,signalCode:null,connected:false,kill(){return false;}});
 f.app.swarm.workers.set(old.id+bee.id,{run:old,bee,child,abort:new AbortController(),helperPid:0});f.app.swarm.stopChild(old,bee);await f.app.close();
 const reopened=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{capability:()=>({ready:false,model:'fixture'})}});
 try{await reopened.ready;assert.equal(reopened.swarm.hasStopping(old.id),true);assert.throws(()=>reopened.coordinator.workspace.manage('run',old.id,'delete',{clientId:crypto.randomUUID()}),e=>e.code==='RECORD_BUSY');}finally{await reopened.close();}
});

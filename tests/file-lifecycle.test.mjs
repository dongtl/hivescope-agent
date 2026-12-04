import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {conversationApp} from './helpers/conversation-app.mjs';
import {FilePolicy} from '../server/files/policy.mjs';
import {FileTransfers} from '../server/files/transfers.mjs';
test('queued IO has a bounded total wait and HTTP upload lifetime covers the file budget',async t=>{
 const f=await conversationApp(t),policy=new FilePolicy(f.dataDir,{overrides:{operationTimeoutMs:50,stallTimeoutMs:1000,maxTransfers:1,minFreeBytes:0}}),transfers=new FileTransfers({dataDir:f.dataDir,policy}),first=await transfers.begin({bytes:1});const pending=transfers.begin({bytes:1}).then(value=>({value}),error=>({error}));
 try{const result=await Promise.race([pending,delay(200).then(()=>({stuck:true}))]);assert.equal(result.stuck,undefined);assert.equal(result.error.code,'FILE_IO_TIMEOUT');assert.ok(f.app.server.requestTimeout>=f.app.coordinator.filePolicy.policy.operationTimeoutMs);}
 finally{first.release();const result=await pending;result.value?.release();await transfers.close();}
});
test('aborting after upload bytes but before registration cancels saving and retry remains idempotent',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,blobs=f.service.attachments.blobs,original=blobs.adoptTemp.bind(blobs);let enter,release,block=true;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);blobs.adoptTemp=async(...args)=>{if(block){enter();await wait;}return original(...args);};
 const controller=new AbortController(),pending=fetch(f.base+'/api/conversations/'+id+'/attachments?clientId=cancel-save',{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':'saved.txt'},body:'original',signal:controller.signal}).catch(error=>error);
 await entered;controller.abort();await pending;await delay(30);release();for(let n=0;n<100&&f.service.attachments.operations.size;n++)await delay(10);assert.equal(f.service.snapshot(id).attachments.length,0);assert.equal((await f.app.coordinator.fileTransfers.stats()).reservedBytes,0);
 block=false;const retry=await fetch(f.base+'/api/conversations/'+id+'/attachments?clientId=cancel-save',{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':'saved.txt'},body:'original'});assert.equal(retry.status,201);await retry.json();assert.equal(f.service.snapshot(id).attachments.length,1);
});

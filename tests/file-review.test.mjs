import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {mkdir,writeFile,readdir,access,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {startFixture} from './helpers/core-runtime.mjs';
import {createToolHost} from '../server/tools/host.mjs';
import {ArtifactStore} from '../server/artifacts/store.mjs';
import {attachArtifacts} from '../server/artifacts/verify.mjs';
import {VerifierRegistry} from '../server/verifiers/registry.mjs';
import {FilePolicy} from '../server/files/policy.mjs';
import {FileTransfers} from '../server/files/transfers.mjs';
import {materialReader} from '../server/files/sources.mjs';
import {recoverFileStaging} from '../server/files/write.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
import http from 'node:http';
test('disk probe cannot double sell bytes consumed while its free-space sample is pending',async t=>{
 const f=await toolWorkspace(t),policy=new FilePolicy(f.root,{overrides:{minFreeBytes:10}});let pause=false,enter,answer;const entered=new Promise(r=>enter=r),io=new FileTransfers({dataDir:f.root,policy,diskProbe:()=>pause?new Promise(r=>{answer=r;enter();}):100}),first=await io.begin({bytes:60});pause=true;const pending=io.begin({bytes:80}).then(lease=>({lease}),error=>({error}));await entered;first.progress(60);answer(100);const result=await pending;
 try{assert.equal(result.error?.code,'FILE_STORAGE_FULL');}finally{result.lease?.release();first.release();await io.close();}
});
test('candidate quota is enforced on actual imported bytes even if a concurrent write replaces the file',async t=>{
 const f=await startFixture(t),policy=new FilePolicy(f.dataDir,{overrides:{maxCandidateBytes:16}}),blobs=new ArtifactStore(f.dataDir,{policy}),file=join(f.dataDir,'changing.txt');await writeFile(file,'12345678');const original=blobs.importFile.bind(blobs);blobs.importFile=async(path,options)=>{await writeFile(file,'x'.repeat(32));return original(path,options);};attachArtifacts(f.runtime,{dataDir:f.dataDir,blobs,verifiers:new VerifierRegistry()});const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:f.runtime.read(f.executionId).tasks[0].id,agentId:f.queen.id});await assert.rejects(f.runtime.stageCandidate({fence,files:[{path:'out.txt',filePath:file}]}),{code:'ARTIFACT_LIMIT'});assert.equal(f.runtime.read(f.executionId).candidates.length,0);
});
test('paused blob consumption is destroyed by stall/close instead of retaining a read slot',async t=>{
 const f=await toolWorkspace(t),policy=new FilePolicy(f.root,{overrides:{stallTimeoutMs:5000}}),io=new FileTransfers({dataDir:f.root,policy}),blobs=new ArtifactStore(f.root,{policy,transfers:io}),blob=await blobs.put(Buffer.alloc(4*1024**2,65));
 // The 50ms stall belongs to the intentionally paused read, not fixture creation.
 policy.overrides.stallTimeoutMs=50;policy.refresh();
 for(const closing of [false,true]){const reader=await blobs.openStream(blob.digest);reader.on('error',()=>{});const closed=new Promise(r=>reader.once('close',r));reader.read(1);await delay(15);if(closing){const stop=io.close();const state=await Promise.race([stop.then(()=>true),delay(200).then(()=>false)]);if(!state)reader.destroy();await stop;assert.equal(state,true);}else{await delay(110);const wasDestroyed=reader.destroyed;reader.destroy();await closed;assert.equal(wasDestroyed,true);}assert.equal((await io.stats()).activeReads,0);}
});
test('virtual copy preserves the current write lease signal as well as the original request signal',async()=>{
 let captured;const original=new AbortController(),writer=new AbortController(),reader=materialReader({verify:async()=>({size:1}),openStream:(_hash,options)=>{captured=options.signal;return Readable.from(['a']);}},[{path:'source/input',name:'input',digest:'hash'}]),descriptor=await reader.openVirtualFile('source/input',{signal:original.signal});await descriptor.open({signal:writer.signal});writer.abort();assert.equal(captured.aborted,true);
});
test('incomplete large writes are outside the candidate namespace until atomic rename',async t=>{
 const f=await toolWorkspace(t);let enter,release;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);f.grant.openVirtualFile=async()=>({size:6,open:()=>Readable.from((async function*(){yield Buffer.from('abc');enter();await wait;yield Buffer.from('def');})())});const host=createToolHost({scopeRepository:new Map([[f.grant.id,f.grant]]),receipts:new Map()}),pending=host.invoke({scopeId:f.grant.id,activationId:f.grant.activationId,requestId:'r',callId:'copy',tool:'file.write',args:{path:'candidate/final.txt',sourceParts:[{path:'source/slow'}]}});await entered;
 try{assert.deepEqual(await readdir(f.grant.writeRoot),[]);}finally{release();await pending;}assert.deepEqual(await readdir(f.grant.writeRoot),['final.txt']);
});
test('service shutdown ends an actual paused HTTP download and releases its read admission',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,chunk=Buffer.alloc(65536,65),file=await f.service.uploadAttachment(id,{clientId:'paused-download',name:'paused.bin',size:32*1024**2,stream:Readable.from((async function*(){for(let n=0;n<512;n++)yield chunk;})())});let response;
 const request=http.get(f.base+'/api/conversations/'+id+'/attachments/'+file.id,res=>{response=res;res.on('error',()=>{});res.pause();});request.on('error',()=>{});for(let n=0;n<100&&(!response||f.app.coordinator.fileTransfers.reads.active.size===0);n++)await delay(10);assert.ok(response);await delay(80);assert.equal(f.app.coordinator.fileTransfers.reads.active.size,1);
 const closing=f.app.close(),closed=await Promise.race([closing.then(()=>true),delay(600).then(()=>false)]);response.destroy();request.destroy();await closing;assert.equal(closed,true);assert.equal(f.app.coordinator.fileTransfers.reads.active.size,0);
});
test('startup clears interrupted private staging files without touching candidate originals',async t=>{
 const f=await toolWorkspace(t),staging=join(f.root,'core/workspaces/attempt/.candidate-staging'),candidate=join(f.root,'core/workspaces/attempt/candidate');await mkdir(staging,{recursive:true});await mkdir(candidate);await writeFile(join(staging,'write_a123-4567.tmp'),'partial');await writeFile(join(staging,'keep.txt'),'unrelated');await writeFile(join(candidate,'original.txt'),'original');await recoverFileStaging(f.root);assert.deepEqual(await readdir(staging),['keep.txt']);assert.deepEqual(await readdir(candidate),['original.txt']);
});
test('verified originals remain readable when a full disk prevents caching the verification fingerprint',async t=>{
 const f=await toolWorkspace(t),blobs=new ArtifactStore(f.root),blob=await blobs.put('original');blobs.verified.clear();await unlink(blobs.path(blob.digest)+'.meta');blobs.saveFingerprint=async()=>{throw Object.assign(Error('full disk'),{code:'ENOSPC'});};assert.equal((await blobs.verify(blob.digest)).size,8);
});
test('cancelling a waiter does not wait for another caller single-flight hash verification',async t=>{
 const f=await toolWorkspace(t),blobs=new ArtifactStore(f.root),blob=await blobs.put('original');blobs.verified.clear();await unlink(blobs.path(blob.digest)+'.meta');let release;blobs.checking.set(blob.digest,new Promise(r=>release=r));const controller=new AbortController(),pending=blobs.verify(blob.digest,{signal:controller.signal}).then(()=>({}),error=>({error}));await delay(10);controller.abort();
 try{const outcome=await Promise.race([pending,delay(150).then(()=>({stuck:true}))]);assert.equal(outcome.stuck,undefined);assert.equal(outcome.error.name,'AbortError');}finally{blobs.checking.delete(blob.digest);release();await pending;}
});

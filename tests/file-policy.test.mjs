import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FilePolicy} from '../server/files/policy.mjs';
import {FileTransfers} from '../server/files/transfers.mjs';
import {coreWorkspace} from './helpers/core-workspace.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
const command=(version,policy,clientId=crypto.randomUUID())=>({version,policy,clientId});
test('file byte limits are optional, durable, versioned and idempotent',async t=>{
 const dir=coreWorkspace(t,()=>{}),p=new FilePolicy(dir,{env:{}}),first=p.snapshot();
 for(const key of ['maxFileBytes','maxConversationBytes','maxArtifactFileBytes','maxCandidateBytes'])assert.equal(first.policy[key],null);
 assert.equal(first.policy.minFreeBytes,512*1024**2);assert.equal(first.policy.maxBatchFiles,1000);
 const input=command(first.version,{maxFileBytes:32*1024**2},'file-policy-one'),saved=await p.save(input);assert.equal(saved.policy.maxFileBytes,32*1024**2);assert.deepEqual(await p.save(input),saved);
 await assert.rejects(p.save(command(first.version,{maxFileBytes:1})),{code:'POLICY_CHANGED'});await assert.rejects(p.save({...input,policy:{maxFileBytes:2}}),{code:'IDEMPOTENCY_CONFLICT'});
 const restored=new FilePolicy(dir,{env:{}});assert.deepEqual(restored.snapshot(),saved);await restored.save(command(saved.version,{maxFileBytes:null}));assert.equal(restored.snapshot().policy.maxFileBytes,null);
});
test('launch policy locks fields and rejects invalid limits without partial writes',async t=>{
 const p=new FilePolicy(coreWorkspace(t,()=>{}),{env:{HIVE_FILE_MAX_BYTES:'12345'}}),s=p.snapshot();assert.equal(s.policy.maxFileBytes,12345);assert.ok(s.lockedFields.includes('maxFileBytes'));
 await assert.rejects(p.save(command(s.version,{maxFileBytes:99})),{code:'POLICY_LOCKED'});
 for(const value of [-1,1.5,'large',Number.MAX_SAFE_INTEGER+1])await assert.rejects(p.save(command(s.version,{maxConversationBytes:value})),{code:'INVALID_FILE_POLICY'});
 await assert.rejects(p.save(command(s.version,JSON.parse('{"__proto__":1}'))),{code:'INVALID_FILE_POLICY'});
 assert.deepEqual(p.snapshot(),s);assert.throws(()=>new FilePolicy(coreWorkspace(t,()=>{}),{env:{HIVE_FILE_MAX_BYTES:'oops'}}),{code:'INVALID_FILE_POLICY'});
});
test('simultaneous settings writes have one winner and effective HTTP configuration is authoritative',async t=>{
 const f=await conversationApp(t),initial=await f.request('/api/settings/files');assert.equal(initial.res.status,200);assert.equal(initial.data.policy.maxFileBytes,null);assert.ok(initial.data.storage.availableBytes>=0);
 const results=await Promise.all([f.request('/api/settings/files',command(initial.data.version,{maxFileBytes:17})),f.request('/api/settings/files',command(initial.data.version,{maxFileBytes:19}))]);assert.deepEqual(results.map(r=>r.res.status).sort(),[200,409]);
 const current=(await f.request('/api/settings/files')).data;assert.ok([17,19].includes(current.policy.maxFileBytes));assert.equal((await f.request('/api/config')).data.files.policy.maxFileBytes,current.policy.maxFileBytes);
 assert.equal((await f.request('/api/settings/files',command(current.version,{maxFileBytes:1}),{headers:{origin:'http://example.com'}})).res.status,403);
});
test('disk reservations cannot oversell free bytes and releasing a lease restores admission',async t=>{
 const dataDir=coreWorkspace(t,()=>{}),policy=new FilePolicy(dataDir,{env:{},overrides:{minFreeBytes:10}}),io=new FileTransfers({dataDir,policy,diskProbe:async()=>100});t.after(()=>io.close());
 const results=await Promise.allSettled([io.begin({bytes:60}),io.begin({bytes:60})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.code,'FILE_STORAGE_FULL');
 const lease=results.find(r=>r.status==='fulfilled').value;assert.equal((await io.stats()).reservedBytes,60);lease.release();assert.equal((await io.stats()).reservedBytes,0);(await io.begin({bytes:60})).release();
});
test('unknown-length reservations expand before writes and reads remain available on a full disk',async t=>{
 let free=100;const dataDir=coreWorkspace(t,()=>{}),policy=new FilePolicy(dataDir,{env:{},overrides:{minFreeBytes:10}}),io=new FileTransfers({dataDir,policy,diskProbe:async()=>free});t.after(()=>io.close());
 const lease=await io.begin({bytes:20});await lease.reserve(30);assert.equal((await io.stats()).reservedBytes,50);lease.progress(15);assert.equal((await io.stats()).reservedBytes,35);
 await assert.rejects(lease.reserve(60),{code:'FILE_STORAGE_FULL'});lease.release();free=0;const reader=await io.begin({mode:'read'});reader.progress(1);reader.release();
});
test('queued cancellation and stalled IO retain reservations until actual settlement',async t=>{
 const dataDir=coreWorkspace(t,()=>{}),policy=new FilePolicy(dataDir,{env:{},overrides:{minFreeBytes:0,maxTransfers:1,stallTimeoutMs:30,operationTimeoutMs:300}}),io=new FileTransfers({dataDir,policy,diskProbe:async()=>100});
 const a=await io.begin({bytes:20}),controller=new AbortController(),pending=io.begin({bytes:20,signal:controller.signal});controller.abort();await assert.rejects(pending,e=>e.name==='AbortError');
 await new Promise(resolve=>a.signal.addEventListener('abort',resolve,{once:true}));assert.equal((await io.stats()).reservedBytes,20);a.release();assert.equal((await io.stats()).reservedBytes,0);await io.close();
});

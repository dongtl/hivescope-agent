import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {writeFile,mkdir,mkdtemp,rm,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {ArtifactStore,bytesDigest} from '../server/artifacts/store.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';

test('stream CAS imports without whole file buffers, deduplicates, pages UTF8 and detects changed blobs',async t=>{
 const root=resolve('data/qa/stream-tests');await mkdir(root,{recursive:true});const dir=await mkdtemp(join(root,'case-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new ArtifactStore(dir),bytes=Buffer.from('a中文b\n'),blob=await store.putStream(Readable.from([bytes.subarray(0,3),bytes.subarray(3)]));
 assert.equal(blob.digest,bytesDigest(bytes));assert.equal((await store.putStream(Readable.from([bytes]))).digest,blob.digest);
 const first=await store.readTextRange(blob.digest,{offset:0,length:5});assert.equal(first.content,'a中');assert.equal(first.nextOffset,4);
 assert.equal((await store.readTextRange(blob.digest,{offset:4,length:20})).content,'文b\n');
 assert.equal((await readdir(store.root)).filter(n=>n===blob.digest).length,1);
 await writeFile(store.path(blob.digest),'tampered');await assert.rejects(store.verify(blob.digest),{code:'BLOB_INTEGRITY'});
});

test('HTTP accepts streamed files above 10MiB and original download supports HEAD and single ranges',async t=>{
 const f=await conversationApp(t),id=(await f.create()).conversation.id,chunk=Buffer.alloc(64*1024,65),size=11*1024**2;
 async function* data(){for(let n=0;n<size;n+=chunk.length)yield chunk;}
 const res=await fetch(f.base+'/api/conversations/'+id+'/attachments?clientId=large-stream',{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':'big.txt'},body:Readable.from(data()),duplex:'half'});
 assert.equal(res.status,201,await res.clone().text());const a=await res.json();assert.equal(a.size,size);assert.equal(a.parseStatus,'ready');
 const url=f.base+'/api/conversations/'+id+'/attachments/'+a.id;
 const head=await fetch(url,{method:'HEAD'});assert.equal(head.status,200);assert.equal(+head.headers.get('content-length'),size);assert.equal(head.headers.get('accept-ranges'),'bytes');
 const part=await fetch(url,{headers:{range:'bytes=10-19'}});assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),`bytes 10-19/${size}`);assert.equal(await part.text(),'AAAAAAAAAA');assert.equal(part.headers.get('x-hive-verification'),'original');
 const suffix=await fetch(url,{headers:{range:'bytes=-3'}});assert.equal(await suffix.text(),'AAA');
 const invalid=await fetch(url,{headers:{range:`bytes=${size}-`}});assert.equal(invalid.status,416);await invalid.arrayBuffer();
 const whole=await fetch(url);assert.equal(bytesDigest(Buffer.from(await whole.arrayBuffer())),a.digest);
 assert.equal((await f.app.coordinator.fileTransfers.stats()).reservedBytes,0);
});

test('unknown length upload expands reservations and finite settings reject excess without losing previous originals',async t=>{
 const f=await conversationApp(t,{attachmentOptions:{maxFileBytes:20,maxConversationBytes:24}}),id=(await f.create()).conversation.id;
 const a=await f.service.uploadAttachment(id,{clientId:'unknown-ok',name:'a.txt',stream:Readable.from([Buffer.alloc(12,65),Buffer.alloc(8,66)])});assert.equal(a.size,20);
 await assert.rejects(f.service.uploadAttachment(id,{clientId:'unknown-fail',name:'b.txt',stream:Readable.from([Buffer.alloc(5)])}),{code:'ATTACHMENT_QUOTA'});
 assert.equal(f.service.snapshot(id).attachments.length,1);assert.equal((await f.service.attachments.readOriginal(id,a.id)).length,20);
 assert.equal((await f.app.coordinator.fileTransfers.stats()).reservedBytes,0);
});

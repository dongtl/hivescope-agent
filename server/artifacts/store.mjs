import { mkdir, readFile, open, rename, unlink, lstat } from 'node:fs/promises';
import {Readable} from 'node:stream';
import { join, resolve, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fail } from '../core/contracts.mjs';
import {PdfDocuments} from '../documents/pdf.mjs';
import {FilePolicy} from '../files/policy.mjs';
import {FileTransfers} from '../files/transfers.mjs';
export const bytesDigest = bytes => createHash('sha256').update(bytes).digest('hex');
export function artifactPath(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || value.includes('\\') || value.includes(':') || value.startsWith('/') || value.split('/').some(x => !x || ['.', '..', '.git'].includes(x) || /[<>|?*\u0000-\u001f]/.test(x) || /[. ]$/.test(x) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x))) fail('INVALID_ARTIFACT_PATH');
  return value;
}
export class ArtifactStore {
  constructor(dataDir,{policy=new FilePolicy(dataDir),transfers}={}) { this.root = resolve(dataDir, 'core', 'blobs');this.policy=policy;this.transfers=transfers||new FileTransfers({dataDir,policy});this.verified=new Map();this.checking=new Map();this.documents=new PdfDocuments({blobs:this,dataDir}); }
  path(hash) { if (!/^[a-f0-9]{64}$/.test(hash)) fail('BLOB_INTEGRITY'); return join(this.root, hash); }
  async put(content,options={}) {const bytes=Buffer.isBuffer(content)?content:Buffer.from(content,'utf8');return this.putStream(Readable.from([bytes]),{...options,size:bytes.length});}
  async putStream(input,{size,signal,maxBytes=null,onChunk}={}){
    if(size!==undefined&&maxBytes!==null&&size>maxBytes)fail('ARTIFACT_LIMIT');await mkdir(this.root,{recursive:true});const temp=join(this.root,randomUUID()+'.tmp');const lease=await this.transfers.begin({bytes:size??0,signal});let handle,bytes=0;const hash=createHash('sha256');
    const abort=()=>input.destroy?.(lease.signal.reason);lease.signal.addEventListener('abort',abort,{once:true});
    try{handle=await open(temp,'wx');for await(const value of input){lease.signal.throwIfAborted();const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);if(maxBytes!==null&&bytes+chunk.length>maxBytes)fail('ARTIFACT_LIMIT');if(size!==undefined&&bytes+chunk.length>size)fail('FILE_LENGTH_CHANGED');if(lease.remaining<chunk.length)await lease.reserve(Math.max(chunk.length-lease.remaining,Math.min(8*1024**2,maxBytes===null?8*1024**2:maxBytes-bytes-lease.remaining)));hash.update(chunk);await onChunk?.(chunk);await handle.writeFile(chunk);bytes+=chunk.length;lease.progress(chunk.length);}if(size!==undefined&&bytes!==size)fail('FILE_LENGTH_CHANGED');await handle.sync();await handle.close();handle=null;lease.signal.throwIfAborted();return await this.adoptTemp(temp,{digest:hash.digest('hex'),size:bytes,signal:lease.signal});}
    finally{lease.signal.removeEventListener('abort',abort);await handle?.close();await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});lease.release();}
  }
  async importFile(file,options={}){
    const before=await lstat(file);if(!before.isFile()||before.isSymbolicLink())fail('SCOPE_DENIED');const handle=await open(file,'r');
    try{if(fingerprint(await handle.stat())!==fingerprint(before))fail('FILE_CHANGED');const result=await this.putStream(handle.createReadStream({autoClose:false}),{...options,size:before.size});if(fingerprint(await handle.stat())!==fingerprint(before)||fingerprint(await lstat(file))!==fingerprint(before))fail('FILE_CHANGED');return result;}finally{await handle.close();}
  }
  remember(hash,stat){this.verified.delete(hash);this.verified.set(hash,fingerprint(stat));if(this.verified.size>512)this.verified.delete(this.verified.keys().next().value);}
  async adoptTemp(temp,{digest:hash,size,signal}){
    const file=this.path(hash);await mkdir(this.root,{recursive:true});
    signal?.throwIfAborted();try{const prior=await this.verify(hash,{signal});if(prior.size!==size)fail('BLOB_INTEGRITY');return {digest:hash,size};}catch(error){if(error.code!=='ENOENT')throw error;}
    const stat=await lstat(temp);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==size)fail('BLOB_INTEGRITY');await rename(temp,file);const saved=await lstat(file);this.remember(hash,saved);
    await this.saveFingerprint(hash,saved);return {digest:hash,size};
  }
  async saveFingerprint(hash,stat){const temp=this.path(hash)+'.'+randomUUID()+'.meta.tmp';try{await writeMetadata(temp,{version:1,digest:hash,fingerprint:fingerprint(stat)});await rename(temp,this.path(hash)+'.meta');}finally{await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}}
  async verify(hash,{signal}={}){
    signal?.throwIfAborted();const file=this.path(hash),stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink())fail('BLOB_INTEGRITY');const identity=fingerprint(stat);
    if(this.verified.get(hash)===identity)return {digest:hash,size:stat.size};
    // A persisted fingerprint is only written after a successful stream hash or CAS adoption.
    try{const meta=JSON.parse(await readFile(file+'.meta','utf8'));if(meta.version===1&&meta.digest===hash&&meta.fingerprint===identity){this.remember(hash,stat);return {digest:hash,size:stat.size};}}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
    if(this.checking.has(hash)){await waitFor(this.checking.get(hash),signal);return this.verify(hash,{signal});}
    const check=(async()=>{const lease=await this.transfers.begin({mode:'read',signal});let handle;try{handle=await open(file,'r');if(fingerprint(await handle.stat())!==identity)fail('BLOB_INTEGRITY');const sha=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false})){lease.signal.throwIfAborted();sha.update(chunk);lease.progress(chunk.length);}if(sha.digest('hex')!==hash||fingerprint(await handle.stat())!==identity||fingerprint(await lstat(file))!==identity)fail('BLOB_INTEGRITY');this.remember(hash,stat);await this.saveFingerprint(hash,stat).catch(error=>{if(!['ENOSPC','EDQUOT','EROFS','EACCES','EPERM'].includes(error.code))throw error;});}finally{await handle?.close();lease.release();}})();this.checking.set(hash,check);try{await check;return {digest:hash,size:stat.size};}finally{this.checking.delete(hash);}
  }
  async openStream(hash,{offset=0,length,signal}={}){
    const info=await this.verify(hash,{signal});if(!Number.isSafeInteger(offset)||offset<0||offset>info.size||length!==undefined&&(!Number.isSafeInteger(length)||length<0||offset+length>info.size))fail('INVALID_FILE_RANGE');
    const end=length===undefined?info.size:offset+length,store=this;
    let reader;
    reader=Readable.from((async function*(){const lease=await store.transfers.begin({mode:'read',signal}),abort=()=>reader.destroy(lease.signal.reason);let handle;lease.signal.addEventListener('abort',abort,{once:true});try{lease.signal.throwIfAborted();handle=await open(store.path(hash),'r');const identity=store.verified.get(hash);if(fingerprint(await handle.stat())!==identity)fail('BLOB_INTEGRITY');let cursor=offset;while(cursor<end){lease.signal.throwIfAborted();const chunk=Buffer.allocUnsafe(Math.min(64*1024,end-cursor)),{bytesRead}=await handle.read(chunk,0,chunk.length,cursor);if(!bytesRead)fail('BLOB_INTEGRITY');cursor+=bytesRead;lease.progress(bytesRead);yield chunk.subarray(0,bytesRead);}if(fingerprint(await handle.stat())!==identity)fail('BLOB_INTEGRITY');}finally{lease.signal.removeEventListener('abort',abort);await handle?.close();lease.release();}})(),{objectMode:false,highWaterMark:65536});return reader;
  }
  async readTextRange(hash,{offset=0,length=65536,signal}={}){
    const {size}=await this.verify(hash,{signal});if(!Number.isSafeInteger(offset)||offset<0||offset>size||!Number.isSafeInteger(length)||length<1||length>65536)fail('INVALID_FILE_RANGE');const chunks=[];for await(const chunk of await this.openStream(hash,{offset,length:Math.min(length,size-offset),signal}))chunks.push(chunk);const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks),{stream:offset+length<size}),nextOffset=offset+Buffer.byteLength(content,'utf8');return {content,nextOffset,eof:nextOffset>=size,size};
  }
  async copyToFile(hash,file,{signal,flags='wx'}={}){
    const {size}=await this.verify(hash,{signal});await mkdir(dirname(file),{recursive:true});const lease=await this.transfers.begin({bytes:size,signal,storageRoot:dirname(file)});let handle;
    try{await mkdir(dirname(file),{recursive:true});handle=await open(file,flags);for await(const chunk of await this.openStream(hash,{signal:lease.signal})){await handle.writeFile(chunk);lease.progress(chunk.length);}await handle.sync();return {size,digest:hash};}finally{await handle?.close();lease.release();}
  }
  async read(hash) { const bytes = await readFile(this.path(hash)); if (bytesDigest(bytes) !== hash) fail('BLOB_INTEGRITY'); return bytes; }
  async materialize(files, folder) {
    const root = resolve(folder); await mkdir(root, { recursive: true });
    for (const file of files) {
      const path = join(root, artifactPath(file.path));
      await this.copyToFile(file.digest,path);
    }
  }
}
export const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
async function writeMetadata(file,value){const handle=await open(file,'wx');try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}}

async function waitFor(operation,signal){
 if(!signal)return operation;signal.throwIfAborted();let abort;const cancelled=new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});});
 try{return await Promise.race([operation,cancelled]);}finally{signal.removeEventListener('abort',abort);}
}

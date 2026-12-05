import { mkdir, open, unlink, readdir } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { ArtifactStore, artifactPath } from '../artifacts/store.mjs';
import { fail, digest } from '../core/contracts.mjs';
import { clientIdentity, id } from './persistence.mjs';
import {FilePolicy} from '../files/policy.mjs';
import {RecordIndexer,recordFormat,saveRecordIndex} from '../files/records.mjs';
const textExtensions = /\.(txt|md|markdown|csv|tsv|js|mjs|cjs|jsx|ts|tsx|py|json|jsonl|yaml|yml|toml|ini|cfg|conf|html|css|scss|sql|sh|bat|ps1|rs|go|java|c|cpp|h|xml|log)$/i;
export class AttachmentService {
  async reparseDocument(conversationId,{attachmentId,clientId,signal}){
    clientIdentity(clientId);const source=this.persistence.load(conversationId).attachments.find(a=>a.id===attachmentId);if(!source||!/\.pdf$/i.test(source.name))fail('SCOPE_DENIED');let info,code;try{info=await this.blobs.documents.inspect(source.digest,{signal});}catch(error){signal?.throwIfAborted();code=error.code||'INVALID_PDF';}signal?.throwIfAborted();return this.persistence.mutate(conversationId,'attachment.document_parsed',(s,emit)=>{const a=s.attachments.find(a=>a.id===attachmentId);if(a.digest!==source.digest)fail('VERSION_CONFLICT');a.materialVersion=a.materialVersion||1;a.format='pdf';a.parseStatus=info?'ready':'failed';if(info){a.document={pageCount:info.pageCount,outlineCount:info.outlineCount};delete a.parseError;}else a.parseError=code;emit('attachment.document_parsed',{attachmentId,status:a.parseStatus});return a;},{commandId:clientId,actor:{kind:'human',id:'local-user',scopeId:'document-parse:'+conversationId},requestDigest:digest({attachmentId,digest:source.digest})}).result;
  }
  constructor({ persistence, dataDir, policy, transfers, blobs, maxFileBytes, maxConversationBytes }) {
    this.policy=policy||new FilePolicy(dataDir,{overrides:{maxFileBytes,maxConversationBytes}});
    this.persistence = persistence; this.blobs = blobs||new ArtifactStore(dataDir,{policy:this.policy,transfers});this.transfers=this.blobs.transfers; this.tempRoot = resolve(dataDir, 'core/uploads');
    this.active = new Map(); this.operations = new Set(); this.closed = false;
  }
  async recover() {
    await mkdir(this.tempRoot, { recursive: true });
    for (const name of await readdir(this.tempRoot)) if (/^upload_[a-f0-9-]+\.tmp$/.test(name)) await unlink(join(this.tempRoot, name));
    for (const c of this.persistence.repository.list('conversation')) if (this.persistence.load(c.id).uploads.some(u => u.state === 'uploading')) this.persistence.mutate(c.id, 'attachment.upload_interrupted', (s, emit) => { for (const upload of s.uploads.filter(u => u.state === 'uploading')) { upload.state = 'failed'; upload.reservedBytes = 0; upload.error = 'UPLOAD_INTERRUPTED'; emit('attachment.upload_failed', { uploadId: upload.id, code: upload.error }); } });
  }
  upload(conversationId, input) {
    if (this.closed) return Promise.reject(Object.assign(new Error('上传服务正在关闭'), { code: 'RUNTIME_CLOSING' }));
    const operation = this.performUpload(conversationId, input); this.operations.add(operation);
    void operation.then(() => this.operations.delete(operation), () => this.operations.delete(operation)); return operation;
  }
  async performUpload(conversationId, { clientId, name, stream, size,signal,validateSource }) {
    clientIdentity(clientId);
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(name) || basename(name) !== name) fail('INVALID_COMMAND', '文件名无效');
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) fail('INVALID_COMMAND', '文件长度无效');
    const policy={...this.policy.policy};
    if (policy.maxFileBytes!==null&&size>policy.maxFileBytes) fail('FILE_TOO_LARGE', '文件超过设置的单文件额度');
    const key = conversationId + ':' + clientId;
    if (this.active.has(key)) fail('UPLOAD_IN_PROGRESS', '同一文件仍在上传，请稍后重试');
    const current = this.persistence.load(conversationId), existing = current.attachments.find(a => a.clientId === clientId);
    if (existing && existing.name !== name) fail('IDEMPOTENCY_CONFLICT');
    const uploadId = id('upload'), temp = join(this.tempRoot, uploadId + '.tmp');
    let reserved=0;
    this.persistence.mutate(conversationId, 'attachment.upload_started', (s, emit) => {
      const quota = s.attachments.reduce((n, a) => n + a.size, 0) + s.uploads.filter(u => u.state === 'uploading').reduce((n, u) => n + u.reservedBytes, 0);
      reserved=existing?0:size??Math.min(8*1024**2,policy.maxFileBytes??Infinity,policy.maxConversationBytes===null?Infinity:Math.max(0,policy.maxConversationBytes-quota));
      if (!existing && (policy.maxConversationBytes!==null&&quota+reserved>policy.maxConversationBytes || s.attachments.length+s.uploads.filter(u=>u.state==='uploading').length>=policy.maxAttachments)) fail('ATTACHMENT_QUOTA', '这段对话的资料额度已用完');
      s.uploads.push({ id: uploadId, clientId, name, state: 'uploading', reservedBytes: reserved, createdAt: Date.now() }); emit('attachment.upload_started', { uploadId, clientId, name });
    });
    const controller=new AbortController();this.active.set(key, { uploadId, stream,controller });
    let handle,lease, complete = false;
    const abort=()=>stream.destroy?.(lease?.signal.reason);
    try {
      await mkdir(this.tempRoot, { recursive: true }); if (this.closed) fail('UPLOAD_INTERRUPTED', '上传已中断');lease=await this.transfers.begin({bytes:existing?(size??0):reserved,signal:signal?AbortSignal.any([controller.signal,signal]):controller.signal,owner:conversationId});lease.signal.addEventListener('abort',abort,{once:true});handle = await open(temp, 'wx'); let bytes = 0; const hash = createHash('sha256');
      const isPdf=/\.pdf$/i.test(name);let document,parseError,parseStatus=isPdf||textExtensions.test(name)||!name.includes('.')?'ready':'unsupported';const decoder=new TextDecoder('utf-8',{fatal:true}),indexer=parseStatus==='ready'&&!isPdf?new RecordIndexer(recordFormat(name),{targetBytes:policy.partitionBytes}):null;
      for await (const value of stream) {
        lease.signal.throwIfAborted();const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value),next=bytes+chunk.length;
        if(policy.maxFileBytes!==null&&next>policy.maxFileBytes||size!==undefined&&next>size)fail('FILE_TOO_LARGE','实际文件长度超过设置的单文件额度');
        if(!existing&&next>reserved){this.persistence.mutate(conversationId,'attachment.upload_reserved',s=>{const quota=s.attachments.reduce((n,a)=>n+a.size,0)+s.uploads.filter(u=>u.state==='uploading'&&u.id!==uploadId).reduce((n,u)=>n+u.reservedBytes,0);const allowed=policy.maxConversationBytes===null?Infinity:policy.maxConversationBytes-quota;if(next>allowed)fail('ATTACHMENT_QUOTA','这段对话的资料额度已用完');reserved=Math.min(Math.max(next,reserved+8*1024**2),policy.maxFileBytes??Infinity,allowed);s.uploads.find(u=>u.id===uploadId).reservedBytes=reserved;});}
        if(lease.remaining<chunk.length)await lease.reserve(existing?Math.max(chunk.length-lease.remaining,Math.min(8*1024**2,(policy.maxFileBytes??Infinity)-bytes-lease.remaining)):reserved-bytes-lease.remaining);
        hash.update(chunk);indexer?.write(chunk);if(parseStatus==='ready'&&!isPdf)try{decoder.decode(chunk,{stream:true});}catch{parseStatus='failed';}await handle.writeFile(chunk);bytes=next;lease.progress(chunk.length);
      }
      if (size !== undefined && bytes !== size) fail('UPLOAD_INTERRUPTED', '文件上传不完整');
      if(parseStatus==='ready'&&!isPdf)try{decoder.decode();}catch{parseStatus='failed';}
      await handle.sync(); await handle.close(); handle = null;
      const hashValue = hash.digest('hex');
      if (existing && existing.digest !== hashValue) fail('IDEMPOTENCY_CONFLICT', '同一上传编号对应的内容已改变');
      lease.signal.throwIfAborted();const blob = await this.blobs.adoptTemp(temp,{digest:hashValue,size:bytes,signal:lease.signal});if(indexer&&parseStatus==='ready')await saveRecordIndex(this.blobs,hashValue,indexer.finish());lease.signal.throwIfAborted();if(isPdf){try{const info=await this.blobs.documents.inspect(hashValue,{signal:lease.signal});document={pageCount:info.pageCount,outlineCount:info.outlineCount};}catch(error){lease.signal.throwIfAborted();parseStatus='failed';parseError=error.code||'INVALID_PDF';}}
      await validateSource?.();lease.signal.throwIfAborted();
      let storageName = name; try { artifactPath(name); } catch { storageName = 'file_' + hashValue.slice(0, 16) + (name.match(/\.[a-z0-9]{1,10}$/i)?.[0] || '.txt'); }
      const attachment = existing || { id: id('attachment'), clientId, name, storageName, digest: blob.digest, size: bytes, materialVersion: 1, parseStatus,...(isPdf?{format:'pdf',document,parseError}:{}), createdAt: Date.now() };
      const result = this.persistence.mutate(conversationId, 'attachment.upload_completed', (s, emit) => {
        const record = s.uploads.find(u => u.id === uploadId); record.state = 'completed'; record.reservedBytes = 0;
        const duplicate = s.attachments.find(a => a.clientId === clientId);
        if (duplicate && duplicate.digest !== hashValue) fail('IDEMPOTENCY_CONFLICT');
        if (!duplicate) {
          if (policy.maxConversationBytes!==null&&s.attachments.reduce((n, a) => n + a.size, 0) + bytes > policy.maxConversationBytes) fail('ATTACHMENT_QUOTA');
          s.attachments.push(attachment);
          if (attachment.parseStatus === 'ready') s.scope.readRefs.push({ kind: 'attachment', id: attachment.id, version: 1, digest: attachment.digest });
          emit(attachment.parseStatus === 'ready' ? 'attachment.ready' : 'attachment.stored', { attachment });
        } else emit('attachment.upload_deduplicated', { attachmentId: duplicate.id, uploadId });
        return duplicate || attachment;
      });
      complete = true; return result.result;
    } finally {
      lease?.signal.removeEventListener('abort',abort);await handle?.close().catch(() => {}); await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; });lease?.release(); this.active.delete(key);
      if (!complete) this.persistence.mutate(conversationId, 'attachment.upload_failed', (s, emit) => { const upload = s.uploads.find(u => u.id === uploadId); upload.state = 'failed'; upload.reservedBytes = 0; emit('attachment.upload_failed', { uploadId, clientId, code: 'UPLOAD_FAILED' }); });
    }
  }
  async readOriginal(conversationId, attachmentId) {
    const item = this.persistence.load(conversationId).attachments.find(a => a.id === attachmentId); if (!item) fail('SCOPE_DENIED', '资料不属于当前对话');
    return this.blobs.read(item.digest);
  }
  resolve(conversationId, attachmentIds) {
    if (!Array.isArray(attachmentIds) || attachmentIds.length > this.policy.policy.maxAttachments || attachmentIds.some(id => typeof id !== 'string')) fail('INVALID_COMMAND', '资料列表无效');
    const c = this.persistence.load(conversationId);
    return [...new Set(attachmentIds)].map(attachmentId => { const a = c.attachments.find(a => a.id === attachmentId); if (!a) fail('SCOPE_DENIED', '资料不属于当前对话'); if(this.local&&!this.local.readable(a.id))fail('LOCAL_CONNECTION_REVOKED');if (a.parseStatus !== 'ready') fail('ATTACHMENT_NOT_READY', '资料尚不可读取'); return { kind: 'attachment', id: a.id, version: a.materialVersion, digest: a.digest }; });
  }
  async close() { this.closed = true; for (const { stream,controller } of this.active.values()){controller.abort();stream.destroy?.();} await Promise.allSettled([...this.operations]); }
}

import {discoverStructures,performStructural,recoverStructural} from './structural-apply.mjs';
import {mkdir,open,readFile,rename,link,unlink,lstat,realpath,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {digest,fail} from '../core/contracts.mjs';
import {artifactPath} from '../artifacts/store.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
import {hashLocalFile} from './activation.mjs';
import {ignored} from './snapshot.mjs';
import {saveJournal as save} from './journal.mjs';
import {copyExclusive,fileIdentity} from './copy.mjs';
const missing=error=>{if(error.code==='ENOENT')return null;throw error;};
export const directoryIdentity=s=>[String(s.dev),String(s.ino)].join(':');
export class LocalApply{
 constructor(local){this.local=local;this.copy=copyExclusive;this.root=join(local.dataDir,'local/applies');this.tails=new Map();this.unresolved=new Map();}
 async record(file,journal){await save(file,journal);if(['applied','rolled_back'].includes(journal.status))this.unresolved.delete(journal.id);else this.unresolved.set(journal.id,{id:journal.id,conversationId:journal.conversationId,connectionId:journal.connectionId,status:journal.status});}
 run(input){
  clientIdentity(input.clientId);const previous=this.tails.get(input.connectionId)||Promise.resolve(),work=previous.catch(()=>{}).then(()=>this.perform(input));this.tails.set(input.connectionId,work);void work.finally(()=>{if(this.tails.get(input.connectionId)===work)this.tails.delete(input.connectionId);}).catch(()=>{});return work;
 }
 async current(journal){
  const c=this.local.get(journal.conversationId,journal.connectionId);if(c.status!=='active')fail('LOCAL_CONNECTION_REVOKED');if(c.mode!=='write')fail('LOCAL_WRITE_NOT_AUTHORIZED');
  await this.rootCurrent(c);return c;
 }
 async rootCurrent(c){const canonical=await realpath(c.path);if(canonical!==c.canonicalPath||directoryIdentity(await lstat(canonical,{bigint:true}))!==c.rootIdentity)fail('LOCAL_ROOT_CHANGED','原目录已被替换，请重新连接');}
 async target(c,path,{create=false}={}){
  artifactPath(path);if(ignored(path,c.excludes)||path.split('/').some(p=>p==='.git'))fail('SCOPE_DENIED','排除的文件不能写回');
  let actual=c.canonicalPath;const parts=path.split('/');for(let i=0;i<parts.length;i++){actual=join(actual,parts[i]);let entry=await lstat(actual).catch(missing);if(!entry&&create&&i<parts.length-1){await mkdir(actual).catch(error=>{if(error.code!=='EEXIST')throw error;});entry=await lstat(actual);}if(entry?.isSymbolicLink()||entry&&(i<parts.length-1?!entry.isDirectory():!entry.isFile()))fail('LOCAL_LINK_CHANGED','写回路径含链接或非普通文件');}return actual;
 }
 async hash(path){const value=await lstat(path).catch(missing);return value?(await hashLocalFile(path,{blobs:this.local.blobs})).digest:null;}
 async perform(input){
  const {conversationId,connectionId,ref,clientId,signal}=input,entry=this.local.index.get(ref?.id);if(!entry||entry.connectionId!==connectionId||entry.conversationId!==conversationId)fail('SCOPE_DENIED');
  const manifest=await this.local.manifest(ref),baseline=new Map(manifest.files.map(f=>[f.path,f.digest])),effective=input.effectiveBaseline||manifest,effectiveMap=new Map(effective.files.map(f=>[f.path,f.digest])),inherited=new Map((effective.inheritedChanges||[]).map(f=>[f.path,f])),changes=input.changes.map(({path,action,baseDigest,originalDigest,acceptedBaseDigests,digest:hash,size})=>({path,action,baseDigest,...(originalDigest!==undefined?{originalDigest}:{}),...(acceptedBaseDigests?{acceptedBaseDigests}:{}),digest:hash,size}));
  if(!changes.length||changes.length>100000)fail('INVALID_LOCAL_CHANGESET');const paths=new Set(),allowed=new Map();for(const change of changes){artifactPath(change.path);const key=process.platform==='win32'?change.path.toLowerCase():change.path,origin=baseline.get(change.path)||null,prior=effectiveMap.get(change.path)||null,valid=[...new Set([origin,prior,...(inherited.get(change.path)?.lineageDigests||[])])];if(paths.has(key)||!['add','modify','delete'].includes(change.action)||change.baseDigest!==prior||change.originalDigest!==undefined&&change.originalDigest!==origin||change.acceptedBaseDigests&&digest([...change.acceptedBaseDigests].sort())!==digest([...valid].sort())||change.action==='delete'&&change.digest!==null||change.action!=='delete'&&!/^[a-f0-9]{64}$/.test(change.digest))fail('INVALID_LOCAL_CHANGESET');paths.add(key);allowed.set(change.path,new Set(valid));}
  const requestDigest=digest({connectionId,ref,changes,effectiveDigest:effective.inputTreeDigest||ref.digest}),file=join(this.root,digest([conversationId,clientId])+'.json');let journal=await readFile(file,'utf8').then(JSON.parse).catch(missing);
  if(journal){if(journal.requestDigest!==requestDigest)fail('IDEMPOTENCY_CONFLICT');if(journal.status==='applied'||journal.status==='rolled_back')return journal.result;fail('LOCAL_APPLY_RECONCILE_REQUIRED','上次写回需要先核对；未重复执行');}
  const c=await this.current({conversationId,connectionId});signal?.throwIfAborted();const plans=await discoverStructures(c,changes,manifest.files,effective.files);if(plans.length)return performStructural(this,{input,c,plans,changes,allowed,file,requestDigest});const actualBases=new Map();for(const change of changes){const target=await this.target(c,change.path),actual=await this.hash(target);if(actual!==change.digest&&!allowed.get(change.path).has(actual))fail('LOCAL_WRITE_CONFLICT','原文件已变化：'+change.path);actualBases.set(change.path,actual);if(change.digest)await this.local.blobs.verify(change.digest,{signal});}
  journal={id:digest([conversationId,clientId]),conversationId,connectionId,ref,requestDigest,status:'prepared',createdAt:Date.now(),rows:changes.map(change=>({...change,baseDigest:actualBases.get(change.path),noOp:actualBases.get(change.path)===change.digest,token:randomUUID(),phase:'pending'}))};await this.record(file,journal);
  try{
   for(const row of journal.rows){if(row.noOp)continue;signal?.throwIfAborted();await this.current(journal);const target=await this.target(c,row.path,{create:true}),prefix=join(dirname(target),'.hivescope-'+row.token);row.backup=prefix+'.before';row.staged=prefix+'.new';await this.record(file,journal);if(row.digest)await this.local.blobs.copyToFile(row.digest,row.staged,{signal});}
   journal.status='applying';await this.record(file,journal);
   for(const row of journal.rows){if(row.noOp)continue;signal?.throwIfAborted();await this.current(journal);await input.validateCurrent?.();const target=await this.target(c,row.path);if(await this.hash(target)!==row.baseDigest)fail('LOCAL_WRITE_CONFLICT','原文件已变化：'+row.path);
    row.phase='backing_up';await this.record(file,journal);if(row.baseDigest){await rename(target,row.backup);if(await this.hash(row.backup)!==row.baseDigest)fail('LOCAL_WRITE_CONFLICT','文件在写回期间变化：'+row.path);}row.phase='backed_up';await this.record(file,journal);
    if(row.digest){row.phase='installing';await this.record(file,journal);await this.copy(row.staged,target,{blobs:this.local.blobs,signal,expectedDigest:row.digest,onCreate:async stat=>{row.installedIdentity=fileIdentity(stat);await this.record(file,journal);}});}row.phase='installed';await this.record(file,journal);
   }
   await this.current(journal);await input.validateCurrent?.();journal.status='applied';journal.result={id:journal.id,status:'applied',changes:changes.map(({path,action})=>({path,action})),backupCount:journal.rows.filter(c=>c.baseDigest&&!c.noOp).length,noOpCount:journal.rows.filter(c=>c.noOp).length};await this.record(file,journal);
   await this.local.refresh(conversationId,{connectionId,clientId:'apply-refresh-'+journal.id});this.emit(journal);return journal.result;
  }catch(error){if(journal.status==='applied'){this.emit(journal);return {...journal.result,refreshError:error.code||'LOCAL_REFRESH_FAILED'};}await this.rollback(c,journal,file);this.emit(journal);if(journal.status==='needs_reconciliation')fail('LOCAL_APPLY_RECONCILE_REQUIRED','写回遇到外部修改，原文件和备份均已保留，请核对');throw error;}
 }
 async rollback(c,journal,file){
  let conflict=false;for(const row of [...journal.rows].reverse()){if(row.noOp)continue;
   try{await this.rootCurrent(c);const target=await this.target(c,row.path),actual=await this.hash(target),backup=row.backup?await this.hash(row.backup):null,info=await lstat(target).catch(missing);let owned=!!info&&row.installedIdentity===fileIdentity(info);
    if(owned&&actual!==row.digest){if(row.phase!=='installing'||info.size>row.size)owned=false;else{const sha=createHash('sha256');for await(const chunk of await this.local.blobs.openStream(row.digest,{length:info.size}))sha.update(chunk);owned=sha.digest('hex')===actual;}}
    if(backup!==null){if(actual===row.baseDigest&&backup===row.baseDigest)continue;if(actual!==null){if(!owned){conflict=true;continue;}const displaced=join(dirname(target),'.hivescope-'+row.token+'.rolledback');await rename(target,displaced);if(fileIdentity(await lstat(displaced))!==row.installedIdentity||await this.hash(displaced)!==actual){conflict=true;continue;}}await this.rootCurrent(c);await this.copy(row.backup,target,{blobs:this.local.blobs,recovery:true});}
    else if(row.action==='add'&&actual!==null&&owned){await rename(target,join(dirname(target),'.hivescope-'+row.token+'.rolledback'));}
    else if(actual!==row.baseDigest){conflict=true;}
   }catch{conflict=true;}
  }
  journal.status=conflict?'needs_reconciliation':'rolled_back';journal.result={id:journal.id,status:journal.status,changes:journal.rows.map(({path,action})=>({path,action}))};await this.record(file,journal);
 }
 emit(journal){this.local.persistence.mutate(journal.conversationId,'local.apply_finished',(_,emit)=>emit('local.apply_finished',{connectionId:journal.connectionId,applyId:journal.id,status:journal.status,changes:journal.rows.map(({path,action})=>({path,action}))}));}
 async recover(){await mkdir(this.root,{recursive:true});for(const name of await readdir(this.root)){if(!/^[a-f0-9]{64}\.json$/.test(name))continue;const file=join(this.root,name);let j;try{j=JSON.parse(await readFile(file,'utf8'));if(!['applied','rolled_back'].includes(j.status))this.unresolved.set(j.id,{id:j.id,conversationId:j.conversationId,connectionId:j.connectionId,status:j.status});if(!['prepared','applying'].includes(j.status))continue;const c=await this.current(j);if(j.schema===2){await recoverStructural(this,c,j,file);this.emit(j);continue;}const matches=await Promise.all(j.rows.map(async row=>(await this.hash(await this.target(c,row.path)))===row.digest));if(j.status==='applying'&&matches.every(Boolean)){j.status='applied';j.result={id:j.id,status:'applied',changes:j.rows.map(({path,action})=>({path,action})),recovered:true};await this.record(file,j);await this.local.refresh(j.conversationId,{connectionId:j.connectionId,clientId:'recover-refresh-'+j.id});}else await this.rollback(c,j,file);this.emit(j);}catch(error){if(j){j.status='needs_reconciliation';j.recoveryError=error.code||'LOCAL_RECOVERY_FAILED';await this.record(file,j);this.emit(j);}}}}
 async list(conversationId,connectionId){const rows=[];for(const name of await readdir(this.root).catch(error=>{if(error.code==='ENOENT')return [];throw error;})){if(!/^[a-f0-9]{64}\.json$/.test(name))continue;const j=JSON.parse(await readFile(join(this.root,name),'utf8'));if(j.conversationId===conversationId&&j.connectionId===connectionId)rows.push({id:j.id,status:j.status,createdAt:j.createdAt,changes:j.rows.map(({path,action})=>({path,action})),backupPaths:j.rows.filter(r=>r.backup).map(r=>r.backup)});}return rows.sort((a,b)=>b.createdAt-a.createdAt);}
}

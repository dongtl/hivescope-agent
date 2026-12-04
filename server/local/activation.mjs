import {mkdir,lstat,readdir,open,rename,rm,readFile,writeFile} from 'node:fs/promises';
import {join,dirname,resolve,sep} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {artifactPath,fingerprint} from '../artifacts/store.mjs';
import {fail,digest} from '../core/contracts.mjs';
import {spawn} from 'node:child_process';
import {commandEnv} from '../tools/terminal.mjs';
import {ignored} from './snapshot.mjs';
async function initializeGit(root,signal){await new Promise((resolve,reject)=>{const proc=spawn('git',['-c','core.longpaths=true','-c','core.hooksPath=/dev/null','init','--quiet',root],{env:{...commandEnv(),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'},windowsHide:true,signal,stdio:'ignore'});proc.on('error',reject);proc.on('close',code=>code===0?resolve():reject(Object.assign(Error('WORKSPACE_GIT_INIT_FAILED'),{code:'WORKSPACE_GIT_INIT_FAILED'})));});}
export async function hashLocalFile(path,{blobs,signal}={}){
 const before=await lstat(path);if(!before.isFile()||before.isSymbolicLink())fail('SCOPE_DENIED');const lease=await blobs.transfers.begin({mode:'read',signal});let handle,input;const abort=()=>input?.destroy(lease.signal.reason);
 try{handle=await open(path,'r');if(fingerprint(await handle.stat())!==fingerprint(before))fail('LOCAL_FILE_CHANGED');input=handle.createReadStream({autoClose:false});lease.signal.addEventListener('abort',abort,{once:true});const hash=createHash('sha256');for await(const chunk of input){lease.signal.throwIfAborted();hash.update(chunk);lease.progress(chunk.length);}if(fingerprint(await handle.stat())!==fingerprint(before)||fingerprint(await lstat(path))!==fingerprint(before))fail('LOCAL_FILE_CHANGED');return {digest:hash.digest('hex'),size:before.size};}
 finally{lease.signal.removeEventListener('abort',abort);input?.destroy();await handle?.close();lease.release();}
}
export class LocalActivations{
 constructor(local){this.local=local;this.preparing=new Map();this.instances=new Map();}
 async prepare({conversationId,ref,activationId,signal,inputTree}){
  if(typeof activationId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(activationId))fail('INVALID_COMMAND');const key=activationId+':'+ref.digest;
  const cached=this.instances.get(key);if(cached){cached.assertCurrent();if(inputTree&&cached.baseline.inputTreeDigest!==inputTree.inputTreeDigest)fail('ACTIVATION_INPUT_CHANGED');this.instances.delete(key);this.instances.set(key,cached);return cached;}
  if(this.preparing.has(key)){const current=await this.preparing.get(key);current.assertCurrent();if(inputTree&&current.baseline.inputTreeDigest!==inputTree.inputTreeDigest)fail('ACTIVATION_INPUT_CHANGED');return current;}
  const work=this.create({conversationId,ref,activationId,signal,inputTree});this.preparing.set(key,work);try{const result=await work;this.instances.set(key,result);while(this.instances.size>16)this.instances.delete(this.instances.keys().next().value);return result;}finally{this.preparing.delete(key);}
 }
 async create({conversationId,ref,activationId,signal,inputTree}){
  const entry=this.local.index.get(ref.id);if(!entry||entry.conversationId!==conversationId)fail('SCOPE_DENIED');const connection=this.local.get(conversationId,entry.connectionId),base=resolve(this.local.dataDir,'local/workspaces'),owner=join(base,digest(activationId).slice(0,20),ref.digest.slice(0,20)),root=join(owner,'workspace');let baseline=inputTree||await this.local.manifest(ref);
  signal=signal?AbortSignal.any([signal,this.local.connectionSignal(connection.id)]):this.local.connectionSignal(connection.id);
  let workspace;const assertCurrent=()=>{const current=this.local.get(conversationId,connection.id);if(current.status!=='active')fail('LOCAL_CONNECTION_REVOKED');if(workspace)Object.assign(workspace,{mode:current.mode,allowCommands:current.allowCommands,autoApply:current.autoApply});};signal?.throwIfAborted();assertCurrent();await mkdir(owner,{recursive:true});
  const marker=join(owner,'ready.json');let ready;try{ready=JSON.parse(await readFile(marker,'utf8'));}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  if(!inputTree&&ready?.baselineDigest){await this.local.blobs.verify(ready.baselineDigest,{signal});baseline=JSON.parse((await this.local.blobs.read(ready.baselineDigest)).toString('utf8'));}if(ready?.activationId&&ready.inputTreeDigest!==baseline.inputTreeDigest)fail('ACTIVATION_INPUT_CHANGED');if(ready?.digest!==ref.digest){const temp=join(owner,'preparing-'+randomUUID());await mkdir(temp);try{for(const file of baseline.files){assertCurrent();artifactPath(file.path);await this.local.blobs.copyToFile(file.digest,join(temp,file.path),{signal});}assertCurrent();try{await rename(temp,root);}catch(error){if(!['EEXIST','ENOTEMPTY','EPERM'].includes(error.code))throw error;const actual=resolve(root);if(!actual.startsWith(base+sep)||(await lstat(actual)).isSymbolicLink())fail('SCOPE_DENIED');await rename(actual,join(owner,'quarantine-'+randomUUID()));await rename(temp,root);}await writeFile(marker,JSON.stringify({digest:ref.digest}),{flag:'w'});}finally{const actual=resolve(temp);if(!actual.startsWith(owner+sep))fail('SCOPE_DENIED');await rm(actual,{recursive:true,force:true});}}
  // Never let git walk up from a private copy into HiveScope's own repository.
  try{await lstat(join(root,'.git'));}catch(error){if(error.code!=='ENOENT')throw error;try{await initializeGit(root,signal);}catch(cause){if(cause.code!=='ENOENT')throw cause;await writeFile(join(root,'.git'),'gitdir: .hivescope-git-unavailable\n',{flag:'wx'});}}
  if(!ready?.activationId){const baselineBlob=baseline.inputTreeDigest?await this.local.blobs.put(JSON.stringify(baseline),{maxBytes:32*1024**2,signal}):null;await writeFile(marker,JSON.stringify({digest:ref.digest,ref,baselineDigest:baselineBlob?.digest,inputTreeDigest:baseline.inputTreeDigest,activationId,conversationId,connectionId:connection.id,createdAt:Date.now()}));}
  return workspace={root,owner,conversationId,connectionId:connection.id,ref,baseline,mode:connection.mode,allowCommands:connection.allowCommands,autoApply:connection.autoApply,activationId,assertCurrent};
 }
 async changes(workspace,{signal}={}){
  workspace.assertCurrent();const connection=this.local.get(workspace.conversationId,workspace.connectionId),baseline=new Map(workspace.baseline.files.map(file=>[file.path,file])),seen=new Set(),changes=[];
  const excluded=path=>ignored(path,connection.excludes);
  const visit=async(prefix='')=>{for(const entry of await readdir(join(workspace.root,prefix),{withFileTypes:true})){signal?.throwIfAborted();const path=prefix?prefix+'/'+entry.name:entry.name;if(entry.name==='.git'||excluded(path))continue;if(entry.isSymbolicLink())fail('LOCAL_LINK_CHANGED','工作副本中出现链接，无法作为普通文件提交');artifactPath(path);if(entry.isDirectory())await visit(path);else if(entry.isFile()){seen.add(path);const filePath=join(workspace.root,path),actual=await hashLocalFile(filePath,{blobs:this.local.blobs,signal}),previous=baseline.get(path);if(actual.digest!==previous?.digest){const stored=await this.local.blobs.importFile(filePath,{signal});changes.push({path,action:previous?'modify':'add',baseDigest:previous?.digest||null,digest:stored.digest,size:stored.size,filePath});}}}};
  await visit();for(const file of baseline.values())if(!seen.has(file.path))changes.push({path:file.path,action:'delete',baseDigest:file.digest,digest:null,size:0});workspace.assertCurrent();return changes.sort((a,b)=>a.path.localeCompare(b.path));
 }
}

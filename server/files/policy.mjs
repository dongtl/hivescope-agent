import {existsSync,readFileSync} from 'node:fs';
import {mkdir,open,rename,unlink} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {digest,fail} from '../core/contracts.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
export const fileDefaults=Object.freeze({maxFileBytes:null,maxConversationBytes:null,maxArtifactFileBytes:null,maxCandidateBytes:null,minFreeBytes:512*1024**2,maxTransfers:2,maxReaders:4,maxBatchFiles:1000,maxAttachments:1000,maxCandidateFiles:500,partitionBytes:8*1024**2,operationTimeoutMs:600000,stallTimeoutMs:30000});
const nullable=new Set(['maxFileBytes','maxConversationBytes','maxArtifactFileBytes','maxCandidateBytes']);
const editable=new Set([...nullable,'minFreeBytes']);
const environment={HIVE_FILE_MAX_BYTES:'maxFileBytes',HIVE_CONVERSATION_MAX_BYTES:'maxConversationBytes',HIVE_ARTIFACT_MAX_BYTES:'maxArtifactFileBytes',HIVE_CANDIDATE_MAX_BYTES:'maxCandidateBytes',HIVE_STORAGE_RESERVE_BYTES:'minFreeBytes',HIVE_FILE_IO_CONCURRENCY:'maxTransfers',HIVE_FILE_READ_CONCURRENCY:'maxReaders',HIVE_FILE_BATCH_COUNT:'maxBatchFiles',HIVE_FILE_ATTACHMENT_COUNT:'maxAttachments',HIVE_FILE_IO_TIMEOUT_MS:'operationTimeoutMs',HIVE_FILE_STALL_TIMEOUT_MS:'stallTimeoutMs'};
function values(input){
 if(!input||typeof input!=='object'||Array.isArray(input))fail('INVALID_FILE_POLICY','文件策略格式无效');
 const out={};for(const [key,value] of Object.entries(input)){
  if(!Object.hasOwn(fileDefaults,key))fail('INVALID_FILE_POLICY','不支持的文件策略字段');
  if(nullable.has(key)&&(value===null||value===0)){out[key]=null;continue;}
  if(!Number.isSafeInteger(value)||value<(key==='minFreeBytes'?0:1))fail('INVALID_FILE_POLICY','额度和预算需要使用有效的非负整数');
  if(['maxTransfers','maxReaders'].includes(key)&&value>128||['maxBatchFiles','maxAttachments','maxCandidateFiles'].includes(key)&&value>100000||key.endsWith('TimeoutMs')&&value>86400000)fail('INVALID_FILE_POLICY','文件资源预算超出支持范围');
  out[key]=value;
 }return out;
}
export class FilePolicy{
 constructor(dataDir,{overrides={},env=process.env}={}){
  this.path=join(resolve(dataDir),'settings/files.json');this.base={...fileDefaults};this.version=0;this.tail=Promise.resolve();this.closed=false;
  if(existsSync(this.path)){
   let saved;try{saved=JSON.parse(readFileSync(this.path,'utf8'));}catch{fail('FILE_POLICY_CORRUPT','存储设置文件无法读取');}
   if(saved.schema!==1||!Number.isSafeInteger(saved.version)||saved.version<0)fail('FILE_POLICY_CORRUPT','存储设置版本无效');
   Object.assign(this.base,values(saved.policy));this.version=saved.version;this.lastCommand=saved.lastCommand;
  }
  const launch={};for(const [name,key] of Object.entries(environment))if(env[name]!==undefined){const text=String(env[name]).trim();if(!/^\d+$/.test(text)&&!(nullable.has(key)&&text===''))fail('INVALID_FILE_POLICY','启动文件策略 '+name+' 无效');launch[key]=nullable.has(key)&&!text?null:Number(text);}
  this.overrides={...values(launch),...values(Object.fromEntries(Object.entries(overrides).filter(([,v])=>v!==undefined)))};this.refresh();
 }
 refresh(){this.policy=Object.freeze({...this.base,...this.overrides});}
 snapshot(){return {version:this.version,policy:{...this.policy},lockedFields:Object.keys(this.overrides).sort()};}
 budgets(){return {operationTimeoutMs:this.policy.operationTimeoutMs,stallTimeoutMs:this.policy.stallTimeoutMs,mcpTimeoutMs:this.policy.operationTimeoutMs+50000,nativeTurnTimeoutMs:this.policy.operationTimeoutMs+120000};}
 save(input){const operation=this.tail.then(()=>this.commit(input));this.tail=operation.catch(()=>{});return operation;}
 async commit({version,clientId,policy}={}){
  if(this.closed)fail('RUNTIME_CLOSING','存储设置正在关闭');clientIdentity(clientId);const patch=values(policy),requestDigest=digest({version,policy:patch});
  if(this.lastCommand?.clientId===clientId){if(this.lastCommand.digest!==requestDigest)fail('IDEMPOTENCY_CONFLICT','同一操作编号不能用于不同设置');return this.snapshot();}
  if(version!==this.version)fail('POLICY_CHANGED','存储设置已在其它窗口变化，请重新加载后再保存');
  const base={...this.base};for(const [key,value] of Object.entries(patch)){
   if(Object.hasOwn(this.overrides,key)){if(value!==this.policy[key])fail('POLICY_LOCKED','此额度由启动配置管理');continue;}
   if(!editable.has(key)){if(value!==this.policy[key])fail('INVALID_FILE_POLICY','此资源预算需要在启动配置中调整');continue;}base[key]=value;
  }
  const next={schema:1,version:this.version+1,policy:base,lastCommand:{clientId,digest:requestDigest}},temp=this.path+'.'+randomUUID()+'.tmp';await mkdir(dirname(this.path),{recursive:true});let handle;
  try{handle=await open(temp,'wx');await handle.writeFile(JSON.stringify(next,null,2)+'\n');await handle.sync();await handle.close();handle=null;await rename(temp,this.path);}
  finally{await handle?.close();await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  this.base=base;this.version=next.version;this.lastCommand=next.lastCommand;this.refresh();return this.snapshot();
 }
 async close(){await this.tail;this.closed=true;}
}

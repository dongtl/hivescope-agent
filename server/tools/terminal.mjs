import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdir,open,readFile,rename,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {digest,fail} from '../core/contracts.mjs';
import {CapacityGate} from '../core/resources.mjs';
import {resolveScopedPath} from './scope.mjs';
import {harnessPython} from '../harness.mjs';
import {saveJournal as save} from '../local/journal.mjs';
const worker=fileURLToPath(new URL('./terminal_worker.py',import.meta.url));
export const commandEnv=()=>({...Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),PYTHONUTF8:'1'});
const text=buffer=>new TextDecoder('utf8').decode(buffer,{stream:true});
export class TerminalRunner extends EventEmitter{
 constructor({dataDir,blobs,python}){super();this.root=join(dataDir,'local/terminal');this.blobs=blobs;this.python=python;this.gate=new CapacityGate(2);this.live=new Map();this.closed=false;}
 logRoot(owner){return join(this.root,digest(owner));}
 run(input){
  if(this.closed)fail('RUNTIME_CLOSING');if(this.recoveryIssues?.length)fail('RECONCILE_REQUIRED','遗留命令进程尚未确认停止');input.workspace.assertCurrent();if(!input.workspace.allowCommands)fail('TERMINAL_NOT_AUTHORIZED','此连接尚未授权执行命令');
  if(typeof input.operationId!=='string'||!input.operationId||input.operationId.length>128||typeof input.owner!=='string'||!input.owner||typeof input.command!=='string'||!input.command.trim()||Buffer.byteLength(input.command)>65536)fail('INVALID_TOOL_INPUT');
  const timeoutMs=input.timeoutMs??120000;if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)fail('INVALID_TOOL_INPUT');
  const id=digest([input.owner,input.operationId]),requestDigest=digest({command:input.command,cwd:input.cwd??'workspace',timeoutMs,connectionId:input.workspace.connectionId}),previous=this.live.get(id);if(previous){if(previous.digest!==requestDigest)fail('IDEMPOTENCY_CONFLICT');return previous.promise;}
  const controller=new AbortController(),signal=input.signal?AbortSignal.any([input.signal,controller.signal]):controller.signal,entry={id,digest:requestDigest,controller,connectionId:input.workspace.connectionId,owner:input.owner};this.live.set(id,entry);
  entry.promise=Promise.resolve().then(()=>this.perform(input,entry,signal,timeoutMs));void entry.promise.finally(()=>{if(!entry.quarantined)this.live.delete(id);}).catch(()=>{});return entry.promise;
 }
 async stopJob(jobName,identity={}){
  return new Promise(resolve=>{const proc=spawn(this.python||harnessPython(),['-B',worker],{env:commandEnv(),windowsHide:true,stdio:['pipe','pipe','pipe']});let output='',error;const timer=setTimeout(()=>{error=true;proc.kill();},10000);proc.stdout.setEncoding('utf8').on('data',chunk=>{if(output.length<4096)output+=chunk;});proc.stderr.on('data',()=>{});proc.on('error',()=>{error=true;});proc.on('close',()=>{clearTimeout(timer);try{resolve(error?{stopConfirmed:false}:JSON.parse(output));}catch{resolve({stopConfirmed:false});}});proc.stdin.on('error',()=>{});proc.stdin.end(JSON.stringify({stop:true,jobName,pid:identity.pid,processStart:identity.processStart})+'\n');});
 }
 async perform(input,entry,signal,timeoutMs){
  const folder=this.logRoot(input.owner);await mkdir(folder,{recursive:true});const logFile=join(folder,entry.id+'.log'),metaFile=join(folder,entry.id+'.json');let saved;try{saved=JSON.parse(await readFile(metaFile,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  if(saved){if(saved.digest!==entry.digest)fail('IDEMPOTENCY_CONFLICT');if(saved.state==='finished')return {...saved.result,logFile};fail('EFFECT_UNKNOWN','前一次命令需要先核对，不能重复执行');}
  const permit=await this.gate.acquire(entry.id,{signal});let handle,proc,timer,stopPromise,processError,completion,ioError,contained=false,closed,stdout=Buffer.alloc(0),stderr=Buffer.alloc(0),totalStdout=0,totalStderr=0,cancelled=false,timedOut=false,started=false;
  const startedAt=Date.now(),jobName='Local\\HiveScope-'+digest([this.root,entry.id,randomUUID()]);entry.jobName=jobName;entry.permit=permit;
  const stop=()=>{if(!stopPromise)stopPromise=(async()=>{if(!proc)return {stopConfirmed:true};if(!contained){proc.kill();await closed;return this.stopJob(jobName,entry);}const stopped=await this.stopJob(jobName,entry);if(!stopped.stopConfirmed)proc.kill();return stopped;})();return stopPromise;};
  const abort=()=>{cancelled=true;void stop();};signal.addEventListener('abort',abort,{once:true});
  try{
   signal.throwIfAborted();input.workspace.assertCurrent();const requested=input.cwd??'workspace';if(!/^(?:workspace|candidate)(?:\/[^\x00-\x1f]*)?$/.test(requested))fail('OUT_OF_SCOPE');
   const namespace=requested.split('/')[0],root=namespace==='candidate'?input.candidateRoot:input.workspace.root;if(!root)fail('OUT_OF_SCOPE');const cwd=await resolveScopedPath({readRoots:{[namespace]:root}},requested,'read');
   signal.throwIfAborted();handle=await open(logFile,'wx');const startMeta={version:2,state:'started',digest:entry.digest,jobName,owner:input.owner,operationId:input.operationId,connectionId:entry.connectionId,conversationId:input.workspace.conversationId,command:input.command,cwd:input.cwd||'workspace',startedAt};await save(metaFile,startMeta);
   if(!signal.aborted){
    proc=spawn(this.python||harnessPython(),['-B',worker],{env:commandEnv(),windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});closed=new Promise(resolve=>{proc.on('error',error=>{processError=error;});proc.once('close',(code,termination)=>resolve({code,termination}));});
    proc.stderr.on('data',()=>{});proc.stdin.on('error',()=>{});proc.stdin.write(JSON.stringify({command:input.command,cwd,jobName})+'\n');timer=setTimeout(()=>{timedOut=true;void stop();},timeoutMs);timer.unref();if(signal.aborted)abort();
    let pending='';try{for await(const chunk of proc.stdout){pending+=chunk.toString('utf8');if(pending.length>131072)fail('TERMINAL_PROTOCOL_LIMIT');let boundary;while((boundary=pending.indexOf('\n'))>=0){const packet=JSON.parse(pending.slice(0,boundary));pending=pending.slice(boundary+1);
     if(packet.kind==='contained'){contained=true;entry.pid=packet.workerPid;entry.processStart=packet.processStart;await save(metaFile,{...startMeta,pid:entry.pid,processStart:entry.processStart});if(signal.aborted||timedOut)await stop();else{input.workspace.assertCurrent();started=true;proc.stdin.write('{"start":true}\n');}}
     else if(packet.kind==='output'){const bytes=Buffer.from(packet.bytes,'base64'),channel=packet.channel==='stderr'?'stderr':'stdout';if(channel==='stdout'){totalStdout+=bytes.length;if(stdout.length<32768)stdout=Buffer.concat([stdout,bytes.subarray(0,32768-stdout.length)]);}else{totalStderr+=bytes.length;if(stderr.length<16384)stderr=Buffer.concat([stderr,bytes.subarray(0,16384-stderr.length)]);}
      const lease=await this.blobs.transfers.begin({bytes:bytes.length,signal});try{await handle.writeFile(bytes);lease.progress(bytes.length);}finally{lease.release();}
      this.emit('output',{owner:input.owner,conversationId:input.workspace.conversationId,connectionId:entry.connectionId,stdout:text(stdout),stderr:text(stderr),bytes:totalStdout+totalStderr,logPath:'logs/'+entry.id+'.log'});
     }else if(packet.kind==='completed')completion=packet;else if(packet.kind==='error')ioError=Object.assign(Error(packet.code),{code:packet.code});
    }}}catch(error){if(!signal.aborted)ioError=error;await stop();}
    await closed;
   }else cancelled=true;
   const stopped=proc?(stopPromise?await stopPromise:await stop()):{stopConfirmed:true};
   if(!stopped.stopConfirmed){entry.quarantined=true;fail('RECONCILE_REQUIRED','命令进程树尚未确认结束');}
   const result={exitCode:completion?.exitCode??null,stdout:text(stdout),stderr:text(stderr),truncated:totalStdout>stdout.length||totalStderr>stderr.length,cancelled:cancelled||signal.aborted,timedOut,stopConfirmed:true,logPath:'logs/'+entry.id+'.log',durationMs:Date.now()-startedAt,...(processError||ioError?{errorCode:ioError?.code||'TERMINAL_PROCESS_FAILED'}:{}),started};
   await handle.sync();await save(metaFile,{state:'finished',digest:entry.digest,result,connectionId:entry.connectionId,conversationId:input.workspace.conversationId,owner:input.owner,operationId:input.operationId,command:input.command,cwd:input.cwd||'workspace',startedAt});return {...result,logFile};
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);if(proc&&!completion&&!stopPromise){const stopped=await stop();if(!stopped.stopConfirmed)entry.quarantined=true;}await handle?.close();if(!entry.quarantined)permit.release();}
 }
 async cancelConnection(connectionId){const jobs=[...this.live.values()].filter(job=>job.connectionId===connectionId);for(const job of jobs)job.controller.abort();await Promise.allSettled(jobs.map(job=>job.promise));if(jobs.some(j=>j.quarantined))fail('RECONCILE_REQUIRED');}
 recover(){if(this.recovering)return this.recovering;const work=this.performRecovery();this.recovering=work;return work.finally(()=>{this.recovering=null;});}
 async performRecovery(){
  for(const entry of [...this.live.values()].filter(e=>e.quarantined)){const stopped=await this.stopJob(entry.jobName,entry);if(stopped.stopConfirmed){entry.permit.release();this.live.delete(entry.id);}}
  this.recoveryIssues=[];for(const owner of await readdir(this.root,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;})){if(!owner.isDirectory()||owner.isSymbolicLink())continue;
   for(const name of await readdir(join(this.root,owner.name))){if(!/^[a-f0-9]{64}\.json$/.test(name)||this.live.has(name.slice(0,-5)))continue;const file=join(this.root,owner.name,name),m=JSON.parse(await readFile(file,'utf8'));if(m.state!=='started'&&!(m.state==='unknown'&&!m.result?.stopConfirmed))continue;
    const stopped=process.platform==='win32'||m.version===2?await this.stopJob(m.jobName,m):{stopConfirmed:false};if(!stopped.stopConfirmed)this.recoveryIssues.push({file,jobName:m.jobName});
    await save(file,{...m,state:'unknown',result:{exitCode:null,cancelled:true,stopConfirmed:stopped.stopConfirmed,errorCode:'OWNER_LOST',logPath:'logs/'+name.slice(0,-5)+'.log',stdout:'',stderr:'服务异常退出；已接收的输出保留在完整日志。'}});
   }
  }return {issues:this.recoveryIssues.length};
 }
 async close(){this.closed=true;this.gate.close();const jobs=[...this.live.values()];for(const job of jobs)job.controller.abort();await Promise.allSettled(jobs.map(job=>job.promise));if(this.recoveryIssues?.length||[...this.live.values()].some(j=>j.quarantined))await this.recover();if(this.recoveryIssues?.length||[...this.live.values()].some(j=>j.quarantined))fail('RECONCILE_REQUIRED');}
}

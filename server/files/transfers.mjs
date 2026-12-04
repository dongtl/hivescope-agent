import {statfs,stat} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {CapacityGate} from '../core/resources.mjs';
import {fail} from '../core/contracts.mjs';
export class FileTransfers{
 constructor({dataDir,policy,diskProbe}={}){
  this.dataDir=dataDir;this.policy=policy;this.diskProbe=diskProbe|| (async(root=dataDir)=>{const s=await statfs(root);return s.bavail*s.bsize;});
  this.writes=new CapacityGate(policy.policy.maxTransfers);this.reads=new CapacityGate(policy.policy.maxReaders);this.leases=new Map();this.reservations=Promise.resolve();this.closed=false;
 }
 reserved(){return [...this.leases.values()].reduce((n,l)=>n+l.remaining,0);}
 async stats(){const availableBytes=await this.diskProbe(),reservedBytes=this.reserved();return {availableBytes,reservedBytes,usableBytes:Math.max(0,availableBytes-reservedBytes-this.policy.policy.minFreeBytes),activeWrites:this.writes.active.size,queuedWrites:this.writes.queue.length,activeReads:this.reads.active.size,queuedReads:this.reads.queue.length};}
 reserve(lease,bytes){
  const operation=this.reservations.then(async()=>{lease.signal.throwIfAborted();if(!Number.isSafeInteger(bytes)||bytes<0||lease.mode==='read')fail('INVALID_FILE_POLICY','文件预约长度无效');const reservedBeforeProbe=[...this.leases.values()].filter(l=>l.volume===lease.volume).reduce((n,l)=>n+l.remaining,0),free=await this.diskProbe(lease.storageRoot);lease.signal.throwIfAborted();if(free-reservedBeforeProbe-bytes<lease.policy.minFreeBytes)fail('FILE_STORAGE_FULL','可用磁盘空间不足，无法保留设置要求的余量');lease.remaining+=bytes;});
  this.reservations=operation.catch(()=>{});return operation;
 }
 async begin({bytes=0,signal,owner,mode='write',storageRoot=this.dataDir,recovery=false}={}){
  if(this.closed)fail('RUNTIME_CLOSING','文件服务正在关闭');if(!['read','write'].includes(mode))fail('INVALID_FILE_POLICY');
  const controller=new AbortController(),key=randomUUID(),volume=String((await stat(storageRoot)).dev),lease={key,mode,owner,controller,storageRoot,volume,policy:{...this.policy.policy,...(recovery?{minFreeBytes:0}:{})},remaining:0};lease.signal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let finish,permit,totalTimer,stallTimer,released=false;lease.settled=new Promise(resolve=>finish=resolve);
  const armStall=()=>{clearTimeout(stallTimer);stallTimer=setTimeout(()=>controller.abort(Object.assign(new Error('文件操作长时间没有字节进展'),{name:'TimeoutError',code:'FILE_IO_STALLED'})),lease.policy.stallTimeoutMs);stallTimer.unref();};
  lease.reserve=n=>this.reserve(lease,n);
  lease.progress=n=>{lease.signal.throwIfAborted();if(!Number.isSafeInteger(n)||n<0||mode==='write'&&n>lease.remaining)fail('FILE_RESERVATION_MISSING','写入字节未完成空间预约');if(mode==='write')lease.remaining-=n;if(n>0)armStall();};
  lease.release=()=>{if(released)return;released=true;clearTimeout(totalTimer);clearTimeout(stallTimer);lease.remaining=0;permit?.release();this.leases.delete(key);finish();};
  this.leases.set(key,lease);
  totalTimer=setTimeout(()=>controller.abort(Object.assign(new Error('文件操作超出总时间预算'),{name:'TimeoutError',code:'FILE_IO_TIMEOUT'})),lease.policy.operationTimeoutMs);totalTimer.unref();
  try{
   if(mode==='write')await lease.reserve(bytes);
   permit=await(mode==='read'?this.reads:this.writes).acquire(key,{signal:lease.signal,runId:owner});lease.signal.throwIfAborted();
   armStall();return lease;
  }catch(e){const failure=lease.signal.aborted?lease.signal.reason:e;lease.release();throw failure;}
 }
 close(){if(this.closing)return this.closing;this.closed=true;this.writes.close();this.reads.close();const leases=[...this.leases.values()];for(const l of leases)l.controller.abort();this.closing=Promise.allSettled(leases.map(l=>l.settled));return this.closing;}
}

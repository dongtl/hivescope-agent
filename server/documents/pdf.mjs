import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {CapacityGate} from '../core/resources.mjs';
import {harnessPython} from '../harness.mjs';
import {digest,fail} from '../core/contracts.mjs';
export class PdfDocuments{
 constructor({blobs,dataDir,python}){this.blobs=blobs;this.root=join(dataDir,'core/documents');this.python=python;this.gate=new CapacityGate(2);this.operations=new Map();this.closed=false;}
 async inspect(hash,{signal}={}){
  signal?.throwIfAborted();await this.blobs.verify(hash,{signal});const path=join(this.root,hash+'.json');
  try{const saved=JSON.parse(await readFile(path,'utf8'));if(saved.version===2&&saved.checksum===digest(saved.result)&&saved.result.extractor==='pypdf-7.2.0/v2')return saved.result;}catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  const result=await this.run({op:'inspect',path:this.blobs.path(hash)},{signal});await mkdir(this.root,{recursive:true});const temp=path+'.'+randomUUID()+'.tmp';try{await writeFile(temp,JSON.stringify({version:2,result,checksum:digest(result)}),{flag:'wx'});await rename(temp,path);}finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}return result;
 }
 async read(hash,{view='pages',page=1,offset=0,length=32768,limit=1,signal}={}){
  if(!['outline','pages'].includes(view)||![page,offset,length,limit].every(Number.isSafeInteger)||page<1||offset<0||length<1||length>65536||limit<1||limit>8)fail('INVALID_DOCUMENT_RANGE','文档分页范围无效');
  await this.inspect(hash,{signal});if(view==='outline')return this.run({op:'outline',path:this.blobs.path(hash),offset},{signal});
  return this.run({op:'read',path:this.blobs.path(hash),page,offset,length,limit},{signal});
 }
 run(input,{signal}={}){if(this.closed)fail('RUNTIME_CLOSING');const id=randomUUID(),controller=new AbortController(),combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal,promise=this.perform(id,input,combined);this.operations.set(id,{controller,promise});void promise.finally(()=>this.operations.delete(id)).catch(()=>{});return promise;}
 async perform(id,input,signal){
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(60000)]),permit=await this.gate.acquire(id,{signal:deadline});
  try{return await new Promise((resolve,reject)=>{const env=Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));env.PYTHONUTF8='1';const proc=spawn(this.python||process.env.HIVE_PDF_PYTHON||harnessPython(),['-B',fileURLToPath(new URL('./pdf_worker.py',import.meta.url))],{env,signal:deadline,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',bytes=0,error;
   proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>{bytes+=Buffer.byteLength(chunk);if(bytes>1024**2){error=Object.assign(Error('PDF输出超过解析预算'),{code:'PDF_OUTPUT_LIMIT'});proc.kill();}else stdout+=chunk;});proc.stderr.on('data',()=>{});proc.on('error',value=>{error=value;});proc.on('close',code=>{if(error)return reject(error);try{const result=JSON.parse(stdout);if(result.error)return reject(Object.assign(Error(result.error),{code:result.error}));if(code!==0||!result.result)fail('PDF_PROCESS_FAILED');resolve(result.result);}catch(value){reject(value.code?value:Object.assign(Error('PDF解析进程无法完成'),{code:'PDF_PROCESS_FAILED'}));}});proc.stdin.on('error',()=>{});proc.stdin.end(JSON.stringify(input));
  });}finally{permit.release();}
 }
 async close(){this.closed=true;this.gate.close();const operations=[...this.operations.values()];for(const item of operations)item.controller.abort();await Promise.allSettled(operations.map(item=>item.promise));}
}

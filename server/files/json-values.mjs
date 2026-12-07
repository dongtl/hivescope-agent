import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {parser} from 'stream-json';
import {fail} from '../core/contracts.mjs';

// Untrusted generated JSON is parsed with bounded chunks, no assembled objects,
// a depth limit, and a separate V8 heap. Only the two compared fields leave it.
// The evaluated bootstrap imports only this trusted module URL; generated JSON stays in postMessage chunks.
// This accepts stdin hosts while retaining Node's own inherited-option and permission handling.
export async function numericJsonValues(input,{signal,timeoutMs=600000}={}){
 const source=await input,worker=new Worker('import('+JSON.stringify(import.meta.url)+')',{eval:true,workerData:{numericFields:true},resourceLimits:{maxOldGenerationSizeMb:32,maxYoungGenerationSizeMb:8}});let waiter,sequence=0,failed;
 const rejectAll=error=>{failed=error;waiter?.reject(error);waiter=null;};
 worker.on('message',message=>{if(message.error){rejectAll(Object.assign(new Error(message.error),{code:'INVALID_SUMMARY'}));return;}if(waiter&&message.id===waiter.id){const active=waiter;waiter=null;active.resolve(message.value);}});worker.on('error',rejectAll);worker.on('exit',code=>{if(code!==0)rejectAll(Object.assign(new Error('JSON parser exited'),{code:'INVALID_SUMMARY'}));});
 const abort=()=>{source.destroy?.(signal?.reason);rejectAll(signal?.reason||new DOMException('JSON verification cancelled','AbortError'));void worker.terminate();};signal?.addEventListener('abort',abort,{once:true});const timer=setTimeout(abort,timeoutMs);timer.unref();
 const send=(op,chunk)=>{if(failed)return Promise.reject(failed);signal?.throwIfAborted();return new Promise((resolve,reject)=>{waiter={id:++sequence,resolve,reject};worker.postMessage({id:sequence,op,chunk});});};
 try{signal?.throwIfAborted();for await(const value of source){const bytes=Buffer.isBuffer(value)?value:Buffer.from(value);for(let offset=0;offset<bytes.length;offset+=65536)await send('chunk',bytes.subarray(offset,offset+65536));}return await send('end');}
 finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);source.destroy?.();await worker.terminate();}
}
if(!isMainThread&&workerData?.numericFields){
 const stream=parser.asStream({packValues:false,streamValues:true,maxDepth:128}),result={};let depth=0,key='',inKey=false,selected=null,number='',readingNumber=false,lastId,errored=false;
 const error=e=>{if(!errored){errored=true;parentPort.postMessage({error:e.message||'INVALID_SUMMARY'});}};
 stream.on('data',token=>{try{
  const {name,value}=token;
  if(name==='startObject'||name==='startArray'){if(depth===0&&name!=='startObject')fail('INVALID_SUMMARY');if(depth===1&&selected){delete result[selected];selected=null;}depth++;}
  else if(name==='endObject'||name==='endArray')depth--;
  else if(name==='startKey'){inKey=depth===1;key='';}
  else if(name==='stringChunk'&&inKey){if(key.length<=6)key+=value;}
  else if(name==='endKey'){if(inKey){selected=['count','sum'].includes(key)?key:null;if(selected)delete result[selected];}inKey=false;}
  else if(name==='startNumber'){readingNumber=depth===1&&Boolean(selected);number='';}
  else if(name==='numberChunk'&&readingNumber){if(number.length+value.length>1024*1024)fail('INVALID_SUMMARY','Numeric value too long');number+=value;}
  else if(name==='endNumber'){if(readingNumber&&Number.isFinite(Number(number)))result[selected]=Number(number);readingNumber=false;selected=null;}
  else if(depth===1&&['startString','nullValue','trueValue','falseValue'].includes(name)){if(selected)delete result[selected];selected=null;}
 }catch(e){error(e);stream.destroy(e);}});
 stream.on('error',error);stream.on('end',()=>{if(!errored)parentPort.postMessage({id:lastId,value:result});});
 parentPort.on('message',message=>{lastId=message.id;if(errored)return;if(message.op==='end')stream.end();else stream.write(Buffer.from(message.chunk),err=>{if(err)error(err);else parentPort.postMessage({id:message.id});});});
}

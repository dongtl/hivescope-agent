import http from 'node:http';
import {once} from 'node:events';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

/** Activation-only model transport. The configured provider and credentials
 * stay server-side; model bodies are streamed without logging or truncation. */
export async function createRequestProxy({upstreamBaseURL,apiKey,getRequest,acquire,onStart=()=>{},onFinish=()=>{}}){
 const target=new URL(upstreamBaseURL);
 if(!['https:','http:'].includes(target.protocol)||target.username||target.password||target.search||target.hash)throw Error('Invalid configured model endpoint');
 const token='hive-model-'+randomUUID(),active=new Set();let closing=false;
 const server=http.createServer(async(req,res)=>{
  let permit,work,started=false,status=0;
  const controller=new AbortController();
  const reject=(code,message)=>{req.resume();res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:{message}}));};
  try{
   const supplied=Buffer.from(req.headers['x-api-key']||req.headers.authorization?.replace(/^Bearer /i,'')||''),expected=Buffer.from(token);
   if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return reject(401,'Invalid activation model token');
   const path=new URL(req.url,'http://127.0.0.1');
   if(req.method!=='POST'||!['/messages','/v1/messages','/chat/completions','/v1/chat/completions'].includes(path.pathname)||path.search)return reject(404,'Configured model operations only');
   const current=getRequest();if(closing||!current||current.cancelled)return reject(409,'No active authorized model input');
   if(!apiKey)return reject(503,'The configured model provider is not connected');
   (current.permissionContext?.assertModelCurrent||current.permissionContext?.assertCurrent)?.();
   let done;work={id:'model-'+randomUUID(),requestId:current.requestId,controller,startedAt:0,done:new Promise(r=>done=r),resolve:()=>done()};active.add(work);
   res.once('close',()=>{if(!res.writableFinished)controller.abort();});req.once('aborted',()=>controller.abort());
   const signals=[controller.signal,...(current.signal?[current.signal]:[])],signal=signals.length===1?signals[0]:AbortSignal.any(signals);
   permit=await acquire?.({id:work.id,signal,requestId:current.requestId,context:current.permissionContext});
   signal.throwIfAborted();if(getRequest()!==current||current.cancelled)throw Error('Model input changed before request admission');(current.permissionContext?.assertModelCurrent||current.permissionContext?.assertCurrent)?.();
   const destination=new URL(target);destination.pathname=target.pathname.replace(/\/$/,'')+path.pathname;
   const headers={'content-type':req.headers['content-type']||'application/json'};
   for(const name of ['anthropic-version','anthropic-beta','accept'])if(typeof req.headers[name]==='string')headers[name]=req.headers[name];
   if(req.headers['x-api-key'])headers['x-api-key']=apiKey;else headers.authorization='Bearer '+apiKey;
   work.startedAt=Date.now();started=true;onStart({id:work.id,requestId:work.requestId});
   const response=await fetch(destination,{method:'POST',headers,body:req,duplex:'half',signal,redirect:'error'});status=response.status;
   res.writeHead(status,{'Content-Type':response.headers.get('content-type')||'application/json','Cache-Control':'no-store'});
   if(response.body)await pipeline(Readable.fromWeb(response.body),res,{signal});else res.end();
  }catch{
   if(!res.destroyed&&!res.headersSent)reject(502,'The authorized model request could not be completed');else if(!res.destroyed)res.destroy();
  }finally{
   permit?.release();if(started)onFinish({id:work.id,requestId:work.requestId,status,durationMs:Date.now()-work.startedAt});
   if(work){active.delete(work);work.resolve();}
  }
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {url:'http://127.0.0.1:'+server.address().port,token,async whenIdle(requestId){await Promise.all([...active].filter(r=>r.requestId===requestId).map(r=>r.done));},async close(){closing=true;for(const r of active)r.controller.abort();server.closeAllConnections();await new Promise(r=>server.close(r));await Promise.all([...active].map(r=>r.done));}};
}

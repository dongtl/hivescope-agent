import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {CapacityGate} from '../server/core/resources.mjs';
const module=await import('../server/harness/request-proxy.mjs').catch(()=>null);
async function until(check){for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,5));}assert.fail('Expected relay state did not arrive');}

test('native_root_and_child_model_requests_share_the_actual_global_gate_and_cancel_cleanly',async()=>{
 assert.ok(module?.createRequestProxy,'Gate actual native model HTTP requests rather than reserving one permit for an entire SDK root');
 const received=[],releases=[];let active=0,peak=0;
 const upstream=http.createServer(async(req,res)=>{for await(const c of req){};received.push({path:req.url,key:req.headers['x-api-key']});active++;peak=Math.max(peak,active);await new Promise(r=>releases.push(r));active--;res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 const gate=new CapacityGate(1),events=[],current={requestId:'root-input'};
 const proxy=await module.createRequestProxy({upstreamBaseURL:'http://127.0.0.1:'+upstream.address().port+'/provider',apiKey:'provider-credential-fixture',getRequest:()=>current,acquire:({id,signal})=>gate.acquire(id,{signal}),onStart:r=>events.push(['start',r.id]),onFinish:r=>events.push(['finish',r.id])});
 const third=new AbortController(),call=signal=>fetch(proxy.url+'/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':proxy.token},body:'{"model":"fixture"}',signal}).then(r=>r.json()).then(value=>({value}),error=>({error}));
 try{
  const a=call(),b=call(),c=call(third.signal);await until(()=>received.length===1&&gate.counts().queued===2);
  third.abort();await c;await until(()=>gate.counts().queued===1);assert.equal(received.length,1);
  releases.shift()();await until(()=>received.length===2);releases.shift()();await Promise.all([a,b]);await proxy.whenIdle('root-input');
  assert.equal(peak,1);assert.deepEqual(received.map(r=>r.path),['/provider/v1/messages','/provider/v1/messages']);assert.ok(received.every(r=>r.key==='provider-credential-fixture'));assert.equal(JSON.stringify(received).includes(proxy.token),false);
  assert.equal(events.filter(e=>e[0]==='start').length,2);assert.equal(events.filter(e=>e[0]==='finish').length,2);assert.equal(gate.counts().active,0);assert.equal(gate.counts().queued,0);
 }finally{for(const release of releases)release();await proxy.close();gate.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});

test('native_model_transport_rejects_wrong_tokens_and_unowned_background_requests',async()=>{
 assert.ok(module?.createRequestProxy);
 let requests=0;const upstream=http.createServer((_req,res)=>{requests++;res.end('{}');});upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 const proxy=await module.createRequestProxy({upstreamBaseURL:'http://127.0.0.1:'+upstream.address().port,apiKey:'provider-fixture',getRequest:()=>null});
 try{const send=key=>fetch(proxy.url+'/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':key},body:'{}'});assert.equal((await send('wrong')).status,401);assert.equal((await send(proxy.token)).status,409);assert.equal(requests,0);}finally{await proxy.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});

import {observeModelAdmissions} from '../server/harness/model-activity.mjs';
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

test('model_queue_observations_close_cancelled_requests_without_claiming_upstream_execution',async()=>{
 let upstreamCalls=0;const upstream=http.createServer((_req,res)=>{upstreamCalls++;res.end('{}');});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 const gate=new CapacityGate(1),held=await gate.acquire('occupied'),events=[],controller=new AbortController();
 const observation=observeModelAdmissions(({id,signal})=>gate.acquire(id,{signal}),{queued:r=>events.push(['queued',r]),cancelled:r=>events.push(['cancelled',r])});
 const proxy=await module.createRequestProxy({upstreamBaseURL:'http://127.0.0.1:'+upstream.address().port,apiKey:'private-provider-fixture',getRequest:()=>({requestId:'queued-input'}),acquire:observation.acquire,onStart:r=>{observation.started(r);events.push(['started',r]);}});
 let pending;
 try{
  pending=fetch(proxy.url+'/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':proxy.token},body:'{"message":"private-request-body"}',signal:controller.signal}).catch(error=>error);
  await until(()=>gate.counts().queued===1);
  assert.equal(events.filter(e=>e[0]==='queued').length,1,'A queued admission is observable before any upstream request');
  assert.equal(events.filter(e=>e[0]==='started').length,0);
  controller.abort();await pending;await until(()=>events.some(e=>e[0]==='cancelled'));await proxy.whenIdle('queued-input');
  assert.equal(upstreamCalls,0);assert.equal(gate.counts().queued,0);
  assert.equal(events[0][1].id,events.at(-1)[1].id);
  assert.ok(!JSON.stringify(events).includes('private-provider-fixture'));assert.ok(!JSON.stringify(events).includes('private-request-body'));
 }finally{controller.abort();await pending;held.release();await proxy.close();gate.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});
test('external admission observation settles a denied post-admission request and preserves a successful transport',async()=>{
 let upstreamCalls=0,released=0,deny=true,current={requestId:'admission-boundary'},proxy;const events=[],upstream=http.createServer((_req,res)=>{upstreamCalls++;res.end('{}');});upstream.listen(0,'127.0.0.1');await once(upstream,'listening');const observation=observeModelAdmissions(async()=>{if(deny)current=null;return {release(){released++;}};},{queued:r=>events.push(['queued',r.id]),cancelled:r=>events.push(['cancelled',r.id])});
 try{proxy=await module.createRequestProxy({upstreamBaseURL:'http://127.0.0.1:'+upstream.address().port,apiKey:'fixed-private-fixture',getRequest:()=>current,acquire:observation.acquire,onStart:r=>{observation.started(r);events.push(['started',r.id]);},onFinish:r=>events.push(['finished',r.id])});const send=()=>fetch(proxy.url+'/v1/messages',{method:'POST',headers:{'content-type':'application/json','x-api-key':proxy.token},body:'{}'});assert.equal((await send()).status,502);await proxy.whenIdle('admission-boundary');assert.equal(upstreamCalls,0);assert.equal(released,1);assert.deepEqual(events.map(e=>e[0]),['queued','cancelled']);deny=false;current={requestId:'successful-boundary'};assert.equal((await send()).status,200);await proxy.whenIdle('successful-boundary');assert.equal(upstreamCalls,1);assert.equal(released,2);assert.deepEqual(events.map(e=>e[0]),['queued','cancelled','queued','started','finished']);}finally{await proxy?.close();upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});

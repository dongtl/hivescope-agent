import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import { conversationApp } from './helpers/conversation-app.mjs';

const send=async(f,id,text)=>{await f.service.sendMessage(id,{clientId:'project-context-'+crypto.randomUUID(),text});await f.service.whenIdle(id);return f.service.snapshot(id);};

test('proposed project decisions stay out of model context until exact-version human confirmation',async t=>{
  const f=await conversationApp(t,{respond:({value})=>JSON.stringify(value.projectContext?.facts||[])}),a=(await f.create()).conversation.id,b=(await f.create()).conversation.id;
  const proposed=await f.request('/api/projects/project_personal/facts',{clientId:'propose-decision-001',conversationId:a,text:'Use the verified project convention.',evidenceRefs:[]});
  assert.equal(proposed.res.status,201);assert.equal(proposed.data.status,'proposed');
  await send(f,b,'what is confirmed');assert.ok(!JSON.stringify(f.seen.at(-1)).includes('Use the verified project convention.'));
  assert.equal((await f.request('/api/projects/project_personal/facts/'+proposed.data.id+'/confirm',{clientId:'confirm-wrong-version',factVersion:99})).res.status,409);
  const confirmed=await f.request('/api/projects/project_personal/facts/'+proposed.data.id+'/confirm',{clientId:'confirm-right-version',factVersion:proposed.data.factVersion});assert.equal(confirmed.res.status,200);
  await send(f,b,'what is confirmed now');assert.equal(f.seen.at(-1).projectContext.facts[0].text,'Use the verified project convention.');
  assert.equal(f.seen.at(-1).projectContext.facts[0].factVersion,1);
});

test('withdrawing shared evidence rebuilds native context and cannot reintroduce old answers or derived facts',async t=>{
  const marker='withdrawn-evidence-fixture-42';let appRecord='';
  const f=await conversationApp(t,{respond:async({value,invoke})=>{
    if(value.message.text==='read shared evidence'){const material=value.sources.find(m=>m.name==='source.md');assert.ok(material);const r=await invoke('file.read',{path:material.path,offset:0,length:65536});return r.resultSummary.content;}
    if(value.message.text==='inspect surviving context'){const r=await invoke('file.read',{path:value.conversationRecord.path,offset:0,length:65536});assert.equal(r.state,'succeeded');appRecord=r.resultSummary.content;return 'using surviving context';}return 'ordinary';
  }});
  const a=(await f.create()).conversation.id,b=(await f.create()).conversation.id;
  const uploaded=await fetch(f.base+'/api/conversations/'+a+'/attachments?clientId=context-source-upload',{method:'POST',headers:{'content-type':'application/octet-stream','x-file-name':'source.md'},body:marker});const source=await uploaded.json();
  const evidence={kind:'attachment',id:source.id,version:1,digest:source.digest};
  const shared=await f.request('/api/projects/project_personal/materials',{clientId:'context-share-evidence',conversationId:a,ref:evidence,audience:{kind:'project'}});assert.equal(shared.res.status,201);
  const fact=(await f.request('/api/projects/project_personal/facts',{clientId:'context-derived-fact',conversationId:a,text:'Derived '+marker,evidenceRefs:[evidence]})).data;
  assert.equal((await f.request('/api/projects/project_personal/facts/'+fact.id+'/confirm',{clientId:'confirm-derived-fact',factVersion:fact.factVersion})).res.status,200);
  const before=await send(f,b,'read shared evidence');assert.ok(before.messages.some(m=>m.text===marker));
  const originalSession=f.sessions.at(-1).nativeSessionId;
  assert.equal((await f.request('/api/projects/project_personal/materials/'+shared.data.id+'/revoke',{clientId:'context-revoke-evidence'})).res.status,200);
  await send(f,b,'inspect surviving context');
  assert.notEqual(f.sessions.at(-1).nativeSessionId,originalSession);
  assert.ok(!appRecord.includes(marker));
  assert.ok(!JSON.stringify(f.seen.at(-1)).includes(marker));
  assert.ok(f.service.snapshot(b).messages.some(m=>m.text===marker),'owner history is retained for review');
  const facts=(await f.request('/api/projects/project_personal/facts')).data;
  assert.equal(facts.find(row=>row.id===fact.id).status,'invalidated');
});

test('a worker does not silently consume a project decision confirmed after its context was pinned',async t=>{
  let seenFacts;
  const f=await conversationApp(t,{coreOptions:{adapterFactory:()=>({async openSession(r){return r;},async resume(r){return r;},async checkpoint(r){return r;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},async *sendInput({input}){seenFacts=JSON.parse(input).context.projectContext.facts;yield {kind:'message.completed',data:{text:'Pinned context only.'}};}})}});
  const conversationId=(await f.create()).conversation.id,p=f.app.coordinator.projects,original=p.contexts.pin.bind(p.contexts);let inserted=false;
  p.contexts.pin=args=>{const pinned=original(args);if(args.executionId&&!inserted){inserted=true;const fact=p.facts.propose('project_personal',{clientId:'racing-fact-proposal',conversationId,text:'Confirmed after pin',evidenceRefs:[]});p.facts.confirm('project_personal',{clientId:'racing-fact-confirm',factId:fact.id,factVersion:fact.factVersion});}return pinned;};
  await f.runtime.command({commandId:'start-pinned-context',actor:{kind:'human',id:'local-user',scopeId:'fixture'},kind:'execution.start',payload:{conversationId,goal:'Use the pinned context only',inputs:[],acceptance:{verifierId:'human'}}});
  for(let n=0;n<100&&seenFacts===undefined;n++)await new Promise(r=>setTimeout(r,25));
  assert.deepEqual(seenFacts,[]);
});
test('withdrawn source content cannot return through a derived work goal in main-assistant progress',async t=>{
 const marker='withdrawn-work-goal-marker-82';let materialId;
 const f=await conversationApp(t,{respond:async({value,invoke})=>{if(value.message.text==='Analyze the source'){const read=await invoke('file.read',{path:value.sources.find(s=>s.projectMaterialId===materialId).path,length:1000});assert.match(read.resultSummary.content,new RegExp(marker));const r=await invoke('hive.startDiscussion',{question:'Analyze '+marker,projectMaterialIds:[materialId]});assert.equal(r.state,'succeeded');}return 'Recorded response';}});await f.runtime.executor.close();const a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,source=await f.service.uploadAttachment(a,{clientId:'derived-goal-source',name:'goal.txt',stream:Readable.from([marker])});materialId=f.app.coordinator.projects.materials.share('project_personal',{clientId:'derived-goal-share',conversationId:a,ref:{kind:'attachment',id:source.id,version:1,digest:source.digest}}).id;
 await send(f,b,'Analyze the source');await f.app.coordinator.projects.materials.revoke('project_personal',{clientId:'derived-goal-withdraw',materialId});await send(f,b,'Continue without the withdrawn source');assert.ok(!JSON.stringify(f.seen.at(-1)).includes(marker));assert.ok(f.service.snapshot(b).conversation.executionIds.length>0,'owner can still inspect the original work');
});

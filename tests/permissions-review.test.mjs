import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationApp} from './helpers/conversation-app.mjs';

test('native_uncertain_effects_require_positive_stop_fresh_tokens_and_human_evidence',async t=>{
 const f=await conversationApp(t),created=await f.create(),id=created.conversation.id;
 await f.service.sendMessage(id,{clientId:'native-review-message',text:'inspect only'});await f.service.whenIdle(id);
 const before=f.service.persistence.load(id),message=before.messages.find(m=>m.role==='user'),master=before.conversation.master;
 f.service.permissions.nativeEffect({conversationId:id,scopeId:master.scopeId,activationId:master.activationId,nativeSessionId:'fixture-native',requestId:message.attemptId},{op:'start',name:'pwsh',callId:'uncertain-call',args:{command:'Write-Output review-fixture'}});
 f.service.persistence.mutate(id,'fixture.native_unknown',s=>{const m=s.messages.find(m=>m.id===message.id);m.status='unknown';m.nativeStopConfirmed=false;});
 let result=await f.request('/api/conversations/'+id+'/native-effects');assert.equal(result.res.status,200,'Expose a review path for native operations instead of leaving the chat blocked forever');
 let group=result.data.groups[0];assert.equal(group.stopConfirmed,false);
 const body={clientId:'native-review-confirm',groupId:group.id,effects:group.effects.map(e=>({callId:e.callId,token:e.token,resolution:'failed',evidence:'Inspected the private copy and native log; no result was published.'}))};
 assert.equal((await f.request('/api/conversations/'+id+'/native-effects/review',body)).data.code,'RECONCILE_REQUIRED');
 f.service.persistence.mutate(id,'fixture.native_stopped',s=>{s.messages.find(m=>m.id===message.id).nativeStopConfirmed=true;});
 group=(await f.request('/api/conversations/'+id+'/native-effects')).data.groups[0];
 const missing={...body,clientId:'native-review-no-proof',effects:body.effects.map(e=>({...e,evidence:''}))};
 assert.equal((await f.request('/api/conversations/'+id+'/native-effects/review',missing)).data.code,'EVIDENCE_REQUIRED');
 const other=await f.create();assert.equal((await f.request('/api/conversations/'+other.conversation.id+'/native-effects/review',body)).data.code,'NATIVE_EFFECTS_NOT_FOUND');
 const accepted=await f.request('/api/conversations/'+id+'/native-effects/review',body);assert.equal(accepted.res.status,200);assert.equal(accepted.data.reviewed,true);
 assert.deepEqual((await f.request('/api/conversations/'+id+'/native-effects/review',body)).data,accepted.data);
 assert.equal((await f.request('/api/conversations/'+id+'/native-effects')).data.groups.length,0);
 const saved=f.service.persistence.load(id);assert.equal(saved.toolReceipts.find(r=>r.receipt.native).receipt.reconciliationProof,'human-reviewed-native-effect');assert.equal(saved.messages.find(m=>m.id===message.id).reviewedNativeCalls.length,1);
});

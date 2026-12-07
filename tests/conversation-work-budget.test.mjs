import {test} from 'node:test';
import assert from 'node:assert/strict';
import {workCatalogApp} from './helpers/work-catalog-app.mjs';
for(const count of [1,10,100])test('main_work_preview_has_a_utf8_byte_budget_with_'+count+'_historical_works',async t=>{
 const f=await workCatalogApp(t,{count});await f.service.sendMessage(f.conversationId,{clientId:'catalog-budget-message',executionId:f.ids[0],text:'Inspect current facts'});await f.service.whenIdle(f.conversationId);assert.equal(f.seen.length,1);
 const value=f.seen[0],bytes=Buffer.byteLength(JSON.stringify({works:value.works,sources:value.sources,workCatalog:value.workCatalog,workPreview:value.workPreview}),'utf8');assert.ok(bytes<=16384,'Serialized work metadata exceeded 16KiB: '+bytes);assert.equal(value.workCatalog.totalWorks,count);assert.equal(value.works[0].executionId,f.ids[0]);assert.ok(value.workCatalog.path);assert.equal(value.conversationRecord.path,'source/conversation.jsonl');
});

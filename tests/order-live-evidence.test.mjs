import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const evidence=await import('./helpers/order-live-evidence.mjs').catch(()=>({}));

test('live_state_rejects_corruption_and_writes_a_durable_round_trip',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'hive-live-journal-')),file=join(dir,'state.json');assert.equal(await evidence.readJournal(file),null);await evidence.writeJournal(file,{conversationId:'c',revisionIntent:{clientId:'stable-revision'}});assert.equal((await evidence.readJournal(file)).revisionIntent.clientId,'stable-revision');await writeFile(file,'{broken');await assert.rejects(evidence.readJournal(file),/LIVE_JOURNAL_CORRUPT/);
});

test('a_restored_delivery_cannot_modify_the_pinned_checker_or_input_tree',()=>{
 const pinned={'input/orders.csv':'abc','acceptance/check.test.mjs':'def'},valid=[{path:'input/orders.csv',digest:'abc'},{path:'acceptance/check.test.mjs',digest:'def'},{path:'run.py',digest:'ghi'}];assert.doesNotThrow(()=>evidence.assertProtectedTree(valid,pinned));for(const files of [valid.slice(1),valid.map(f=>f.path==='acceptance/check.test.mjs'?{...f,digest:'replaced'}:f),[...valid,{path:'acceptance/package.json',digest:'injected'}]])assert.throws(()=>evidence.assertProtectedTree(files,pinned));
});

test('a_mid_run_revision_requires_a_committed_receipt_and_changed_acceptance',()=>{
 const intent={clientId:'stable-revision',activeTaskIds:['worker'],beforeVersions:{root:1}},conversation={scope:{id:'scope'},messages:[{id:'message',clientId:intent.clientId,intents:[{tool:'hive.revise',executionId:'work',domainCommandId:'revision'}]}]},snapshot={execution:{id:'work'},tasks:[{id:'root',taskVersion:2,acceptance:{verifierId:'workspace-tests',testPaths:['acceptance/v1-data.test.mjs','acceptance/v2-data.test.mjs','acceptance/web.test.mjs']}}],controls:[{id:'control',action:'revise',state:'settled'}]};assert.equal(evidence.revisionProof(conversation,snapshot,intent,()=>null),null);assert.equal(evidence.revisionProof(conversation,snapshot,intent,()=>({receipt:{result:{controlId:'control',affectedTaskIds:['root']}}})).controlId,'control');snapshot.tasks[0].acceptance.testPaths=['acceptance/v1-data.test.mjs'];assert.equal(evidence.revisionProof(conversation,snapshot,intent,()=>({receipt:{result:{controlId:'control',affectedTaskIds:['root']}}})),null);
});

test('the_entire_v1_result_set_must_survive_requirement_changes',()=>{
 const before={'output/v1/summary.json':'one','output/v1/monthly.csv':'two'};assert.doesNotThrow(()=>evidence.assertVersionPreserved([{path:'output/v1/summary.json',digest:'one'},{path:'output/v1/monthly.csv',digest:'two'}],before));assert.throws(()=>evidence.assertVersionPreserved([{path:'output/v1/summary.json',digest:'one'}],before));
});

test('CSV_export_requires_the_actual_selected_order_ids_and_categories',()=>{
 const expected=[{order_id:'A',category:'Home'},{order_id:'B',category:'Home'}];assert.doesNotThrow(()=>evidence.assertExport('order_id,category\r\nA,Home\r\nB,Home\r\n',expected));assert.throws(()=>evidence.assertExport('order_id,category\n',expected));assert.throws(()=>evidence.assertExport('order_id,category\nA,Home\nB,Electronics\n',expected));
});

test('a_real_markdown_test_log_is_accepted_only_with_successful_test_command_evidence',()=>{
 const records=[{path:'docs/test-log.md',content:'# Test log\nCommand: node --test --test-isolation=none acceptance/v1-data.test.mjs\n\nTests 2\nPass 2\nFail 0\n'}],receipts=[{tool:'pwsh',state:'succeeded',nativeCall:{arguments:{command:'node --test acceptance/v1-data.test.mjs'}},resultSummary:{exitCode:0}}];assert.doesNotThrow(()=>evidence.assertTestEvidence(records,receipts));assert.throws(()=>evidence.assertTestEvidence(records,[]));assert.throws(()=>evidence.assertTestEvidence([{path:'README.md',content:'Tests were not executed'}],receipts));
});


test('current_valid_order_export_preserves_legal_cancelled_rows_and_their_status',()=>{
 const expected=[{order_id:'A',category:'Home',status:'paid'},{order_id:'B',category:'Home',status:'cancelled'}];assert.doesNotThrow(()=>evidence.assertExport('order_id,category,status\nA,Home,paid\nB,Home,cancelled\n',expected));assert.throws(()=>evidence.assertExport('order_id,category,status\nA,Home,paid\nB,Home,paid\n',expected));assert.throws(()=>evidence.assertExport('order_id,category,status\nA,Home,paid\n',expected));
});

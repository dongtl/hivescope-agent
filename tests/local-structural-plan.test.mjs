import {test} from 'node:test';
import assert from 'node:assert/strict';
import {structuralPlan} from '../server/local/structural-apply.mjs';
test('ordinary_large_deltas_do_not_rescan_the_entire_original_tree_for_each_file',()=>{
 let pathReads=0;const original=Array.from({length:1000},(_,i)=>({get path(){pathReads++;return 'existing/'+i+'.txt';}})),changes=Array.from({length:1000},(_,i)=>({path:'new/'+i+'.txt',action:'add',digest:'a'.repeat(64)}));
 assert.deepEqual(structuralPlan(changes,original,original),[]);assert.ok(pathReads<100000,'A flat 1000-file delta exceeded the bounded metadata traversal budget: '+pathReads);
});

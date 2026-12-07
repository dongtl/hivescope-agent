import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeActivity} from '../server/harness/protocol.mjs';
const observer=await import('../server/harness/native-members.mjs').catch(()=>null);
const activity=(kind,data)=>({kind,requestId:'attempt-one',sessionId:'root-native',localSeq:1,at:100,data});

test('official_native_child_lifecycle_retains_identifiers_without_exposing_prompts_or_tool_arguments',()=>{
 const value=sanitizeActivity(activity('native.child.started',{childSessionId:'child-native',parentSessionId:'root-native',name:'reader',prompt:'private-prompt',arguments:{secret:'private-secret'}}));
 assert.ok(value,'Official child lifecycle must pass the safe activity boundary');assert.equal(value.data.childSessionId,'child-native');assert.equal(value.data.parentSessionId,'root-native');assert.ok(!JSON.stringify(value).includes('private-'));
});

test('native_children_are_observed_once_with_lineage_and_cannot_become_scheduler_workers',()=>{
 assert.equal(typeof observer?.observeNativeMember,'function','Observe actual SDK child identities in the existing execution');
 const s={agents:[{id:'hive-owner',teamId:'team-one',scopeId:'scope-one',sessionRef:{nativeSessionId:'root-native'}}]};
 const owner={agentId:'hive-owner',taskId:'task-one',attemptId:'attempt-one',nativeSessionId:'root-native'};
 const start=activity('native.child.started',{childSessionId:'child-native',parentSessionId:'root-native',name:'reader'});
 observer.observeNativeMember(s,owner,start);observer.observeNativeMember(s,owner,start);assert.equal(s.agents.length,2);
 const child=s.agents[1];assert.equal(child.observedNative,true);assert.equal(child.parentAgentId,'hive-owner');assert.equal(child.nativeSessionId,'child-native');assert.deepEqual(child.capabilities,[]);assert.equal(child.status,'working');assert.equal(child.scopeId,undefined,'Observation creates no material or tool grant');
 observer.observeNativeMember(s,owner,activity('native.child.started',{childSessionId:'intruder',parentSessionId:'unrelated-parent'}));assert.equal(s.agents.length,2);
 observer.observeNativeMember(s,owner,activity('native.child.finished',{childSessionId:'child-native',parentSessionId:'root-native',state:'completed'}));assert.equal(child.status,'retired');assert.equal(child.nativeStatus,'completed');
});


test('a_replayed_start_cannot_resurrect_a_failed_native_child',()=>{
 const s={agents:[{id:'owner',teamId:'one',sessionRef:{nativeSessionId:'root-native'}}]},owner={agentId:'owner',taskId:'task',attemptId:'attempt-one',nativeSessionId:'root-native'};
 const data={childSessionId:'failed-child',parentSessionId:'root-native'};observer.observeNativeMember(s,owner,activity('native.child.started',data));observer.observeNativeMember(s,owner,activity('native.child.finished',{...data,state:'failed'}));observer.observeNativeMember(s,owner,activity('native.child.started',data));assert.equal(s.agents[1].status,'failed');
});

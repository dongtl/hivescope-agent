import test from 'node:test';
import assert from 'node:assert/strict';
import {hiveTeams,hiveMembers,hiveSignals,hivePoint} from '../shared/hive-scene.mjs';
import {summarizeWorkActivity,observeActivity} from '../shared/work-activity.mjs';
const teams=Array.from({length:58},(_,i)=>({id:'t'+i,name:'Team '+i}));
const agents=Array.from({length:1024},(_,i)=>({id:'a'+i,name:'Member '+i,teamId:'t'+(i%58),status:i===1000?'lost':i>1000?'retired':'idle'}));
const view={layout:{teams:teams.map(t=>t.id),seats:Object.fromEntries(agents.map((a,i)=>[a.id,{teamId:a.teamId,index:Math.floor(i/58)}]))},activity:Object.fromEntries(agents.slice(0,37).map(a=>[a.id,observeActivity(undefined,{kind:'model.started',at:100,data:{callId:'http-'+a.id}})])),signals:[],at:100};
const snapshot={teams,agents,tasks:[],execution:{status:'running'}};
test('58 teams and 1024 identities remain searchable and fully discoverable under bounded rendering',()=>{
 const seen=new Set();for(let page=0;page<Math.ceil(58/7);page++)for(const team of hiveTeams(view,snapshot,{page,pageSize:7}).visible)seen.add(team.id);
 assert.equal(seen.size,58);
 assert.equal(hiveTeams(view,snapshot,{query:'Member 1023'}).visible[0].id,agents[1023].teamId);
 assert.equal(hiveMembers(view,snapshot,{query:'a1023'}).visible[0].id,'a1023');
 const stats=summarizeWorkActivity(view,snapshot);assert.equal(stats.registered,1024);assert.equal(stats.working,37);assert.equal(stats.modelRequests,37);
 assert.equal(stats.phase,'model','One lost identity must not hide 37 confirmed active model requests');
});
test('focus and stable identity seats survive unrelated activity and normal retirement',()=>{
 const selected=hiveTeams(view,snapshot,{focusTeamId:'t57'});assert.deepEqual(selected.visible.map(t=>t.id),['t57']);
 assert.deepEqual(hivePoint(view,'t57',{focusTeamId:'t57'}),hivePoint({...view,activity:{}},'t57',{focusTeamId:'t57'}));
 assert.deepEqual(hiveMembers(view,snapshot,{teamId:'t2'}).visible.map(a=>a.id),hiveMembers({...view,activity:{}},snapshot,{teamId:'t2'}).visible.map(a=>a.id));
 assert.equal(summarizeWorkActivity(view,snapshot).retired,23);assert.equal(summarizeWorkActivity(view,snapshot).lost,1);
});
test('handoffs animate only bounded fresh recorded events and remain inspectable after the effect expires',()=>{
 const signals=[{eventId:'e1',seq:104,at:100,kind:'scope.shared',fromTeamId:'t1',toTeamId:'t2'},{eventId:'e2',seq:105,at:110,kind:'collaboration.requested',fromTeamId:'t2',toTeamId:'t3'}];
 const fresh=hiveSignals({...view,signals},snapshot,{now:200});assert.equal(fresh.length,2);assert.equal(fresh[0].animate,true);
 assert.equal(hiveSignals({...view,signals},snapshot,{now:10000})[0].animate,false);
 assert.equal(hiveSignals({...view,signals},snapshot,{now:200,historical:true})[0].animate,false);
 assert.equal(hiveSignals({...view,signals:[...signals,{...signals[0]}]},snapshot,{now:200}).length,2);
});

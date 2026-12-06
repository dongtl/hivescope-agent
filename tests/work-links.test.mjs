import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveWorkLink} from '../shared/work-links.mjs';
import {ExecutionLog,executionSnapshot} from '../shared/core-projection.mjs';
const entities=[['execution',{id:'work',status:'running'}],['team',{id:'sources',name:'Same name'}],['team',{id:'check',name:'Same name'}],['agent',{id:'bee',teamId:'check'}],['task',{id:'T-07',teamId:'check',ownerId:'bee',status:'running'}]];
const events=Array.from({length:108},(_,i)=>({streamId:'execution:work',seq:i+1,timestamp:1000+i,eventId:'e'+(i+1),kind:i===0?'execution.started':'fixture.event',data:i===0?{publicChanges:entities.map(([kind,body])=>({kind,id:body.id,body}))}:{}}));
events[103]={...events[103],kind:'scope.shared',data:{fromTeamId:'sources',toTeamId:'check',taskId:'T-07',messageId:'msg_22'}};
events[107]={...events[107],kind:'team.message',data:{id:'msg_22',taskId:'T-07',teamId:'check',publicChanges:[{kind:'message',id:'msg_22',body:{id:'msg_22',teamId:'check',sender:{kind:'agent',id:'bee'},text:'Checked the exact shared source'}}]}};
test('sharing, group message, task and replay resolve by original stable IDs rather than names',()=>{
 const log=new ExecutionLog();log.append(events);const snapshot=executionSnapshot(log.view);
 const shared=resolveWorkLink(snapshot,events,{eventSeq:104});assert.equal(shared.teamId,'check');assert.equal(shared.taskId,'T-07');assert.equal(shared.eventSeq,104);
 const message=resolveWorkLink(snapshot,events,{messageId:'msg_22'});assert.equal(message.eventSeq,108);assert.equal(message.teamId,'check');assert.equal(message.agentId,'bee');assert.equal(message.taskId,'T-07');assert.equal(message.coverage,'exact');
 log.seek(104);const historical=resolveWorkLink(executionSnapshot(log.view),events,{messageId:'msg_22'});assert.equal(historical.messageId,undefined);assert.equal(historical.coverage,'missing');
 log.append([{...events[0],seq:109,eventId:'e109',kind:'fixture.next',data:{}}]);assert.equal(log.cursor,104);log.followLive();assert.equal(resolveWorkLink(executionSnapshot(log.view),log.events,{messageId:'msg_22'}).eventSeq,108);
});
test('source-only native or legacy evidence never manufactures an execution cursor',()=>{
 const log=new ExecutionLog();log.append(events);const snapshot=executionSnapshot(log.view);
 const external=resolveWorkLink(snapshot,events,{sourceRef:{streamId:'conversation:chat',seq:42},messageId:'not-a-work-message'});assert.equal(external.coverage,'source-only');assert.equal(external.eventSeq,undefined);assert.equal(external.sourceRef.streamId,'conversation:chat');
 assert.equal(resolveWorkLink(snapshot,events,{eventSeq:999}).coverage,'missing');
 assert.equal(resolveWorkLink({...snapshot,headSeq:0},events,{eventSeq:104}).coverage,'missing');
 assert.equal(resolveWorkLink(snapshot,events,{teamId:'not-recorded'}).coverage,'missing');
});

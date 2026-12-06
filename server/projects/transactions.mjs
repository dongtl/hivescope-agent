import {stream} from '../core/contracts.mjs';

export const executionCollections={teams:'team',agents:'agent',tasks:'task',requests:'request',artifacts:'artifact',artifactVersions:'artifactVersion',toolReceipts:'toolReceipt',scopes:'scope',candidates:'candidate',verifications:'verification',controls:'control',messages:'message'};
export function stagedExecution(projects,tx,id){
 const state=projects.coordinator.core.snapshot(id),s=stream('execution',id);
 for(const c of tx.changes.filter(c=>c.streamId===s)){
  if(c.kind==='execution'){if(c.body)state.execution={...JSON.parse(JSON.stringify(c.body)),version:c.version};continue;}
  const key=Object.keys(executionCollections).find(k=>executionCollections[k]===c.kind);if(!key)continue;
  const index=state[key].findIndex(v=>v.id===c.id);if(index>=0)state[key].splice(index,1);if(c.body)state[key].push({...JSON.parse(JSON.stringify(c.body)),version:c.version});
 }return state;
}
export function changeExecution(projects,tx,id,mutate,actor={kind:'system',id:'project-broker'}){
 const before=stagedExecution(projects,tx,id),next=structuredClone(before),s=stream('execution',id);
 tx.expected[s]??=before.headSeq;
 const emit=(kind,data)=>tx.events.push({streamId:s,kind,actor,data,timestamp:Date.now()});mutate(next,emit);
 const rows=x=>[['execution',x.execution],...Object.entries(executionCollections).flatMap(([key,kind])=>x[key].map(v=>[kind,v]))],old=new Map(rows(before).map(([k,v])=>[k+':'+v.id,v]));
 for(const [kind,body]of rows(next))if(JSON.stringify(old.get(kind+':'+body.id))!==JSON.stringify(body)){
  const pending=tx.changes.find(c=>c.streamId===s&&c.kind===kind&&c.id===body.id);
  if(pending)pending.body=body;else tx.changes.push({streamId:s,kind,id:body.id,version:(old.get(kind+':'+body.id)?.version||0)+1,body});
 }
 emit('project.work_updated',{});return next;
}

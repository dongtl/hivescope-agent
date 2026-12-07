import {settledBusinessStatus} from './team-chat.mjs';
import {taskDispatchReadiness} from './scheduler.mjs';
import {coordinationNeeded} from './collaboration.mjs';
const internal=new Set(['team_chat','coordination','project_coordination']);
function cancelledPrerequisites(snapshot){
 const tasks=new Map(snapshot.tasks.map(t=>[t.id,t])),memo=new Map(),visiting=new Set();
 const causes=id=>{if(memo.has(id))return memo.get(id);const task=tasks.get(id);if(!task||visiting.has(id))return [];if(task.status==='cancelled')return [id];visiting.add(id);const ids=[...new Set((task.dependencyIds||[]).flatMap(causes))];visiting.delete(id);memo.set(id,ids);return ids;};
 return new Map(snapshot.tasks.map(t=>[t.id,[...new Set((t.dependencyIds||[]).flatMap(causes))]]));
}
function reconcileCancelledDependencies(snapshot,emit,causes){
 for(const task of snapshot.tasks){
  const ids=!internal.has(task.purpose)&&!['done','cancelled'].includes(task.status)?(causes?.get(task.id)||[]):[];
  if(ids.length&&['ready','waiting_dependencies'].includes(task.status)){
   task.dependencyBlock??={resumeStatus:task.status,previousReason:task.reason??null};task.dependencyBlock.taskIds=ids;task.cancelledDependencyIds=ids;task.status='blocked';task.reason='DEPENDENCY_CANCELLED';
   emit('task.dependency_blocked',{taskId:task.id,taskIds:ids,reason:task.reason});
  }else if(ids.length&&task.dependencyBlock){
   task.dependencyBlock.taskIds=ids;task.cancelledDependencyIds=ids;
  }else if(!ids.length&&task.dependencyBlock){
   if(task.reason==='DEPENDENCY_CANCELLED'){if(task.status==='blocked')task.status=task.held?'paused':task.dependencyBlock.resumeStatus;task.reason=task.dependencyBlock.previousReason;emit('task.dependency_repaired',{taskId:task.id});}
   delete task.dependencyBlock;delete task.cancelledDependencyIds;
  }
 }
}
export function stalledWork(snapshot,emit){
 if(snapshot.execution.mode==='discussion')return null;
 let hasCancelled=false,hasDerivedBlock=false;
 const tasks=snapshot.tasks.filter(t=>{hasCancelled||=t.status==='cancelled';hasDerivedBlock||=Boolean(t.dependencyBlock);return !internal.has(t.purpose);});
 const causes=hasCancelled?cancelledPrerequisites(snapshot):null;
 if(emit&&(hasCancelled||hasDerivedBlock))reconcileCancelledDependencies(snapshot,emit,causes);
 const failed=tasks.filter(t=>(['ready','waiting_dependencies'].includes(t.status)&&causes?.get(t.id)?.length)||['blocked','failed','unknown','awaiting_submission'].includes(t.status)||t.cleanupState==='unknown');
 if(!failed.length)return null;
 const advancing=snapshot.tasks.filter(t=>t.purpose!=='team_chat'),active=advancing.some(t=>['running','queued','quiescing'].includes(t.status));
 const ready=advancing.some(t=>['ready','waiting_dependencies'].includes(t.status)&&taskDispatchReadiness(snapshot,t).ready)||coordinationNeeded(snapshot).some(r=>snapshot.teams.some(team=>team.id===(r.awaitingTeamId||r.toTeamId)&&team.status==='active'));
 if(active||ready)return null;
 return {taskIds:failed.map(t=>t.id),reason:(causes?.get(failed[0].id)?.length?'DEPENDENCY_CANCELLED':failed[0].reason)||(['unknown'].includes(failed[0].status)?'RECONCILE_REQUIRED':'DELIVERY_NOT_SUBMITTED')};
}
/** A mode is not evidence of continuing execution. Preserve live independent branches and explicit controls. */
export function reconcileWorkState(snapshot,emit,now){
 const execution=snapshot.execution;
 if(!['running','needs_attention'].includes(execution.status))return;
 const stalled=stalledWork(snapshot,emit);
 const terminal=settledBusinessStatus(snapshot);
 if(terminal){execution.status=terminal;execution.reason=null;execution.attentionCause=null;execution.attentionTaskIds=[];execution.finishedAt??=now;emit('execution.'+terminal,{executionId:execution.id,reason:'recorded business work is already settled'});return;}
 if(stalled&&execution.status==='running'){
  execution.status='needs_attention';execution.reason=stalled.reason;execution.attentionCause='stalled_tasks';execution.attentionTaskIds=stalled.taskIds;execution.updatedAt=now;
  emit('execution.needs_attention',{executionId:execution.id,taskIds:stalled.taskIds,reason:stalled.reason});
 }else if(!stalled&&execution.status==='needs_attention'&&execution.attentionCause==='stalled_tasks'&&!snapshot.tasks.some(t=>t.status==='unknown'||t.cleanupState==='unknown')){
  const runnable=snapshot.tasks.some(t=>t.purpose!=='team_chat'&&!t.held&&['ready','running','queued','waiting_dependencies'].includes(t.status)&&(['running','queued'].includes(t.status)||taskDispatchReadiness(snapshot,t).ready));
  if(runnable||coordinationNeeded(snapshot).some(r=>snapshot.teams.some(team=>team.id===(r.awaitingTeamId||r.toTeamId)&&team.status==='active'))){execution.status='running';execution.reason=null;execution.attentionCause=null;execution.attentionTaskIds=[];emit('execution.resumed',{executionId:execution.id,reason:'a branch is ready after an explicit repair'});}
 }
}

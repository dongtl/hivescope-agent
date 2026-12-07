import {settledBusinessStatus} from './team-chat.mjs';
import {taskDispatchReadiness} from './scheduler.mjs';
import {coordinationNeeded} from './collaboration.mjs';
const internal=new Set(['team_chat','coordination','project_coordination']);
export function stalledWork(snapshot){
 if(snapshot.execution.mode==='discussion')return null;
 const tasks=snapshot.tasks.filter(t=>!internal.has(t.purpose));
 const failed=tasks.filter(t=>['blocked','failed','unknown','awaiting_submission'].includes(t.status)||t.cleanupState==='unknown');
 if(!failed.length)return null;
 const advancing=snapshot.tasks.filter(t=>t.purpose!=='team_chat'),active=advancing.some(t=>['running','queued','quiescing'].includes(t.status));
 const ready=advancing.some(t=>['ready','waiting_dependencies'].includes(t.status)&&taskDispatchReadiness(snapshot,t).ready)||coordinationNeeded(snapshot).some(r=>snapshot.teams.some(team=>team.id===(r.awaitingTeamId||r.toTeamId)&&team.status==='active'));
 if(active||ready)return null;
 return {taskIds:failed.map(t=>t.id),reason:failed[0].reason||(['unknown'].includes(failed[0].status)?'RECONCILE_REQUIRED':'DELIVERY_NOT_SUBMITTED')};
}
/** A mode is not evidence of continuing execution. Preserve live independent branches and explicit controls. */
export function reconcileWorkState(snapshot,emit,now){
 const execution=snapshot.execution;
 if(!['running','needs_attention'].includes(execution.status))return;
 const terminal=settledBusinessStatus(snapshot);
 if(terminal){execution.status=terminal;execution.reason=null;execution.attentionCause=null;execution.attentionTaskIds=[];execution.finishedAt??=now;emit('execution.'+terminal,{executionId:execution.id,reason:'recorded business work is already settled'});return;}
 const stalled=stalledWork(snapshot);
 if(stalled&&execution.status==='running'){
  execution.status='needs_attention';execution.reason=stalled.reason;execution.attentionCause='stalled_tasks';execution.attentionTaskIds=stalled.taskIds;execution.updatedAt=now;
  emit('execution.needs_attention',{executionId:execution.id,taskIds:stalled.taskIds,reason:stalled.reason});
 }else if(!stalled&&execution.status==='needs_attention'&&execution.attentionCause==='stalled_tasks'&&!snapshot.tasks.some(t=>t.status==='unknown'||t.cleanupState==='unknown')){
  const runnable=snapshot.tasks.some(t=>t.purpose!=='team_chat'&&!t.held&&['ready','running','queued','waiting_dependencies'].includes(t.status)&&(['running','queued'].includes(t.status)||taskDispatchReadiness(snapshot,t).ready));
  if(runnable||coordinationNeeded(snapshot).some(r=>snapshot.teams.some(team=>team.id===(r.awaitingTeamId||r.toTeamId)&&team.status==='active'))){execution.status='running';execution.reason=null;execution.attentionCause=null;execution.attentionTaskIds=[];emit('execution.resumed',{executionId:execution.id,reason:'a branch is ready after an explicit repair'});}
 }
}

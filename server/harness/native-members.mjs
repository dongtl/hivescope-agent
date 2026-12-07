import {digest} from '../core/contracts.mjs';

/** Project the official SDK Session tree. Observed helpers receive no HiveScope scope or scheduling authority. */
export function observeNativeMember(snapshot,owner,event){
 if(!['native.child.started','native.child.finished'].includes(event.kind))return;
 const data=event.data||{},parent=snapshot.agents.find(a=>a.id===owner.agentId&&!a.observedNative);
 if(!parent||event.requestId&&event.requestId!==owner.attemptId)return;
 const root=owner.nativeSessionId||parent.sessionRef?.nativeSessionId;
 if(!root||data.childSessionId===root||typeof data.childSessionId!=='string')return;
 const parentObserved=snapshot.agents.find(a=>a.observedNative&&a.nativeRootAgentId===parent.id&&a.nativeSessionId===data.parentSessionId&&a.nativeAttemptId===owner.attemptId);
 if(data.parentSessionId!==root&&!parentObserved)return;
 const id='native_'+digest([parent.id,data.childSessionId]).slice(0,32);
 let member=snapshot.agents.find(a=>a.id===id);
 if(event.kind==='native.child.started'){
  if(!member){member={id,name:data.name||'Native child agent',role:'native',teamId:parent.teamId,parentAgentId:parentObserved?.id||parent.id,nativeRootAgentId:parent.id,nativeSessionId:data.childSessionId,parentNativeSessionId:data.parentSessionId,observedNative:true,capabilities:[],createdAt:event.at};snapshot.agents.push(member);}
  if(member.nativeAttemptId===owner.attemptId&&['retired','failed','unknown'].includes(member.status))return;
  Object.assign(member,{nativeAttemptId:owner.attemptId,taskId:owner.taskId,status:'working',nativeStatus:'running',lastObservedAt:event.at});
 }else if(member&&member.nativeAttemptId===owner.attemptId){Object.assign(member,{status:['failed','error'].includes(data.state)?'failed':'retired',nativeStatus:data.state||'finished',retiredAt:event.at,retiredReason:'native_child_finished',lastObservedAt:event.at});}
}
export function settleNativeMembers(snapshot,owner,{confirmed,at}){
 for(const member of snapshot.agents.filter(a=>a.observedNative&&a.nativeRootAgentId===owner.agentId&&a.nativeAttemptId===owner.attemptId&&['working','unknown'].includes(a.status)))Object.assign(member,{status:confirmed?'retired':'unknown',nativeStatus:confirmed?'stopped':'unknown',retiredReason:'parent_session_settled',lastObservedAt:at,...(confirmed?{retiredAt:at}:{})});
}

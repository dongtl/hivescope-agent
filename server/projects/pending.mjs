import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {sameRef} from '../core/scopes.mjs';
import {fail} from '../core/contracts.mjs';
import {scopePending} from '../../shared/workbench-state.mjs';

export function pendingScopeOptions(projects,projectId,input={}){
 let {scope,conversationId,executionId,includeConversation=false}=input;
 for(const value of [conversationId,executionId])if(value!==undefined&&value!==null&&(typeof value!=='string'||!value.trim()))fail('INVALID_COMMAND','Invalid pending scope');
 if(typeof includeConversation==='string'){
  if(!['true','false'].includes(includeConversation))fail('INVALID_COMMAND','Invalid pending scope flag');
  includeConversation=includeConversation==='true';
 }
 if(typeof includeConversation!=='boolean')fail('INVALID_COMMAND','Invalid pending scope flag');
 if(conversationId)projects.assertMember(projectId,'conversation',conversationId);
 if(executionId){
  projects.assertMember(projectId,'execution',executionId);
  const owner=projects.coordinator.core.read(executionId).execution.conversationId;
  if(conversationId&&conversationId!==owner)fail('SCOPE_DENIED','Work does not belong to this conversation');
  conversationId=owner;
 }
 scope??=executionId?'work':conversationId?'conversation':'project';
 if(!['project','conversation','work'].includes(scope)||scope==='work'&&!executionId||scope==='conversation'&&(!conversationId||executionId)||scope==='project'&&(conversationId||executionId))fail('INVALID_COMMAND','Invalid pending scope');
 return {scope,conversationId,executionId,includeConversation};
}

export function projectPending(projects,projectId,options={}){
 const selected=pendingScopeOptions(projects,projectId,options);
 const p=projects,state=p.state(projectId),items=[];
 for(const link of state.links.filter(l=>l.kind==='conversation')){
  if(selected.scope!=='project'&&link.recordId!==selected.conversationId)continue;
  if(p.coordinator.workspace?.isDeleted('conversation',link.recordId))continue;const s=p.coordinator.conversations.persistence.load(link.recordId),conversationId=link.recordId;
  for(const q of s.questions.filter(q=>q.status==='pending'))items.push({id:q.id,kind:'question',conversationId,...(q.executionId?{executionId:q.executionId}:{}),questionId:q.id,messageId:q.messageId,title:q.question});
  for(const r of s.toolReceipts.filter(r=>r.receipt.state==='unknown'))items.push({id:r.id,kind:'unknown',conversationId,title:r.receipt.tool});
  const permission=s.conversation.permissions||{revision:0,state:'ready'},now=Date.now();
  for(const a of s.approvals||[]){
   const unresolved=a.state==='unknown';
   const actionable=a.state==='pending'&&a.permissionRevision===permission.revision&&permission.state==='ready'&&Number.isFinite(a.expiresAt)&&a.expiresAt>now;
   if(!unresolved&&!actionable)continue;
   const nativeQuestion=a.kind==='question';
   items.push({id:a.id,approvalId:a.id,kind:unresolved?'unknown':nativeQuestion?'native_question':'approval',sourceKind:nativeQuestion?'native_question':'native_approval',conversationId,...(a.executionId?{executionId:a.executionId}:{}),taskId:a.taskId,agentId:a.agentId,permissionRevision:a.permissionRevision,title:nativeQuestion?(a.questions||[]).map(q=>q.question).join('\n'):a.toolName,createdAt:a.createdAt});
  }
 }
 for(const link of state.links.filter(l=>l.kind==='execution')){
  if(selected.scope==='work'&&link.recordId!==selected.executionId)continue;
  if(p.coordinator.workspace?.isDeleted('execution',link.recordId))continue;const s=p.coordinator.core.read(link.recordId),executionId=link.recordId,conversationId=s.execution.conversationId;
  if(selected.scope==='conversation'&&conversationId!==selected.conversationId)continue;
  for(const r of s.requests.filter(r=>!r.external&&['blocked','escalated'].includes(r.status)))items.push({id:r.id,requestId:r.id,kind:'request',executionId,conversationId,title:r.question||r.message});
  for(const c of s.candidates.filter(c=>c.status==='unverified')){
   const task=s.tasks.find(t=>t.id===c.fence.taskId),verification=s.verifications.filter(v=>v.candidateId===c.id).at(-1),current=task&&task.status==='unverified'&&task.nativeStopConfirmed&&!p.coordinator.core.executor?.hasActive(executionId,task.id)&&['taskVersion','inputDigest','attemptId','ownerId','leaseId'].every(key=>task[key]===c.fence[key]);
   if(current&&verification?.verifierId==='human'&&verification.candidateDigest===c.digest)items.push({id:c.id,kind:'review',executionId,conversationId,candidateId:c.id,title:c.files.map(f=>f.path).join(', ')});
  }
  for(const task of s.tasks.filter(t=>['unknown','blocked','conflict'].includes(t.status)))items.push({id:task.id,kind:task.status==='unknown'?'unknown':'task',executionId,conversationId,title:task.title});
  for(const c of s.candidates.filter(c=>c.status==='published'&&c.localChangeSet))items.push({id:c.id,kind:'writeback',executionId,conversationId,connectionId:c.localChangeSet.connectionId,candidateId:c.id,title:c.localChangeSet.changes.map(c=>c.path).join(', ')});
 }
 for(const r of state.requests.filter(r=>['escalated','blocked'].includes(r.status)))items.push({id:r.id,kind:'project_request',requestId:r.id,requestVersion:r.requestVersion,title:r.message,fromExecutionId:r.from.executionId,toExecutionId:r.to.executionId,fromConversationId:p.coordinator.core.read(r.from.executionId).execution.conversationId,toConversationId:p.coordinator.core.read(r.to.executionId).execution.conversationId});
 for(const f of state.facts.filter(f=>f.status==='proposed'))items.push({id:f.id,kind:'decision',factId:f.id,factVersion:f.factVersion,conversationId:f.conversationId,title:f.text});
 for(const [id,j]of p.coordinator.conversations.local.applier.unresolved)if(p.projectFor('conversation',j.conversationId)===projectId&&!p.coordinator.workspace?.isDeleted('conversation',j.conversationId))items.push({id,kind:'writeback',conversationId:j.conversationId,connectionId:j.connectionId,title:'Writeback needs reconciliation',systemTitle:true});
 return scopePending(items.map(item=>({...item,actionScope:['decision','project_request'].includes(item.kind)?'project':item.executionId?'work':'conversation',pendingKey:JSON.stringify([item.conversationId||projectId,item.executionId||'',item.kind,item.id])})),selected);
}
export async function detailedProjectPending(projects,projectId,options={}){
 const items=projectPending(projects,projectId,options),local=projects.coordinator.conversations.local,journals=[];
 for(const name of await readdir(local.applier.root).catch(e=>{if(e.code==='ENOENT')return [];throw e;}))if(/^[a-f0-9]{64}\.json$/.test(name))journals.push(JSON.parse(await readFile(join(local.applier.root,name),'utf8')));
 return items.filter(item=>{
  if(item.kind!=='writeback'||!item.candidateId)return true;const c=projects.coordinator.core.read(item.executionId).candidates.find(c=>c.id===item.candidateId),changes=c.localChangeSet.changes;
  return !journals.some(j=>j.conversationId===item.conversationId&&j.connectionId===item.connectionId&&j.status==='applied'&&sameRef(j.ref,c.localChangeSet.ref)&&changes.every(c=>j.rows.some(r=>r.path===c.path&&r.action===c.action&&r.digest===c.digest)));
 });
}

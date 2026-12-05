import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {sameRef} from '../core/scopes.mjs';

export function projectPending(projects,projectId){
 const p=projects,state=p.state(projectId),items=[];
 for(const link of state.links.filter(l=>l.kind==='conversation')){
  if(p.coordinator.workspace?.isDeleted('conversation',link.recordId))continue;const s=p.coordinator.conversations.persistence.load(link.recordId),conversationId=link.recordId;
  for(const q of s.questions.filter(q=>q.status==='pending'))items.push({id:q.id,kind:'question',conversationId,questionId:q.id,title:q.question});
  for(const r of s.toolReceipts.filter(r=>r.receipt.state==='unknown'))items.push({id:r.id,kind:'unknown',conversationId,title:r.receipt.tool});
 }
 for(const link of state.links.filter(l=>l.kind==='execution')){
  if(p.coordinator.workspace?.isDeleted('execution',link.recordId))continue;const s=p.coordinator.core.read(link.recordId),executionId=link.recordId,conversationId=s.execution.conversationId;
  for(const r of s.requests.filter(r=>!r.external&&['blocked','escalated'].includes(r.status)))items.push({id:r.id,requestId:r.id,kind:'request',executionId,conversationId,title:r.question||r.message});
  for(const c of s.candidates.filter(c=>c.status==='unverified'))if(s.verifications.some(v=>v.candidateId===c.id&&v.verifierId==='human'))items.push({id:c.id,kind:'review',executionId,conversationId,candidateId:c.id,title:c.files.map(f=>f.path).join(', ')});
  for(const task of s.tasks.filter(t=>['unknown','blocked','conflict'].includes(t.status)))items.push({id:task.id,kind:task.status==='unknown'?'unknown':'task',executionId,conversationId,title:task.title});
  for(const c of s.candidates.filter(c=>c.status==='published'&&c.localChangeSet))items.push({id:c.id,kind:'writeback',executionId,conversationId,connectionId:c.localChangeSet.connectionId,candidateId:c.id,title:c.localChangeSet.changes.map(c=>c.path).join(', ')});
 }
 for(const r of state.requests.filter(r=>['escalated','blocked'].includes(r.status)))items.push({id:r.id,kind:'project_request',requestId:r.id,requestVersion:r.requestVersion,title:r.message});
 for(const f of state.facts.filter(f=>f.status==='proposed'))items.push({id:f.id,kind:'decision',factId:f.id,factVersion:f.factVersion,conversationId:f.conversationId,title:f.text});
 for(const [id,j]of p.coordinator.conversations.local.applier.unresolved)if(p.projectFor('conversation',j.conversationId)===projectId&&!p.coordinator.workspace?.isDeleted('conversation',j.conversationId))items.push({id,kind:'writeback',conversationId:j.conversationId,connectionId:j.connectionId,title:'Writeback needs reconciliation',systemTitle:true});
 return items;
}
export async function detailedProjectPending(projects,projectId){
 const items=projectPending(projects,projectId),local=projects.coordinator.conversations.local,journals=[];
 for(const name of await readdir(local.applier.root).catch(e=>{if(e.code==='ENOENT')return [];throw e;}))if(/^[a-f0-9]{64}\.json$/.test(name))journals.push(JSON.parse(await readFile(join(local.applier.root,name),'utf8')));
 return items.filter(item=>{
  if(item.kind!=='writeback'||!item.candidateId)return true;const c=projects.coordinator.core.read(item.executionId).candidates.find(c=>c.id===item.candidateId),changes=c.localChangeSet.changes;
  return !journals.some(j=>j.conversationId===item.conversationId&&j.connectionId===item.connectionId&&j.status==='applied'&&sameRef(j.ref,c.localChangeSet.ref)&&changes.every(c=>j.rows.some(r=>r.path===c.path&&r.action===c.action&&r.digest===c.digest)));
 });
}

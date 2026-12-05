import {digest,fail} from '../core/contracts.mjs';

export class ProjectLifecycle{
 constructor(projects){this.projects=projects;}
 quiet(projectId){
  const p=this.projects,s=p.state(projectId);if(s.intents.some(i=>!['completed','failed','cancelled'].includes(i.status)))fail('RECORD_BUSY','Project messages are awaiting a settled reply');
  for(const link of s.links){const value=p.coordinator.workspace.original(link.kind,link.recordId);p.coordinator.workspace.assertQuiet(link.kind,link.recordId,value);}
 }
 manage(projectId,action,input){
  const p=this.projects;if(!['rename','archive','unarchive','delete','restore'].includes(action))fail('INVALID_COMMAND');
  return p.mutate(projectId,{clientId:input.clientId,kind:'project.'+action,payload:{action,...input},allowInactive:true},(s,emit)=>{
   const project=s.project;if(action==='restore'){if(!project.deletedAt||project.deletionId!==input.deletionId)fail('RECORD_CHANGED');project.deletedAt=null;project.deletionId=null;project.status=project.preDeleteStatus||'active';}
   else{
    if(project.deletedAt)fail('PROJECT_NOT_FOUND');if(input.projectVersion!==project.version)fail('VERSION_CONFLICT');
    if(project.isDefault&&['archive','delete'].includes(action))fail('DEFAULT_PROJECT_REQUIRED');
    if(action==='rename'){if(typeof input.title!=='string')fail('INVALID_COMMAND');const title=input.title.replace(/\s+/gu,' ').trim();if(!title||[...title].length>80||/[\x00-\x1f\x7f]/.test(title))fail('INVALID_COMMAND');project.title=title;}
    if(['archive','delete'].includes(action)){this.quiet(projectId);if(action==='archive')project.status='archived';else{project.preDeleteStatus=project.status;project.status='deleted';project.deletedAt=Date.now();project.deletionId=input.clientId;}}
    if(action==='unarchive'){if(project.status!=='archived')fail('VERSION_CONFLICT');project.status='active';}
   }
   emit('project.lifecycle_changed',{projectId,status:project.status,action});return {...project,version:project.version+1};
  });
 }
 assertSourceQuiet(kind,id){
  const p=this.projects,projectId=p.projectFor(kind,id);if(!projectId)return;const state=p.state(projectId),materials=state.materials.filter(m=>m.status==='active'&&(kind==='conversation'?m.conversationId===id:m.executionId===id)),ids=new Set(materials.map(m=>m.id));
  const connectionIds=new Set(state.connections.filter(c=>c.status==='active'&&kind==='conversation'&&c.conversationId===id).map(c=>c.id)),aliases=p.repository.list('connection').filter(c=>connectionIds.has(c.projectConnectionId));
  for(const alias of aliases)p.coordinator.workspace.assertQuiet('conversation',alias.conversationId,p.coordinator.workspace.original('conversation',alias.conversationId));
  const affected=state.contexts.filter(c=>c.status==='active'&&(c.grantRefs.some(g=>ids.has(g.materialId))||state.facts.some(f=>f.evidenceRefs.some(ref=>materials.some(m=>JSON.stringify(m.sourceRef)===JSON.stringify(ref)))&&c.factRefs.some(r=>r.id===f.id))));
  for(const c of affected){if(c.executionId)p.coordinator.workspace.assertExecutionQuiet(c.executionId);const service=p.coordinator.conversations;if(service.active.has(c.conversationId)||service.quarantined.has(c.conversationId))fail('RECORD_BUSY','A shared source is still in use; pause its consumers before deleting');}
  for(const link of state.links.filter(l=>l.kind==='execution')){const e=p.coordinator.core.read(link.recordId);if(e.execution.projectInputGrants?.some(g=>ids.has(g.materialId)))p.coordinator.workspace.assertExecutionQuiet(link.recordId);}
 }
 sourceMutation(kind,id,action,input,transaction,result){
  const p=this.projects,projectId=p.projectFor(kind,id);if(!projectId)return transaction();
  return p.mutate(projectId,{clientId:'workspace-'+digest(input.clientId).slice(0,50),kind:'project.source_'+action,payload:{kind,id,action,clientId:input.clientId},allowInactive:true},(s,emit,tx)=>{
   if(action==='delete'){
    for(const m of s.materials.filter(m=>m.status==='active'&&(kind==='conversation'?m.conversationId===id:m.executionId===id))){m.status='revoked';m.grantVersion++;m.revokedAt=Date.now();p.contexts.invalidate(s,m,emit,tx);}
    for(const c of s.connections.filter(c=>c.status==='active'&&kind==='conversation'&&c.conversationId===id)){c.status='revoked';c.grantVersion++;p.contexts.invalidateConnection(s,c,emit,tx);}
   }
   tx.transaction=transaction;emit('project.source_'+action,{[kind+'Id']:id});return result;
  });
 }
}

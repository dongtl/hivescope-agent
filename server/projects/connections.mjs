import {Readable} from 'node:stream';
import {digest,fail} from '../core/contracts.mjs';

export class ProjectConnections{
 constructor(projects){this.projects=projects;projects.coordinator.conversations.local.projectConnections=this;}
 get(projectId,id){const c=this.projects.state(projectId).connections.find(c=>c.id===id);if(!c)fail('SCOPE_DENIED');return c;}
 source(grant){const p=this.projects,local=p.coordinator.conversations.local,c=local.get(grant.conversationId,grant.connectionId,{configured:true});if(c.status!=='active'||grant.status!=='active')fail('LOCAL_CONNECTION_REVOKED');p.assertMember(grant.projectId,'conversation',grant.conversationId);return c;}
 share(projectId,input){
  const p=this.projects;p.assertMember(projectId,'conversation',input.conversationId);
  return p.mutate(projectId,{clientId:input.clientId,kind:'project.connection_shared',payload:input},(s,emit)=>{
   const local=p.coordinator.conversations.local,c=local.get(input.conversationId,input.connectionId,{configured:true});if(c.status!=='active'||c.projectConnectionId)fail('SCOPE_DENIED');
   const id='pc_'+digest([projectId,c.id,c.manifestRef]).slice(0,28),prior=s.connections.find(c=>c.id===id);if(prior?.status==='active')return prior;
   const mode=input.mode||c.mode,allowCommands=input.allowCommands===true,autoApply=input.autoApply===true;if(!['read','write'].includes(mode)||mode==='write'&&c.mode!=='write'||allowCommands&&!c.allowCommands||autoApply&&!c.autoApply)fail('SCOPE_DENIED');
   const value={id,projectId,conversationId:c.conversationId,connectionId:c.id,name:c.path.split(/[\\/]/).pop(),status:'active',grantVersion:(prior?.grantVersion||0)+1,manifestRef:c.manifestRef,snapshotDigest:c.snapshotDigest,mode,allowCommands,autoApply,createdAt:Date.now()};
   if(prior)Object.assign(prior,value);else s.connections.push(value);emit('project.connection_shared',{projectConnectionId:id,conversationId:c.conversationId});return value;
  });
 }
 bounds(connection){
  if(!connection.projectConnectionId)return null;const p=this.projects,projectId=p.projectFor('conversation',connection.conversationId),grant=this.get(projectId,connection.projectConnectionId);
  if(grant.status!=='active'||grant.grantVersion!==connection.projectGrantVersion)fail('LOCAL_CONNECTION_REVOKED');const original=this.source(grant);
  return {mode:grant.mode==='write'&&original.mode==='write'?'write':'read',allowCommands:grant.allowCommands&&original.allowCommands,autoApply:grant.autoApply&&original.autoApply};
 }
 assertPermissions(c,input){const b=this.bounds(c);if(b&&(input.mode==='write'&&b.mode!=='write'||input.allowCommands&&!b.allowCommands||input.autoApply&&!b.autoApply))fail('SCOPE_DENIED','Permission exceeds the project reuse grant');}
 prepareCommit(tx){
  const p=this.projects;
  for(const change of tx.changes.filter(c=>c.kind==='connection'&&c.body?.status==='revoked')){
   const projectId=p.projectFor('conversation',change.body.conversationId);if(!projectId)continue;
   const before=p.state(projectId),state=structuredClone(before),matches=state.connections.filter(c=>c.connectionId===change.id&&c.status==='active');
   if(!matches.length)continue;
   const emit=(kind,data)=>tx.events.push({streamId:'project:'+projectId,kind,data,timestamp:Date.now()});
   for(const grant of matches){grant.status='revoked';grant.grantVersion++;p.contexts.invalidateConnection(state,grant,emit,tx);emit('project.connection_revoked',{projectConnectionId:grant.id});}
   for(const [key,kind]of Object.entries({contexts:'contextLineage',restrictions:'contextRestriction',connections:'projectConnection',facts:'projectFact',materials:'projectMaterial'}))for(const row of state[key])if(JSON.stringify(before[key].find(v=>v.id===row.id))!==JSON.stringify(row))p.change(tx,projectId,kind,row);
  }
 }
 async permissionChanged(connection){
  const p=this.projects,local=p.coordinator.conversations.local,projectId=p.projectFor('conversation',connection.conversationId);if(!projectId)return;
  const grants=p.state(projectId).connections.filter(c=>c.connectionId===connection.id),ids=new Set(grants.map(g=>g.id));
  for(const c of p.repository.list('connection').filter(c=>ids.has(c.projectConnectionId)))if(!connection.allowCommands||connection.status==='revoked')await local.terminal.cancelConnection(c.id);
  if(connection.status==='revoked')await p.contexts.stopInvalidated(projectId);
 }
 async adopt(projectId,input){
  const p=this.projects;p.assertMember(projectId,'conversation',input.conversationId);const local=p.coordinator.conversations.local,grant=this.get(projectId,input.projectConnectionId),original=this.source(grant);
  return local.owned(input.conversationId,input,async(signal,entry)=>{
   const connectionId='connection_'+digest([projectId,input.conversationId,input.clientId]).slice(0,28),requestDigest=digest(input),existing=local.persistence.load(input.conversationId).connections.find(c=>c.id===connectionId);
   if(existing){if(existing.requestDigest!==requestDigest)fail('IDEMPOTENCY_CONFLICT');local.get(input.conversationId,existing.id);return existing;}
   entry.connectionId=connectionId;const grantVersion=grant.grantVersion,validate=()=>{const current=this.get(projectId,grant.id);if(current.grantVersion!==grantVersion)fail('LOCAL_CONNECTION_REVOKED');this.source(current);};validate();
   const bytes=await local.blobs.read(grant.manifestRef.digest),attachment=await local.attachments.upload(input.conversationId,{clientId:'project-snapshot-'+connectionId,name:'workspace-'+connectionId+'.json',size:bytes.length,stream:Readable.from([bytes]),signal,validateSource:validate});validate();
   const ref={kind:'attachment',id:attachment.id,version:1,digest:attachment.digest},bounds={mode:grant.mode==='write'&&original.mode==='write'?'write':'read',allowCommands:grant.allowCommands&&original.allowCommands,autoApply:grant.autoApply&&original.autoApply};
   const result=local.persistence.mutate(input.conversationId,'project.connection_adopted',(s,emit)=>{
    validate();const c={...original,...bounds,id:connectionId,conversationId:input.conversationId,clientId:input.clientId,requestDigest,manifestRef:ref,snapshotDigest:grant.snapshotDigest,snapshots:[{manifestRef:ref,digest:grant.snapshotDigest,createdAt:Date.now()}],projectConnectionId:grant.id,projectGrantVersion:grantVersion,sourceConnectionId:original.id,sourceManifestRef:grant.manifestRef,status:'active',createdAt:Date.now()};s.connections.push(c);s.conversation.localConnectionId=c.id;emit('project.connection_adopted',{projectConnectionId:grant.id,connectionId:c.id});return c;
   }).result;local.remember(result);return result;
  });
 }
 async revoke(projectId,input){
  const p=this.projects,result=p.mutate(projectId,{clientId:input.clientId,kind:'project.connection_revoked',payload:input},(s,emit,tx)=>{const c=s.connections.find(c=>c.id===input.projectConnectionId);if(!c)fail('SCOPE_DENIED');if(c.status==='active'){c.status='revoked';c.grantVersion++;p.contexts.invalidateConnection(s,c,emit,tx);}emit('project.connection_revoked',{projectConnectionId:c.id});return c;});
  const local=p.coordinator.conversations.local;for(const c of p.repository.list('connection').filter(c=>c.projectConnectionId===result.id&&c.status==='active'))await local.revoke(c.conversationId,{connectionId:c.id,clientId:'revoke-project-'+input.clientId,skipParentCheck:true});await p.contexts.stopInvalidated(projectId);return result;
 }
}

import { digest, fail } from '../core/contracts.mjs';
import { sameRef } from '../core/scopes.mjs';
import { id as newId } from '../conversations/persistence.mjs';
import {stagedExecution,changeExecution} from './transactions.mjs';

export function contextPreview(pin){
 const bounded=(values,budget)=>{const result=[];let used=2;for(const value of values){const size=JSON.stringify(value).length+1;if(used+size>budget)break;result.push(value);used+=size;}return result;};
 return {projectId:pin.ref.projectId,contextId:pin.ref.id,teams:bounded(pin.teams,6000),teamCount:pin.teams.length,facts:bounded(pin.facts.map(({id,text,factVersion,evidenceRefs})=>({id,text,factVersion,evidenceRefs})),16000),factCount:pin.facts.length,recordPath:projectContextPath};
}

export const projectContextPath='source/project-context.json';
export class ProjectContexts {
  constructor(projects){this.projects=projects;}
  pin({conversationId,messageId,executionId=null,taskId=null,teamId=null,refs,revision=0,parentContextIds=[]}){
    const p=this.projects,projectId=p.projectFor('conversation',conversationId);p.assertMember(projectId,'conversation',conversationId);
    const execution=executionId?p.coordinator.core.read(executionId):null,scopeId=execution?.tasks.find(t=>t.id===taskId)?.scopeId;
    const available=p.materials.catalog(projectId,{teamId,scopeId,conversationId});
    for(const ref of refs||[])if(execution&&!available.some(m=>sameRef(m.sourceRef,ref))){const g=(execution.execution.projectInputGrants||[]).find(g=>sameRef(g.ref,ref));if(g){const m=p.materials.forExecution(executionId,ref),used=execution.execution.projectInputGrants.find(g=>g.materialId===m.id&&g.grantVersion===m.grantVersion);available.push({...m,ref:m.sourceRef,principal:{teamId:used.teamId,scopeId:used.scopeId,conversationId:used.conversationId},projectMaterialId:m.id,path:'source/project/'+m.id+'/v'+ref.version+'/'+m.path});}}
    const materials=available.filter(m=>!refs||refs.some(ref=>sameRef(ref,m.sourceRef))),facts=p.facts.confirmed(projectId);
    const master=p.coordinator.conversations.persistence.load(conversationId).conversation.master;
    const value=p.mutate(projectId,{clientId:'pin-'+digest([conversationId,messageId,executionId,taskId,revision]),kind:'project.context_pinned',payload:{conversationId,messageId,executionId,taskId,revision}},(s,emit)=>{
      const local=p.coordinator.conversations.local,connections=p.coordinator.conversations.persistence.load(conversationId).connections.filter(c=>{if(c.status!=='active'||!c.projectConnectionId)return false;try{local.get(conversationId,c.id);}catch{return false;}return !refs&&c.id===p.coordinator.conversations.persistence.load(conversationId).conversation.localConnectionId||refs?.some(ref=>local.index.get(ref.id)?.connectionId===c.id);});
      const context={id:'context_'+digest([conversationId,messageId,executionId,taskId,revision]).slice(0,28),projectId,conversationId,messageId,executionId,taskId,revision,epoch:executionId?'worker:'+(execution.agents.find(a=>a.id===execution.tasks.find(t=>t.id===taskId)?.ownerId)?.activationId||revision):master?.contextEpoch||0,status:'active',grantRefs:materials.map(m=>({materialId:m.id,grantVersion:m.grantVersion,ref:m.sourceRef,principal:m.principal||{teamId,scopeId,conversationId}})),connectionRefs:connections.map(c=>({id:c.projectConnectionId,grantVersion:c.projectGrantVersion})),factRefs:facts.map(f=>({id:f.id,factVersion:f.factVersion})),createdAt:Date.now()};
      context.parentContextIds=[...new Set(parentContextIds)];for(const id of context.parentContextIds)if(!s.contexts.some(c=>c.id===id&&c.status==='active'))fail('CONTEXT_REVOKED');
      s.contexts.push(context);emit('project.context_pinned',{conversationId,messageId,executionId});return context;
    });
    this.assertCurrent(value);
    const state=p.state(projectId),teams=state.teams.map(({id,name,description,version})=>({id,name,description,version,bindings:state.bindings.filter(b=>b.projectTeamId===id&&!p.coordinator.workspace?.isDeleted('execution',b.executionId)).map(({executionId,runtimeTeamId,scopeId})=>({executionId,runtimeTeamId,scopeId}))}));
    return {ref:value,teams,materials:materials.filter(m=>value.grantRefs.some(g=>g.materialId===m.id&&g.grantVersion===m.grantVersion)),facts:facts.filter(f=>value.factRefs.some(v=>v.id===f.id&&v.factVersion===f.factVersion))};
  }
  assertCurrent(ref){
    const p=this.projects,s=p.state(ref.projectId),current=s.contexts.find(c=>c.id===ref.id);
    if(!current||current.status!=='active')fail('CONTEXT_REVOKED','The project context has been withdrawn');
    for(const g of current.grantRefs)p.materials.resolve(ref.projectId,g.ref,{materialId:g.materialId,grantVersion:g.grantVersion,...g.principal});
    for(const g of current.connectionRefs||[]){const c=p.connections.get(ref.projectId,g.id);if(c.status!=='active'||c.grantVersion!==g.grantVersion)fail('CONTEXT_REVOKED');p.connections.source(c);}
    for(const f of current.factRefs){const value=s.facts.find(v=>v.id===f.id&&v.factVersion===f.factVersion&&['confirmed','superseded'].includes(v.status));if(!value)fail('CONTEXT_REVOKED');for(const evidence of value.evidenceRefs)p.materials.resolve(ref.projectId,evidence);}
  }
  assertTask(executionId,taskId){
    const p=this.projects,projectId=p.projectFor('execution',executionId),task=p.coordinator.core.read(executionId).tasks.find(t=>t.id===taskId);
    if(!projectId||!task)return;const context=p.state(projectId).contexts.findLast(c=>c.executionId===executionId&&c.taskId===taskId&&c.revision===task.taskVersion+':'+task.inputDigest);
    if(context)this.assertCurrent(context);
  }
  invalidate(s,material,emit,tx){
    const invalidFacts=new Set();for(const f of s.facts)if(f.evidenceRefs.some(ref=>sameRef(ref,material.sourceRef))){f.status='invalidated';f.invalidatedAt=Date.now();invalidFacts.add(f.id);}
    const directly=s.contexts.filter(c=>c.grantRefs.some(g=>g.materialId===material.id)||c.factRefs.some(f=>invalidFacts.has(f.id)));
    this.invalidateContexts(s,directly,emit,tx,material);
    for(const m of s.materials.filter(m=>m.status==='active'&&m.parentGrant?.materialId===material.id)){m.status='revoked';m.grantVersion++;m.revokedAt=Date.now();this.invalidate(s,m,emit,tx);}
    emit('project.context_invalidated',{materialId:material.id});
  }
  invalidateConnection(s,connection,emit,tx){
    this.invalidateContexts(s,s.contexts.filter(c=>c.connectionRefs?.some(g=>g.id===connection.id)),emit,tx,undefined,connection.id);
    emit('project.connection_context_invalidated',{projectConnectionId:connection.id});
  }
  invalidateContexts(s,directly,emit,tx,material,connectionId){
    const affectedContextIds=new Set();
    const pending=[...directly],processed=new Set();
    for(let index=0;index<pending.length;index++){const affected=pending[index];if(processed.has(affected.id))continue;processed.add(affected.id);
      const related=s.contexts.filter(c=>c.conversationId===affected.conversationId&&c.epoch===affected.epoch&&c.createdAt>=affected.createdAt);
      for(const c of related){c.status='revoked';c.invalidatedAt=Date.now();affectedContextIds.add(c.id);}
      const state=this.projects.coordinator.conversations.persistence.load(affected.conversationId),first=state.messages.findIndex(m=>m.id===affected.messageId);
      const hidden=first<0?state.messages.map(m=>m.id):state.messages.slice(first).map(m=>m.id);
      let restriction=s.restrictions.find(r=>r.id===affected.conversationId);
      if(!restriction){restriction={id:affected.conversationId,revision:0,hiddenMessageIds:[]};s.restrictions.push(restriction);}
      restriction.revision++;restriction.hiddenMessageIds=[...new Set([...restriction.hiddenMessageIds,...hidden])];
      const invalidFacts=new Set();for(const f of s.facts)if(f.producerContextId&&affectedContextIds.has(f.producerContextId)&&!['invalidated','withdrawn'].includes(f.status)){f.status='invalidated';f.invalidatedAt=Date.now();invalidFacts.add(f.id);}
      for(const c of s.contexts)if(!processed.has(c.id)&&(c.parentContextIds?.some(id=>affectedContextIds.has(id))||c.factRefs.some(f=>invalidFacts.has(f.id))))pending.push(c);
    }
    if(!tx)return;
    const p=this.projects,derived=[];
    for(const link of s.links.filter(l=>l.kind==='execution')){
      const before=stagedExecution(p,tx,link.recordId),granted=material&&(before.execution.projectInputGrants||[]).some(g=>g.materialId===material.id),contexts=s.contexts.filter(c=>c.executionId===link.recordId&&affectedContextIds.has(c.id)&&before.tasks.some(t=>t.id===c.taskId&&c.revision===t.taskVersion+':'+t.inputDigest)),taskIds=new Set(contexts.map(c=>c.taskId));
      if(granted)for(const t of before.tasks)if(t.inputs.some(ref=>sameRef(ref,material.sourceRef)))taskIds.add(t.id);
      if(connectionId)for(const t of before.tasks)if(t.inputs.some(ref=>{const entry=p.coordinator.conversations.local.index.get(ref.id);if(!entry)return false;const c=p.coordinator.conversations.persistence.load(entry.conversationId).connections.find(c=>c.id===entry.connectionId);return c?.projectConnectionId===connectionId;}))taskIds.add(t.id);
      if(!taskIds.size)continue;
      changeExecution(p,tx,link.recordId,(next,ev)=>{
        for(const t of next.tasks.filter(t=>taskIds.has(t.id))){
          t.contextRevoked=true;for(const a of next.agents.filter(a=>a.scopeId===t.scopeId))a.contextRevoked=true;
          for(const a of next.artifacts.filter(a=>a.taskId===t.id)){a.verified=false;a.status='superseded';derived.push(a.id);}
          if(t.status==='done'){t.outputVerified=false;continue;}if(t.status==='cancelled')continue;
          const hold='project-context:'+s.project.id;t.holds=[...new Set([...(t.holds||[]),hold])];t.held=true;t.leaseId=null;t.leaseExpiresAt=0;
          t.status=p.coordinator.core.executor?.hasActive(link.recordId,t.id)||t.nativeStopConfirmed===false||t.status==='unknown'?'quiescing':'paused';t.reason='Project context withdrawn; revise inputs before resuming';
        }ev('project.context_withdrawn',{taskIds:[...taskIds]});
      });
    }
    for(const m of s.materials.filter(m=>m.status==='active'&&m.sourceRef.kind==='artifact'&&derived.includes(m.sourceRef.id))){m.status='revoked';m.grantVersion++;m.revokedAt=Date.now();this.invalidate(s,m,emit,tx);}
  }
  async stopInvalidated(projectId){
    const p=this.projects,service=p.coordinator.conversations,state=p.state(projectId);
    const conversations=[...new Set(state.contexts.filter(c=>c.status==='revoked').map(c=>c.conversationId))];
    await Promise.allSettled(conversations.filter(id=>service.active.has(id)).map(id=>service.interrupt(id)));
    for(const link of state.links.filter(l=>l.kind==='execution'))for(const task of p.coordinator.core.read(link.recordId).tasks.filter(t=>t.contextRevoked&&!['done','cancelled'].includes(t.status))){
      const runtime=p.coordinator.core,receipt=await runtime.command({commandId:'revoke-'+digest([projectId,link.recordId,task.id,task.taskVersion]),actor:{kind:'system',id:'project-context',scopeId:'project:'+projectId},kind:'control.pause',payload:{executionId:link.recordId,target:{kind:'task',id:task.id}}});
      await Promise.all(runtime.pendingControls||[]);runtime.update(link.recordId,{kind:'project.context_stopped'},next=>{next.tasks.find(t=>t.id===task.id).contextControlId=receipt.result.controlId;});
    }
  }
  async prepareConversation(conversationId){
    const p=this.projects,projectId=p.projectFor('conversation',conversationId),restriction=p.state(projectId).restrictions.find(r=>r.id===conversationId);
    if(!restriction)return;const service=p.coordinator.conversations,s=service.persistence.load(conversationId),master=s.conversation.master;
    if((master.contextRevision||0)>=restriction.revision)return;
    if(service.quarantined.has(conversationId)||s.messages.some(m=>m.nativeStarted&&m.nativeStopConfirmed===false))fail('RECONCILE_REQUIRED');
    if(master.sessionRef)await service.adapter.closeSession?.(master.sessionRef);
    service.persistence.mutate(conversationId,'conversation.context_reset',(next,emit)=>{const m=next.conversation.master;m.sessionRef=null;m.activationId=newId('chat_context');m.contextEpoch=(m.contextEpoch||0)+1;m.contextRevision=restriction.revision;m.contextSync={version:1,pendingReplyIds:[]};emit('conversation.context_reset',{conversationId});});
  }
  filterConversation(state){
    const projectId=this.projects.projectFor('conversation',state.conversation.id),restriction=this.projects.state(projectId).restrictions.find(r=>r.id===state.conversation.id);
    if(!restriction)return state;const hidden=new Set(restriction.hiddenMessageIds);return {...state,messages:state.messages.filter(m=>!hidden.has(m.id))};
  }
  executionLineage(snapshot){const projectId=this.projects.projectFor('execution',snapshot.execution.id);return this.projects.state(projectId).contexts.filter(c=>c.executionId===snapshot.execution.id&&c.status==='active').map(c=>c.id);}
  filterExecutionMessages(snapshot){
    const projectId=this.projects.projectFor('execution',snapshot.execution.id),contexts=this.projects.state(projectId).contexts.filter(c=>c.executionId===snapshot.execution.id&&c.status==='revoked');
    if(!contexts.length)return snapshot.messages;
    const first=Math.min(...contexts.map(c=>c.createdAt));return snapshot.messages.map(m=>m.createdAt>=first?{...m,text:'[Project context withdrawn]'}:m);
  }
  reader(pinned){
    let bytes;return ({path,offset=0,length=32768})=>{if(path!==projectContextPath)return undefined;this.assertCurrent(pinned.ref);bytes??=Buffer.from(JSON.stringify({projectId:pinned.ref.projectId,facts:pinned.facts,teams:pinned.teams,materials:pinned.materials.map(m=>({id:m.id,name:m.name,path:m.path,ref:m.sourceRef}))}));const end=Math.min(bytes.length,offset+length),content=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset,end),{stream:end<bytes.length}),nextOffset=offset+Buffer.byteLength(content);return {content,size:bytes.length,nextOffset,eof:nextOffset>=bytes.length};};
  }
}

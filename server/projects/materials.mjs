import { digest, fail } from '../core/contracts.mjs';
import { sameRef, validateRefs } from '../core/scopes.mjs';

export class ProjectMaterials {
  constructor(projects){this.projects=projects;}
  list(projectId){return this.projects.state(projectId).materials;}
  get(projectId,id){const value=this.list(projectId).find(m=>m.id===id);if(!value)fail('SCOPE_DENIED','Material is outside this project');return value;}
  source(projectId,{conversationId,executionId,ref}){
    validateRefs([ref]);const p=this.projects,runtime=p.coordinator.core;
    if(ref.kind==='attachment'){
      p.assertMember(projectId,'conversation',conversationId);
      const a=p.coordinator.conversations.persistence.load(conversationId).attachments.find(a=>a.id===ref.id&&a.digest===ref.digest&&(a.materialVersion||1)===ref.version);
      if(!a||p.coordinator.conversations.local.index.has(a.id))fail('SCOPE_DENIED','The original material is not granted');
      if(a.parseStatus!=='ready')fail('ATTACHMENT_NOT_READY');
      return {name:a.name,path:a.storageName||a.name,size:a.size,digest:a.digest,format:a.format,conversationId,sourceRef:ref};
    }
    p.assertMember(projectId,'execution',executionId);const s=runtime.read(executionId);
    if(conversationId&&conversationId!==s.execution.conversationId)fail('SCOPE_DENIED');
    if(ref.kind==='artifact'){
      const v=s.artifactVersions.find(v=>v.artifactId===ref.id&&v.artifactVersion===ref.version&&v.digest===ref.digest),task=s.tasks.find(t=>t.id===v?.taskId);
      if(!v?.verified||task&&(task.status!=='done'||task.outputVerified===false||v.inputDigest&&v.inputDigest!==task.inputDigest))fail('STALE_INPUTS');
    }
    const value=runtime.artifacts.describeMaterial(ref,executionId);return {...value,name:value.path,conversationId:s.execution.conversationId,executionId,sourceRef:ref};
  }
  share(projectId,{clientId,conversationId,executionId,ref,audience={kind:'project'}}){
    if(!['project','teams'].includes(audience?.kind)||audience.kind==='teams'&&(!Array.isArray(audience.teamIds)||!audience.teamIds.length||audience.teamIds.some(id=>!this.projects.state(projectId).teams.some(t=>t.id===id))))fail('SCOPE_DENIED');
    audience=audience.kind==='project'?{kind:'project'}:{kind:'teams',teamIds:[...new Set(audience.teamIds)].sort()};
    const source=this.source(projectId,{conversationId,executionId,ref}),id='pm_'+digest([projectId,ref,audience]).slice(0,28);
    return this.projects.mutate(projectId,{clientId,kind:'project.material_shared',payload:{conversationId,executionId,ref,audience}},(s,emit)=>{
      let m=s.materials.find(m=>m.id===id);if(m?.status==='active')return m;
      if(m)Object.assign(m,{status:'active',grantVersion:m.grantVersion+1,sharedAt:Date.now()});
      else{s.materials.push(m={id,...source,audience,status:'active',grantVersion:1,sharedAt:Date.now()});}
      emit('project.material_shared',{materialId:id,grantVersion:m.grantVersion,conversationId:source.conversationId});return m;
    });
  }
  resolve(projectId,ref,{teamId,scopeId,conversationId,owner=false,materialId,grantVersion}={}){
    validateRefs([ref]);const m=this.list(projectId).find(m=>(!materialId||m.id===materialId)&&sameRef(m.sourceRef,ref)&&m.status==='active'&&this.allowed(m.audience,{teamId,scopeId,conversationId,owner}));
    if(!m||grantVersion!==undefined&&m.grantVersion!==grantVersion)fail('SCOPE_DENIED','Project material grant is unavailable');
    if(m.parentGrant)this.resolve(projectId,ref,{...m.parentGrant,materialId:m.parentGrant.materialId,grantVersion:m.parentGrant.grantVersion});this.source(projectId,{...m,ref:m.sourceRef});return m;
  }
  allowed(a,{teamId,scopeId,conversationId,owner}={}){return owner||a.kind==='project'||a.kind==='teams'&&teamId&&a.teamIds.includes(teamId)||a.kind==='scopes'&&(scopeId&&a.scopeIds.includes(scopeId)||!scopeId&&!teamId&&conversationId&&a.conversationIds.includes(conversationId));}
  catalog(projectId,{teamId,scopeId,conversationId}={}){
    return this.list(projectId).filter(m=>m.status==='active'&&!(m.conversationId===conversationId&&m.sourceRef.kind==='attachment')&&this.allowed(m.audience,{teamId,scopeId,conversationId})).flatMap(m=>{try{this.resolve(projectId,m.sourceRef,{teamId,scopeId,conversationId,materialId:m.id});return [{...m,ref:m.sourceRef,projectMaterialId:m.id,path:'source/project/'+m.id+'/v'+m.sourceRef.version+'/'+m.path}];}catch{return [];}});
  }
  async revoke(projectId,{clientId,materialId}){
    const result=this.projects.mutate(projectId,{clientId,kind:'project.material_revoked',payload:{materialId}},(s,emit,tx)=>{
      const m=s.materials.find(m=>m.id===materialId);if(!m)fail('SCOPE_DENIED');
      if(m.status==='revoked')return m;m.status='revoked';m.grantVersion++;m.revokedAt=Date.now();
      this.projects.contexts.invalidate(s,m,emit,tx);emit('project.material_revoked',{materialId,grantVersion:m.grantVersion});return m;
    });
    await this.projects.contexts.stopInvalidated(projectId);return result;
  }
  forExecution(executionId,ref){
    const p=this.projects,projectId=p.projectFor('execution',executionId),s=p.coordinator.core.read(executionId);
    for(const g of (s.execution.projectInputGrants||[]).filter(g=>sameRef(g.ref,ref)))try{return this.resolve(projectId,ref,{materialId:g.materialId,grantVersion:g.grantVersion,teamId:g.teamId,scopeId:g.scopeId,conversationId:g.conversationId});}catch{}
    fail('SCOPE_DENIED','Execution has no current pinned project grant');
  }
  assertExecution(snapshot,task){
    for(const ref of task?task.inputs:(snapshot.execution.projectInputGrants||[]).map(g=>g.ref))if(snapshot.execution.projectInputGrants?.some(g=>sameRef(g.ref,ref)))this.forExecution(snapshot.execution.id,ref);
  }
}

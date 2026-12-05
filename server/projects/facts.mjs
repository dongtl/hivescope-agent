import { digest, fail } from '../core/contracts.mjs';
import { validateRefs } from '../core/scopes.mjs';

export class ProjectFacts {
  constructor(projects){this.projects=projects;}
  list(projectId){return this.projects.state(projectId).facts;}
  propose(projectId,{clientId,conversationId,text,evidenceRefs=[],supersedesFactId,producerContextId},actor={kind:'human',id:'local-user'}){
    this.projects.assertMember(projectId,'conversation',conversationId);
    if(typeof text!=='string'||!text.trim()||text.length>16000)fail('INVALID_COMMAND');validateRefs(evidenceRefs);
    for(const ref of evidenceRefs)this.projects.materials.resolve(projectId,ref);
    if(actor.kind!=='human'){const context=this.projects.state(projectId).contexts.find(c=>c.id===producerContextId&&c.conversationId===conversationId);if(!context)fail('SCOPE_DENIED');this.projects.contexts.assertCurrent(context);}else producerContextId=undefined;
    return this.projects.mutate(projectId,{clientId,kind:'project.fact_proposed',payload:{conversationId,text,evidenceRefs,supersedesFactId,producerContextId},actor},(s,emit)=>{
      const previous=supersedesFactId&&s.facts.find(f=>f.id===supersedesFactId&&f.status==='confirmed');if(supersedesFactId&&!previous)fail('VERSION_CONFLICT');
      const value={id:'fact_'+digest(clientId).slice(0,28),text:text.trim(),status:'proposed',factVersion:(previous?.factVersion||0)+1,conversationId,evidenceRefs,producerContextId,supersedesFactId:supersedesFactId||null,createdAt:Date.now()};
      s.facts.push(value);emit('project.fact_proposed',{factId:value.id,conversationId});return value;
    });
  }
  proposeFromCatalog(projectId,{clientId,conversationId,text,evidenceMaterialIds=[],supersedesFactId,producerContextId},actor){
    if(!Array.isArray(evidenceMaterialIds)||evidenceMaterialIds.length>1000||evidenceMaterialIds.some(id=>typeof id!=='string'))fail('INVALID_COMMAND');
    const evidenceRefs=[...new Set(evidenceMaterialIds)].sort().map(id=>{const m=this.projects.materials.get(projectId,id);this.projects.materials.resolve(projectId,m.sourceRef,{materialId:id});return m.sourceRef;});
    return this.propose(projectId,{clientId,conversationId,text,evidenceRefs,supersedesFactId,producerContextId},actor);
  }
  confirm(projectId,{clientId,factId,factVersion},actor={kind:'human',id:'local-user'}){
    if(actor.kind!=='human')fail('SCOPE_DENIED','A project decision requires human confirmation');
    return this.projects.mutate(projectId,{clientId,kind:'project.fact_confirmed',payload:{factId,factVersion},actor},(s,emit)=>{
      const f=s.facts.find(f=>f.id===factId);if(!f)fail('SCOPE_DENIED');if(f.factVersion!==factVersion||!['proposed','confirmed'].includes(f.status))fail('VERSION_CONFLICT');
      if(f.producerContextId)this.projects.contexts.assertCurrent(s.contexts.find(c=>c.id===f.producerContextId));
      for(const ref of f.evidenceRefs)this.projects.materials.resolve(projectId,ref);
      if(f.supersedesFactId&&f.status!=='confirmed'){const previous=s.facts.find(x=>x.id===f.supersedesFactId&&x.status==='confirmed');if(!previous)fail('VERSION_CONFLICT');previous.status='superseded';}
      f.status='confirmed';f.confirmedAt=Date.now();emit('project.fact_confirmed',{factId,conversationId:f.conversationId});return f;
    });
  }
  async withdraw(projectId,{clientId,factId,factVersion},actor={kind:'human',id:'local-user'}){
    if(actor.kind!=='human')fail('SCOPE_DENIED');
    const value=this.projects.mutate(projectId,{clientId,kind:'project.fact_withdrawn',payload:{factId,factVersion},actor},(s,emit,tx)=>{
      const f=s.facts.find(f=>f.id===factId);if(!f)fail('SCOPE_DENIED');if(f.factVersion!==factVersion||!['proposed','confirmed'].includes(f.status))fail('VERSION_CONFLICT');
      f.status='withdrawn';f.withdrawnAt=Date.now();this.projects.contexts.invalidateContexts(s,s.contexts.filter(c=>c.factRefs.some(r=>r.id===factId)),emit,tx);
      emit('project.fact_withdrawn',{factId,conversationId:f.conversationId});return f;
    });await this.projects.contexts.stopInvalidated(projectId);return value;
  }
  confirmed(projectId){return this.list(projectId).filter(f=>f.status==='confirmed').filter(f=>f.evidenceRefs.every(ref=>{try{this.projects.materials.resolve(projectId,ref);return true;}catch{return false;}}));}
}

import { digest, fail, stream } from '../core/contracts.mjs';

export class ProjectTeams {
  constructor(projects){this.projects=projects;}
  get(projectId,id){const value=this.projects.state(projectId).teams.find(t=>t.id===id);if(!value)fail('SCOPE_DENIED','Team is outside this project');return value;}
  register(projectId,{clientId,name,description=''}){
    if(typeof name!=='string'||!name.trim()||name.length>120||typeof description!=='string'||description.length>2000)fail('INVALID_COMMAND');
    return this.projects.mutate(projectId,{clientId,kind:'project.team_registered',payload:{name,description}},(s,emit)=>{const team={id:'pt_'+digest([projectId,clientId]).slice(0,28),name:name.trim(),description,status:'registered',createdAt:Date.now()};s.teams.push(team);emit('project.team_registered',{projectTeamId:team.id});return team;});
  }
  projectForExecution(c,id){const source=c.changes.find(x=>x.kind==='execution'&&x.id===id)?.body||this.projects.coordinator.core.read(id).execution;return this.projects.projectFor('conversation',source.conversationId);}
  change(c,projectId,kind,body){
    const s=stream('project',projectId),pending=c.changes.find(x=>x.streamId===s&&x.kind===kind&&x.id===body.id),previous=pending?.body||this.projects.repository.entity(s,kind,body.id);
    c.expected[s]??=this.projects.repository.head(s);
    if(pending)pending.body={...previous,...body};else c.changes.push({streamId:s,kind,id:body.id,version:(previous?.version||0)+1,body:{...previous,...body}});
    if(!c.events.some(e=>e.streamId===s&&e.kind==='project.organization_updated'))c.events.push({streamId:s,kind:'project.organization_updated',data:{projectId},actor:{kind:'system',id:'project-teams'},timestamp:Date.now()});
  }
  prepareCommit(c){
    const sourceTeams=c.changes.filter(x=>x.kind==='team'&&x.body&&x.version===1&&x.streamId.startsWith('execution:'));
    for(const x of sourceTeams){
      const executionId=x.streamId.slice('execution:'.length),projectId=this.projectForExecution(c,executionId),source=x.body;
      if(!projectId)continue;
      const projectTeamId=source.projectTeamId||(!source.parentId?'pt_'+digest([projectId,'coordinator']).slice(0,28):'pt_'+digest([executionId,source.id]).slice(0,28));
      const existing=this.projects.state(projectId).teams.find(t=>t.id===projectTeamId);
      if(source.projectTeamId&&!existing)fail('SCOPE_DENIED','Unknown project team binding');
      if(!existing)this.change(c,projectId,'projectTeam',{id:projectTeamId,name:source.name,description:source.description||'',status:'registered',createdAt:source.createdAt});
      x.body={...source,projectTeamId};
      this.change(c,projectId,'teamBinding',{id:executionId+':'+source.id,projectTeamId,executionId,runtimeTeamId:source.id,scopeId:source.scopeId,createdAt:Date.now()});
    }
    for(const x of c.changes.filter(x=>x.kind==='agent'&&x.body&&x.version===1&&x.streamId.startsWith('execution:'))){
      const executionId=x.streamId.slice('execution:'.length),projectId=this.projectForExecution(c,executionId);if(!projectId)continue;
      const team=c.changes.find(t=>t.kind==='team'&&t.id===x.body.teamId)?.body||this.projects.coordinator.core.read(executionId).teams.find(t=>t.id===x.body.teamId);
      if(!team?.projectTeamId)continue;
      const requested=x.body.projectMemberId,existing=requested&&this.projects.state(projectId).members.find(m=>m.id===requested&&m.projectTeamId===team.projectTeamId);if(requested&&!existing)fail('SCOPE_DENIED');
      const lead=team.leadId===x.id,projectMemberId=requested||'member_'+digest([team.projectTeamId,lead?'lead':x.id]).slice(0,28);
      this.change(c,projectId,'projectMember',{id:projectMemberId,projectTeamId:team.projectTeamId,name:existing?.name||x.body.name,role:existing?.role||x.body.role,createdAt:this.projects.state(projectId).members.find(m=>m.id===projectMemberId)?.createdAt||Date.now()});x.body={...x.body,projectMemberId};
    }
    return c;
  }
  roster(projectId){
    const p=this.projects,state=p.state(projectId),runtime=p.coordinator.core;
    return state.teams.map(team=>{const bindings=state.bindings.filter(b=>b.projectTeamId===team.id),activities=bindings.filter(b=>!p.coordinator.workspace?.isDeleted('execution',b.executionId)).map(b=>{const s=runtime.read(b.executionId),agents=s.agents.filter(a=>a.teamId===b.runtimeTeamId),runningCount=agents.filter(a=>a.status==='working'&&[...runtime.executor?.active.values()||[]].some(item=>item.executionId===b.executionId&&item.assignment.agentId===a.id&&item.session)).length;return {executionId:b.executionId,runtimeTeamId:b.runtimeTeamId,status:s.execution.status,runningCount,queuedCount:agents.filter(a=>a.status==='queued').length,unknownCount:agents.filter(a=>a.status==='quarantined').length};});return {...team,members:state.members.filter(m=>m.projectTeamId===team.id),activities,runningCount:activities.reduce((n,a)=>n+a.runningCount,0),queuedCount:activities.reduce((n,a)=>n+a.queuedCount,0),unknownCount:activities.reduce((n,a)=>n+a.unknownCount,0)};});
  }
}

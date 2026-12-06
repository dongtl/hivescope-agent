import { randomUUID } from 'node:crypto';
import { digest, fail } from './contracts.mjs';
import { grant } from './scopes.mjs';

export const discussionReadTools=['document.read','file.read','file.list'];
export const discussionCoordinatorTools=[...discussionReadTools,'hive.delegate','hive.request'];
const id=prefix=>prefix+'_'+randomUUID();
const positive=(value,fallback)=>Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):fallback;
export function initializeDiscussion({execution,team,agent,task,scope,participants,channelId,originChannelMessageId,resolveTeam,now}){
  const locale=execution.locale,en=locale==='en';
  const maxTurns=positive(process.env.HIVE_DISCUSSION_MAX_TURNS,24),maxRounds=positive(process.env.HIVE_DISCUSSION_MAX_ROUNDS,3);
  participants??=[{name:en?'Analysis':'分析视角',role:en?'Assess feasibility and useful approaches':'分析可行性与可取路径'},{name:en?'Independent review':'独立评审',role:en?'Question assumptions and identify risks':'质疑假设并识别风险'}];
  if(!Array.isArray(participants)||!participants.length||participants.length>=maxTurns)fail('INVALID_COMMAND','Invalid discussion participants');
  const seen=new Set();participants=participants.map(p=>{if(!p||typeof p!=='object')fail('INVALID_COMMAND');if(p.projectTeamId){if(seen.has(p.projectTeamId))fail('INVALID_COMMAND');seen.add(p.projectTeamId);const registered=resolveTeam(p.projectTeamId);return {...p,name:registered.name,role:p.role||registered.description};}if(typeof p.name!=='string'||!p.name.trim()||p.name.length>120||p.role&&typeof p.role!=='string')fail('INVALID_COMMAND');return {...p,name:p.name.trim()};});
  execution.mode='discussion';execution.discussion={round:0,maxTurns,maxRounds,primaryTaskId:task.id,channelId:channelId||null,questionMessageId:originChannelMessageId||id('message'),outcome:null};
  const question={id:execution.discussion.questionMessageId,channel:'all',teamId:team.id,sender:{kind:'human',id:'local-user'},text:execution.goal,replyRequested:false,createdAt:now};
  const result={teams:[team],agents:[agent],scopes:[scope],tasks:[task],messages:[question]};
  const singleChannel=Boolean(channelId)&&participants.length===1;
  scope.toolIds=[...(singleChannel?discussionReadTools:discussionCoordinatorTools)];agent.capabilities=[...scope.toolIds];
  Object.assign(task,{purpose:singleChannel?'discussion':'discussion_summary',acceptance:{kind:'conversation'},capabilities:[...scope.toolIds],discussionQuestionId:question.id});
  if(singleChannel){team.name=participants[0].name;team.projectTeamId=participants[0].projectTeamId;team.description=participants[0].role||'';agent.name=team.name;agent.role='lead';if(participants[0].projectMemberId){agent.projectMemberId=participants[0].projectMemberId;execution.discussion.projectMemberId=participants[0].projectMemberId;}task.goal=execution.goal;return result;}
  task.title=en?'Synthesize discussion':'汇总讨论';task.status='waiting_dependencies';task.preferredAgentId=agent.id;
  for(const p of participants){
    const teamId=id('team'),leadId=id('agent'),scopeId=id('scope'),taskId=id('task');
    result.teams.push({id:teamId,name:p.name,description:p.role||'',projectTeamId:p.projectTeamId||null,parentId:team.id,leadId,scopeId,status:'active',createdAt:now});
    result.agents.push({id:leadId,name:p.name,role:'lead',teamId,scopeId,activationId:id('activation'),status:'idle',capabilities:[...discussionReadTools],createdAt:now});
    result.scopes.push(grant({id:scopeId,conversationId:execution.conversationId,executionId:execution.id,teamId,parentScopeId:scope.id,readRefs:execution.inputs,writeRootRef:id('workspace'),toolIds:discussionReadTools}));
    const goal=execution.goal+(p.role?'\nPerspective: '+p.role:'');
    result.tasks.push({...task,id:taskId,title:p.name,goal,purpose:'discussion',teamId,scopeId,parentTaskId:task.id,dependencyIds:[],inputs:structuredClone(execution.inputs),capabilities:[...discussionReadTools],preferredAgentId:leadId,status:'ready',inputDigest:digest({goal,inputs:execution.inputs,acceptance:{kind:'conversation'}})});
    task.dependencyIds.push(taskId);
  }
  return result;
}
export function guardDiscussion(snapshot,actor,kind,p){
  if(snapshot.execution.mode!=='discussion')return;
  if(!['team.create','task.delegate','team.message','team.chat.retry','team.chat.cancel'].includes(kind))fail('SCOPE_DENIED','Discussion cannot change business state or share permissions');
  const current=actor.kind==='agent'&&snapshot.tasks.find(t=>t.ownerId===actor.id&&t.status==='running');
  if(['team.create','task.delegate'].includes(kind)&&actor.kind==='agent'&&current?.purpose!=='discussion_summary')fail('SCOPE_DENIED','Only the discussion coordinator may organize perspectives');
  if(kind==='task.delegate'){
    if(p.capabilities?.some(tool=>!discussionReadTools.includes(tool)))fail('SCOPE_DENIED');
    if(snapshot.tasks.length>=snapshot.execution.discussion.maxTurns||snapshot.execution.discussion.round>=snapshot.execution.discussion.maxRounds)fail('DISCUSSION_BUDGET','Discussion reached its configured round budget');
  }
}
export function discussionNeedsAdvance(s){
  if(s.execution.mode!=='discussion')return false;const summary=s.tasks.find(t=>t.purpose==='discussion_summary');if(!summary||!['ready','waiting_dependencies'].includes(summary.status))return false;
  const children=s.tasks.filter(t=>t.purpose==='discussion');
  return children.some(t=>!['done','cancelled'].includes(t.status)&&t.nativeStopConfirmed&&['blocked','failed','awaiting_submission'].includes(t.status)&&summary.dependencyIds.includes(t.id));
}
export function advanceDiscussion(s,emit){
  const summary=s.tasks.find(t=>t.purpose==='discussion_summary');
  const failed=s.tasks.filter(t=>t.purpose==='discussion'&&t.nativeStopConfirmed&&['blocked','failed','awaiting_submission','cancelled'].includes(t.status));
  summary.dependencyIds=summary.dependencyIds.filter(id=>!failed.some(t=>t.id===id));summary.taskVersion++;summary.inputDigest=digest({goal:summary.goal,inputs:summary.inputs,failed:failed.map(t=>t.id),dependencies:summary.dependencyIds});
  s.execution.discussion.failedParticipantIds=failed.map(t=>t.id);emit('discussion.partial',{taskIds:failed.map(t=>t.id)});
}
export function settleDiscussion(s,task,text,emit,now){
  if(!text.trim()){task.status='blocked';task.reason='EMPTY_MODEL_RESPONSE';return;}
  const agent=s.agents.find(a=>a.id===task.ownerId),root=s.teams.find(t=>!t.parentId),message={id:id('message'),channel:'all',teamId:root.id,sourceTeamId:task.teamId,sender:{kind:'agent',id:agent.id,scopeId:agent.scopeId},text,replyTo:s.execution.discussion.questionMessageId,createdAt:now};
  s.messages.push(message);emit('discussion.message',message);
  const children=s.tasks.filter(t=>t.parentTaskId===task.id),pending=children.filter(t=>!['done','cancelled'].includes(t.status)&&!(t.nativeStopConfirmed&&['blocked','failed'].includes(t.status)));
  if(task.purpose==='discussion_summary'){
    s.execution.discussion.round++;
    if(pending.length){task.status='waiting_dependencies';task.dependencyIds=pending.map(t=>t.id);task.reason='waiting for discussion perspectives';return;}
  }
  Object.assign(task,{status:'done',outputVerified:true,artifactRefs:[],finishedAt:now,completionReceipt:{messageId:message.id,verifiedBy:'native-discussion-response'}});
  if(task.purpose==='discussion_summary'||!s.tasks.some(t=>t.purpose==='discussion_summary')){
    s.execution.status='completed';s.execution.finishedAt=now;s.execution.discussion.outcome=s.tasks.some(t=>t.purpose==='discussion'&&t.status!=='done')?'partial':'complete';emit('discussion.completed',{executionId:s.execution.id,outcome:s.execution.discussion.outcome});
  }
}
export function retryDiscussion(s,p,actor,emit){
  if(actor.kind!=='human'||s.execution.mode!=='discussion')fail('SCOPE_DENIED');
  const t=s.tasks.find(t=>t.id===p.taskId&&['discussion','discussion_summary'].includes(t.purpose));if(!t)fail('TASK_NOT_FOUND');
  if(t.status==='done')return {taskId:t.id,status:t.status};
  if(!t.nativeStopConfirmed||t.status==='unknown'||t.pendingEffects?.length)fail('RECONCILE_REQUIRED');if(t.held)fail('CONTROL_PENDING');
  t.taskVersion++;t.inputDigest=digest({goal:t.goal,inputs:t.inputs,retry:t.taskVersion});Object.assign(t,{status:t.dependencyIds.length?'waiting_dependencies':'ready',reason:null,ownerId:null,attemptId:null,leaseId:null,leaseExpiresAt:null});
  const primary=s.tasks.find(x=>x.id===s.execution.discussion.primaryTaskId);
  if(primary&&primary.id!==t.id&&primary.status==='done'){
    if(primary.nativeStopConfirmed===false||primary.held)fail('RECONCILE_REQUIRED');
    s.execution.discussion.previousSummaryMessageId=primary.completionReceipt.messageId;
    primary.taskVersion++;primary.dependencyIds=[t.id];primary.inputDigest=digest({goal:primary.goal,inputs:primary.inputs,retry:primary.taskVersion,dependencyIds:primary.dependencyIds});
    Object.assign(primary,{status:'waiting_dependencies',reason:null,ownerId:null,attemptId:null,leaseId:null,leaseExpiresAt:null,outputVerified:false,completionReceipt:null});
  }
  s.execution.status='running';s.execution.finishedAt=null;s.execution.discussion.outcome=null;emit('discussion.retried',{taskId:t.id,summaryTaskId:primary?.id});return {taskId:t.id,status:t.status};
}

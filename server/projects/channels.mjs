import { digest, fail, stream } from '../core/contracts.mjs';
import { clientIdentity } from '../conversations/persistence.mjs';
import { queueVisibleCorrection } from '../conversations/context.mjs';
import {validateRefs,sameRef} from '../core/scopes.mjs';
import { stagedExecution } from './transactions.mjs';

export const projectChannelPath='source/project-channel.jsonl';
export class ProjectChannels {
  constructor(projects){this.projects=projects;this.pumping=false;this.closed=false;this.pending=null;}
  channelId(projectId,teamId){return 'channel_'+digest([projectId,teamId]).slice(0,28);}
  appendConversation(tx,conversationId,message){
    const p=this.projects,s=stream('conversation',conversationId),state=p.repository.loadConversation(conversationId);
    tx.expected[s]??=state.headSeq;
    const existing=tx.changes.find(c=>c.streamId===s&&c.kind==='conversation');
    if(existing)existing.body.updatedAt=Date.now();else tx.changes.push({streamId:s,kind:'conversation',id:conversationId,version:state.conversation.version+1,body:structuredClone({...state.conversation,updatedAt:Date.now()})});
    if(message.discussionSummary||message.workDelivery)queueVisibleCorrection(tx.changes.find(c=>c.streamId===s&&c.kind==='conversation').body.master,message.id);
    tx.changes.push({streamId:s,kind:'message',id:message.id,version:1,body:message});tx.events.push({streamId:s,kind:'message.appended',actor:{kind:'human',id:'local-user'},data:{messageId:message.id},timestamp:message.createdAt});
  }
  send(projectId,{clientId,conversationId,teamId,text,locale,replyTo,recipientIds,materialRefs,executionId}){
    if(this.closed)fail('RUNTIME_CLOSING');clientIdentity(clientId);const p=this.projects,team=p.teams.get(projectId,teamId),state=p.state(projectId);p.assertMember(projectId,'conversation',conversationId);
    if(typeof text!=='string'||!text.trim()||text.length>16000||locale!==undefined&&!['en','zh-CN'].includes(locale))fail('INVALID_COMMAND');
    if(recipientIds!==undefined&&(!Array.isArray(recipientIds)||recipientIds.length>1000||recipientIds.some(id=>typeof id!=='string')))fail('INVALID_COMMAND');
    const recipients=[...new Set(recipientIds||[])],channelId=this.channelId(projectId,teamId);
    if(recipients.some(id=>!state.members.some(m=>m.id===id&&m.projectTeamId===teamId)))fail('SCOPE_DENIED','Unknown addressed member');
    if(replyTo&&!state.messages.some(m=>m.id===replyTo&&m.channelId===channelId))fail('SCOPE_DENIED','Quoted message is outside this channel');
    const refs=materialRefs===undefined?[]:validateRefs(materialRefs),sources=refs.map(ref=>{const existing=state.materials.find(m=>sameRef(m.sourceRef,ref)&&m.status==='active');return p.materials.source(projectId,{conversationId:existing?.conversationId||conversationId,executionId:existing?.executionId||executionId,ref});});
    const additions={...(replyTo!==undefined?{replyTo}:{}),...(recipientIds!==undefined?{recipientIds:recipients}:{}),...(materialRefs!==undefined?{materialRefs:refs}:{}),...(executionId?{sourceExecutionId:executionId}:{})};
    return p.mutate(projectId,{clientId,kind:'project.channel_message',payload:{conversationId,teamId,text,locale,...additions}},(s,emit,tx)=>{
      const messageId='message_'+digest([projectId,clientId]).slice(0,28),now=Date.now(),audience={kind:'teams',teamIds:[teamId]};
      const materialGrants=sources.map(source=>{const id='pm_'+digest([projectId,source.sourceRef,audience]).slice(0,28);let m=s.materials.find(m=>m.id===id);if(m&&m.status!=='active')Object.assign(m,{status:'active',grantVersion:m.grantVersion+1,sharedAt:now});else if(!m)s.materials.push(m={id,...source,audience,status:'active',grantVersion:1,sharedAt:now});emit('project.message_material_granted',{messageId,materialId:id,grantVersion:m.grantVersion,projectTeamId:teamId,conversationId});return {materialId:id,grantVersion:m.grantVersion,ref:m.sourceRef,teamId};});
      if(!s.channels.some(c=>c.id===channelId))s.channels.push({id:channelId,projectTeamId:teamId,createdAt:now});
      const message={id:messageId,channelId,projectTeamId:teamId,conversationId,sender:{kind:'human',id:'local-user'},text,locale,...additions,materialGrants,replyRequested:true,replyHandled:false,createdAt:now};s.messages.push(message);
      for(const recipientId of recipients.length?recipients:[null]){const intentId='intent_'+digest([projectId,clientId,...(recipientId?[recipientId]:[])]).slice(0,28);s.intents.push({id:intentId,kind:'channel_reply',messageId,channelId,projectTeamId:teamId,recipientId,conversationId,status:'pending',createdAt:now,payload:{clientId:'channel-'+messageId+(recipientId?'-'+recipientId:''),conversationId,question:text,participants:[{projectTeamId:teamId,role:team.description,...(recipientId?{projectMemberId:recipientId}:{})}],channelId,originChannelMessageId:messageId,materialGrants,projectMaterialIds:materialGrants.map(g=>g.materialId),...(locale?{locale}:{})}});}
      this.appendConversation(tx,conversationId,{id:messageId,clientId,role:'user',text,status:'completed',attachmentIds:[],projectChannelId:channelId,projectTeamId:teamId,createdAt:now});
      emit('project.channel_message',{channelId,projectTeamId:teamId,messageId,conversationId});return {channelId,messageId,status:'registered'};
    });
  }
  messages(projectId,teamId){
    this.projects.teams.get(projectId,teamId);const p=this.projects,s=p.state(projectId),channelId=this.channelId(projectId,teamId);
    const messages=s.messages.filter(m=>m.channelId===channelId).map(m=>{
      if(m.sender.kind!=='human'||m.replyHandled)return {...m,replyState:m.sender.kind==='human'?'replied':undefined};
      const intents=s.intents.filter(i=>i.messageId===m.id),intent=intents.find(i=>i.status!=='completed')||intents[0],executionId=intent?.executionId||m.executionId;
      if(m.replyCancelled){const unknown=intents.some(i=>i.executionId&&p.coordinator.core.read(i.executionId).tasks.some(t=>t.status==='unknown'));return {...m,executionId,replyState:unknown?'unknown':'cancelled'};}
      if(!executionId)return {...m,replyState:intent?.status==='failed'?'failed':'queued',error:intent?.error};
      const e=p.coordinator.core.read(executionId),task=e.tasks.find(t=>t.id===e.execution.discussion.primaryTaskId);
      return {...m,executionId,replyState:task?.status==='unknown'?'unknown':task?.nativeStopConfirmed&&['blocked','failed','paused','awaiting_submission'].includes(task.status)?'failed':task?.status==='running'?'replying':'queued',error:task?.reason};
    });return {channel:s.channels.find(c=>c.id===channelId)||{id:channelId,projectTeamId:teamId},messages,headSeq:s.headSeq};
  }
  async pump(){
    if(this.closed||this.pumping)return;this.pumping=true;
    this.pending=(async()=>{const p=this.projects;
      for(const project of p.list().filter(p=>p.status==='active')){
        for(const queued of p.state(project.id).intents.filter(i=>i.kind==='channel_reply'&&i.status==='pending').slice(0,16)){
          if(this.closed)return;
          const intent=p.state(project.id).intents.find(i=>i.id===queued.id);if(intent?.status!=='pending')continue;
          try{
            for(const g of intent.payload.materialGrants||[])p.materials.resolve(project.id,g.ref,{materialId:g.materialId,grantVersion:g.grantVersion,teamId:intent.projectTeamId});
            const result=await p.startDiscussion(project.id,intent.payload,{kind:'system',id:'project-channel',scopeId:'project-channel:'+project.id});
            p.mutate(project.id,{clientId:'channel-started-'+intent.id,kind:'project.channel_dispatched',payload:{intentId:intent.id,executionId:result.executionId}},(s,emit)=>{const i=s.intents.find(i=>i.id===intent.id),m=s.messages.find(m=>m.id===intent.messageId);i.executionId=result.executionId;if(!['completed','cancelled'].includes(i.status))i.status='started';m.executionId=result.executionId;emit('project.channel_dispatched',{messageId:m.id,executionId:result.executionId,conversationId:m.conversationId});return result;});
            if(p.state(project.id).intents.find(i=>i.id===intent.id)?.status==='cancelled'){await p.coordinator.core.requestControl({executionId:result.executionId,commandId:'channel-cancel-after-start-'+intent.id,actor:{kind:'human',id:'local-user',scopeId:'project-channel-cancel:'+project.id},action:'cancel',target:{kind:'execution',id:result.executionId}});await Promise.all([...(p.coordinator.core.pendingControls||[])]);}
          }catch(error){
            p.mutate(project.id,{clientId:'channel-failed-'+intent.id,kind:'project.channel_failed',payload:{intentId:intent.id,error:error.code||'DISPATCH_FAILED'}},(s,emit)=>{const i=s.intents.find(i=>i.id===intent.id);i.status='failed';i.error=error.code||'DISPATCH_FAILED';emit('project.channel_failed',{messageId:intent.messageId,error:i.error});return {messageId:intent.messageId};});
          }
        }
      }
    })().catch(error=>{this.lastError=error;}).finally(()=>{this.pumping=false;});return this.pending;
  }
  prepareCommit(c){
    const p=this.projects;
    for(const source of c.changes.filter(x=>x.kind==='message'&&x.body?.sender?.kind==='agent'&&x.version===1&&x.streamId.startsWith('execution:'))){
      const executionId=source.streamId.slice('execution:'.length),snapshot=stagedExecution(p,c,executionId),execution=snapshot.execution;
      const primary=snapshot.tasks.find(t=>t.id===execution.discussion?.primaryTaskId);
      if(!execution.discussion||execution.status!=='completed'||primary?.status!=='done'||primary.ownerId!==source.body.sender.id||primary.completionReceipt?.messageId!==source.id)continue;
      if(!execution.discussion.channelId){
        const conversationId=execution.conversationId,s=stream('conversation',conversationId);
        if(p.repository.entity(s,'message',source.id)||c.changes.some(v=>v.streamId===s&&v.kind==='message'&&v.id===source.id))continue;
        this.appendConversation(c,conversationId,{id:source.id,role:'assistant',text:source.body.text,replyTo:execution.triggerMessageId||undefined,discussionSummary:true,discussionOutcome:execution.discussion.outcome,supersedesMessageId:execution.discussion.previousSummaryMessageId||undefined,executionId,createdAt:source.body.createdAt});
        continue;
      }
      if(!execution.discussion?.channelId)continue;
      const projectId=p.projectFor('execution',executionId),s=p.state(projectId),origin=s.messages.find(m=>m.id===source.body.replyTo&&m.channelId===execution.discussion.channelId&&m.sender.kind==='human');if(!origin||origin.replyHandled||origin.replyCancelled)continue;
      const team=p.teams.get(projectId,origin.projectTeamId),member=s.members.find(m=>m.id===execution.discussion.projectMemberId),reply={id:source.id,channelId:origin.channelId,projectTeamId:origin.projectTeamId,conversationId:origin.conversationId,executionId,sender:{kind:'agent',id:member?.id||team.id,name:member?.name||team.name},text:source.body.text,replyTo:origin.id,createdAt:source.body.createdAt};
      const intents=s.intents.filter(i=>i.messageId===origin.id),intent=intents.find(i=>i.recipientId===(execution.discussion.projectMemberId||null))||intents.find(i=>i.executionId===executionId);
      const replyHandled=intents.every(i=>i.id===intent?.id||i.status==='completed');
      p.change(c,projectId,'projectMessage',reply);p.change(c,projectId,'projectMessage',{...origin,replyHandled,executionId});
      if(intent)p.change(c,projectId,'projectIntent',{...intent,status:'completed',executionId});
      this.appendConversation(c,origin.conversationId,{id:reply.id,role:'assistant',text:reply.text,replyTo:origin.id,projectChannelId:origin.channelId,projectTeamId:origin.projectTeamId,displayName:member?.name||team.name,createdAt:reply.createdAt});
      c.events.push({streamId:stream('project',projectId),kind:'project.channel_reply',actor:{kind:'system',id:'project-channel'},data:{messageId:reply.id,conversationId:origin.conversationId,executionId},timestamp:Date.now()});
    }
  }
  record(projectId,channelId,beforeMessageId){
    const s=this.projects.state(projectId),channel=s.channels.find(c=>c.id===channelId);if(!channel)fail('SCOPE_DENIED');
    const messages=s.messages.filter(m=>m.channelId===channelId),index=messages.findIndex(m=>m.id===beforeMessageId);if(index<0)fail('SCOPE_DENIED');const rows=messages.slice(0,index);
    const revokedExecutions=new Set(s.contexts.filter(c=>c.status==='revoked'&&c.executionId).map(c=>c.executionId)),hidden=new Set(s.restrictions.flatMap(r=>r.hiddenMessageIds));
    const first=rows.findIndex(m=>revokedExecutions.has(m.executionId)||hidden.has(m.id));
    return {channel,text:[{kind:'project_channel',channelId},...rows.map(({id,sender,text,replyTo,createdAt},i)=>({id,sender,text:first>=0&&i>=first?'[Project context withdrawn]':text,replyTo,createdAt}))].map(r=>JSON.stringify(r)).join('\n')+'\n',count:rows.length};
  }
  reader(projectId,channelId,messageId){
    const record=this.record(projectId,channelId,messageId);
    return {record:{path:projectChannelPath,count:record.count},read:({path,offset=0,length=32768})=>{if(path!==projectChannelPath)return undefined;const bytes=Buffer.from(this.record(projectId,channelId,messageId).text),end=Math.min(bytes.length,offset+length),content=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset,end),{stream:end<bytes.length}),nextOffset=offset+Buffer.byteLength(content);return {content,nextOffset,eof:nextOffset>=bytes.length,size:bytes.length};}};
  }
  contextLineage(projectId,channelId,messageId){
    const s=this.projects.state(projectId),rows=s.messages.filter(m=>m.channelId===channelId),index=rows.findIndex(m=>m.id===messageId);if(index<0)fail('SCOPE_DENIED');
    const ids=new Set(rows.slice(0,index).map(m=>m.executionId).filter(Boolean));return s.contexts.filter(c=>c.status==='active'&&ids.has(c.executionId)).map(c=>c.id);
  }
  async cancel(projectId,{teamId,messageId,clientId}){
    clientIdentity(clientId);const p=this.projects,source=this.messages(projectId,teamId).messages.find(m=>m.id===messageId&&m.sender.kind==='human');if(!source)fail('SCOPE_DENIED');
    const result=p.mutate(projectId,{clientId,kind:'project.channel_cancelled',payload:{teamId,messageId}},(s,emit)=>{const message=s.messages.find(m=>m.id===messageId);if(message.replyHandled)return {messageId,state:'replied',executionIds:[]};message.replyCancelled=true;const intents=s.intents.filter(i=>i.messageId===messageId);for(const intent of intents)if(intent.status!=='completed')intent.status='cancelled';emit('project.channel_cancelled',{messageId,projectTeamId:teamId,conversationId:message.conversationId});return {messageId,state:'cancelled',executionIds:[...new Set(intents.map(i=>i.executionId).filter(Boolean))]};});
    for(const executionId of result.executionIds)await p.coordinator.core.requestControl({executionId,commandId:clientId+'-'+executionId,actor:{kind:'human',id:'local-user',scopeId:'project-channel-cancel:'+projectId},action:'cancel',target:{kind:'execution',id:executionId}});
    await Promise.all([...(p.coordinator.core.pendingControls||[])]);return result;
  }
  async retry(projectId,{teamId,messageId,clientId}){
    clientIdentity(clientId);const p=this.projects,message=this.messages(projectId,teamId).messages.find(m=>m.id===messageId&&m.sender.kind==='human');if(!message)fail('SCOPE_DENIED');p.assertMember(projectId,'conversation',message.conversationId);
    if(message.replyHandled)return {messageId,status:'replied'};
    if(!message.executionId)fail('RECONCILE_REQUIRED');const s=p.coordinator.core.read(message.executionId);
    return (await p.coordinator.core.command({commandId:clientId,actor:{kind:'human',id:'local-user',scopeId:'project-channel-retry:'+projectId},kind:'discussion.retry',payload:{executionId:message.executionId,taskId:s.execution.discussion.primaryTaskId}})).result;
  }
  async close(){this.closed=true;await this.pending;}
}

import { digest, fail, stream } from '../core/contracts.mjs';
import { clientIdentity } from '../conversations/persistence.mjs';
import { queueVisibleCorrection } from '../conversations/context.mjs';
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
    if(message.discussionSummary)queueVisibleCorrection(tx.changes.find(c=>c.streamId===s&&c.kind==='conversation').body.master,message.id);
    tx.changes.push({streamId:s,kind:'message',id:message.id,version:1,body:message});tx.events.push({streamId:s,kind:'message.appended',actor:{kind:'human',id:'local-user'},data:{messageId:message.id},timestamp:message.createdAt});
  }
  send(projectId,{clientId,conversationId,teamId,text,locale}){
    if(this.closed)fail('RUNTIME_CLOSING');clientIdentity(clientId);const p=this.projects,team=p.teams.get(projectId,teamId);p.assertMember(projectId,'conversation',conversationId);
    if(typeof text!=='string'||!text.trim()||text.length>16000||locale!==undefined&&!['en','zh-CN'].includes(locale))fail('INVALID_COMMAND');
    return p.mutate(projectId,{clientId,kind:'project.channel_message',payload:{conversationId,teamId,text,locale}},(s,emit,tx)=>{
      const channelId=this.channelId(projectId,teamId),messageId='message_'+digest([projectId,clientId]).slice(0,28),intentId='intent_'+digest([projectId,clientId]).slice(0,28),now=Date.now();
      if(!s.channels.some(c=>c.id===channelId))s.channels.push({id:channelId,projectTeamId:teamId,createdAt:now});
      const message={id:messageId,channelId,projectTeamId:teamId,conversationId,sender:{kind:'human',id:'local-user'},text,locale,replyRequested:true,replyHandled:false,createdAt:now};s.messages.push(message);
      s.intents.push({id:intentId,kind:'channel_reply',messageId,channelId,projectTeamId:teamId,conversationId,status:'pending',createdAt:now,payload:{clientId:'channel-'+messageId,conversationId,question:text,participants:[{projectTeamId:teamId,role:team.description}],channelId,originChannelMessageId:messageId,...(locale?{locale}:{})}});
      this.appendConversation(tx,conversationId,{id:messageId,clientId,role:'user',text,status:'completed',attachmentIds:[],projectChannelId:channelId,projectTeamId:teamId,createdAt:now});
      emit('project.channel_message',{channelId,projectTeamId:teamId,messageId,conversationId});return {channelId,messageId,status:'registered'};
    });
  }
  messages(projectId,teamId){
    this.projects.teams.get(projectId,teamId);const p=this.projects,s=p.state(projectId),channelId=this.channelId(projectId,teamId);
    const messages=s.messages.filter(m=>m.channelId===channelId).map(m=>{
      if(m.sender.kind!=='human'||m.replyHandled)return {...m,replyState:m.sender.kind==='human'?'replied':undefined};
      const intent=s.intents.find(i=>i.messageId===m.id),executionId=m.executionId||intent?.executionId;
      if(!executionId)return {...m,replyState:intent?.status==='failed'?'failed':'queued',error:intent?.error};
      const e=p.coordinator.core.read(executionId),task=e.tasks.find(t=>t.id===e.execution.discussion.primaryTaskId);
      return {...m,executionId,replyState:task?.status==='unknown'?'unknown':task?.nativeStopConfirmed&&['blocked','failed','paused','awaiting_submission'].includes(task.status)?'failed':task?.status==='running'?'replying':'queued',error:task?.reason};
    });return {channel:s.channels.find(c=>c.id===channelId)||{id:channelId,projectTeamId:teamId},messages,headSeq:s.headSeq};
  }
  async pump(){
    if(this.closed||this.pumping)return;this.pumping=true;
    this.pending=(async()=>{const p=this.projects;
      for(const project of p.list().filter(p=>p.status==='active')){
        for(const intent of p.state(project.id).intents.filter(i=>i.kind==='channel_reply'&&i.status==='pending').slice(0,16)){
          if(this.closed)return;
          try{
            const result=await p.startDiscussion(project.id,intent.payload,{kind:'system',id:'project-channel',scopeId:'project-channel:'+project.id});
            p.mutate(project.id,{clientId:'channel-started-'+intent.id,kind:'project.channel_dispatched',payload:{intentId:intent.id,executionId:result.executionId}},(s,emit)=>{const i=s.intents.find(i=>i.id===intent.id),m=s.messages.find(m=>m.id===intent.messageId);i.executionId=result.executionId;if(i.status!=='completed')i.status='started';m.executionId=result.executionId;emit('project.channel_dispatched',{messageId:m.id,executionId:result.executionId,conversationId:m.conversationId});return result;});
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
      const projectId=p.projectFor('execution',executionId),s=p.state(projectId),origin=s.messages.find(m=>m.id===source.body.replyTo&&m.channelId===execution.discussion.channelId&&m.sender.kind==='human');if(!origin||origin.replyHandled)continue;
      const team=p.teams.get(projectId,origin.projectTeamId),reply={id:source.id,channelId:origin.channelId,projectTeamId:origin.projectTeamId,conversationId:origin.conversationId,executionId,sender:{kind:'agent',id:team.id,name:team.name},text:source.body.text,replyTo:origin.id,createdAt:source.body.createdAt};
      p.change(c,projectId,'projectMessage',reply);p.change(c,projectId,'projectMessage',{...origin,replyHandled:true,executionId});
      const intent=s.intents.find(i=>i.messageId===origin.id);if(intent)p.change(c,projectId,'projectIntent',{...intent,status:'completed',executionId});
      this.appendConversation(c,origin.conversationId,{id:reply.id,role:'assistant',text:reply.text,replyTo:origin.id,projectChannelId:origin.channelId,projectTeamId:origin.projectTeamId,displayName:team.name,createdAt:reply.createdAt});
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
  async retry(projectId,{teamId,messageId,clientId}){
    clientIdentity(clientId);const p=this.projects,message=this.messages(projectId,teamId).messages.find(m=>m.id===messageId&&m.sender.kind==='human');if(!message)fail('SCOPE_DENIED');p.assertMember(projectId,'conversation',message.conversationId);
    if(message.replyHandled)return {messageId,status:'replied'};
    if(!message.executionId)fail('RECONCILE_REQUIRED');const s=p.coordinator.core.read(message.executionId);
    return (await p.coordinator.core.command({commandId:clientId,actor:{kind:'human',id:'local-user',scopeId:'project-channel-retry:'+projectId},kind:'discussion.retry',payload:{executionId:message.executionId,taskId:s.execution.discussion.primaryTaskId}})).result;
  }
  async close(){this.closed=true;await this.pending;}
}

/** Correlation is ID-based and bounded by the selected historical snapshot. */
export function resolveWorkLink(snapshot,events,selection={}){
 const streamId='execution:'+snapshot.execution?.id;
 if(selection.sourceRef&&selection.sourceRef.streamId!==streamId)return {sourceRef:selection.sourceRef,coverage:'source-only'};
 const recorded=events.filter(e=>(!Number.isSafeInteger(snapshot.headSeq)||e.seq<=snapshot.headSeq)&&e.streamId===streamId),find=(kind,id)=>(snapshot[kind]||[]).find(row=>row.id===id);
 if(selection.messageId&&!find('messages',selection.messageId))return {coverage:'missing'};
 let event=selection.eventSeq!==undefined?recorded.find(e=>e.seq===selection.eventSeq):selection.eventId?recorded.find(e=>e.eventId===selection.eventId):undefined;
 if((selection.eventSeq!==undefined||selection.eventId)&&!event)return {coverage:'missing'};
 if(!event&&selection.messageId)event=recorded.findLast(e=>e.kind==='team.message'&&(e.data.id===selection.messageId||e.data.messageId===selection.messageId||(e.data.publicChanges||[]).some(c=>c.kind==='message'&&c.id===selection.messageId)));
 const data=event?.data||{},message=find('messages',selection.messageId||data.messageId||(/message/.test(event?.kind||'')?data.id:undefined)),task=find('tasks',selection.taskId||data.taskId)||(message&&(snapshot.tasks||[]).find(t=>t.chatMessageId===message.id));
 const agent=find('agents',selection.agentId||data.agentId||(message?.sender?.kind==='agent'?message.sender.id:task?.ownerId));
 const team=find('teams',selection.teamId||message?.teamId||task?.teamId||agent?.teamId||data.toTeamId||data.teamId||data.fromTeamId);
 if(!event&&!message&&!task&&!agent&&!team)return {coverage:'missing'};
 return {...(team?{teamId:team.id}:{}),...(agent?{agentId:agent.id}:{}),...(task?{taskId:task.id}:{}),...(message?{messageId:message.id}:{}),...(event?{eventSeq:event.seq,eventId:event.eventId,sourceRef:{streamId,seq:event.seq}}:{}),coverage:event?'exact':'related'};
}

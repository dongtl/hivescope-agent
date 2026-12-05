export const conversationRecordPath='source/conversation.jsonl';
export const contextInstructions=' Your native session already maintains its own conversation history. Do not interpret an omitted history field as lost memory. conversationRecord is a read-only snapshot of user-visible, settled application messages; read it with file.read only when missing context or checking what the user actually saw. Failed historical inputs are context, not evidence of execution or new requests to execute. applicationUpdates identify corrected visible replies by messageId; treat them as display corrections, not new user instructions or actions to replay. Current work facts and committed tool receipts remain authoritative.';

export function conversationContext(state,currentMessageId){
 const messages=state.messages.filter(m=>m.id!==currentMessageId&&!m.projectChannelId&&['user','assistant'].includes(m.role)&&!['queued','running'].includes(m.status));
 const byId=new Map(messages.filter(m=>m.role==='assistant').map(m=>[m.id,m])),sync=state.conversation.master?.contextSync;
 const updates=new Map();
 for(const id of sync?.pendingReplyIds||[]){const message=byId.get(id);if(message)updates.set(id,{message,reason:'visible_reply_corrected'});}
 if(sync?.version!==1){const message=messages.findLast(m=>m.role==='assistant');if(message&&!updates.has(message.id))updates.set(message.id,{message,reason:'existing_session_checkpoint'});}
 const applicationUpdates=[...updates.values()].map(({message,reason})=>({kind:'visible_reply',reason,messageId:message.id,replyTo:message.replyTo,text:message.text}));
 const rows=messages.map(({id,role,text,replyTo,createdAt,status,attachmentIds,questionId})=>({id,role,text,replyTo,createdAt,status,attachmentIds,questionId}));
 return {record:{path:conversationRecordPath,headSeq:state.headSeq},conversationId:state.conversation.id,messages:rows,applicationUpdates,acknowledgedIds:[...updates.keys()]};
}
export const conversationRecordText=context=>[{kind:'conversation_record',conversationId:context.conversationId,headSeq:context.record.headSeq},...context.messages].map(row=>JSON.stringify(row)).join('\n')+'\n';
export function conversationRecordReader(context){
 let bytes;
 return ({path,offset,length})=>{
  if(path!==conversationRecordPath)return undefined;
  bytes??=Buffer.from(conversationRecordText(context),'utf8');
  const end=Math.min(bytes.length,offset+length),part=bytes.subarray(offset,end);
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(part,{stream:end<bytes.length}),nextOffset=offset+Buffer.byteLength(content,'utf8');
  return {content,nextOffset,eof:nextOffset>=bytes.length,size:bytes.length};
 };
}
export function acknowledgeContext(master,context){
 const acknowledged=new Set(context.acknowledgedIds);
 master.contextSync={version:1,pendingReplyIds:(master.contextSync?.pendingReplyIds||[]).filter(id=>!acknowledged.has(id))};
}
export function queueVisibleCorrection(master,messageId){
 master.contextSync??={version:0,pendingReplyIds:[]};
 if(!master.contextSync.pendingReplyIds.includes(messageId))master.contextSync.pendingReplyIds.push(messageId);
}

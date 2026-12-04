import type { CoreEvent, ExecutionSnapshot } from '../conversations/model';
export interface EventLink {kind:string;id:string;label:string;}
export function eventNames(snapshot:ExecutionSnapshot) {
  return new Map<string,string>([[`execution:${snapshot.execution.id}`,snapshot.execution.goal],...snapshot.tasks.map(t=>[`task:${t.id}`,t.title] as [string,string]),...snapshot.teams.map(t=>[`team:${t.id}`,t.name] as [string,string]),...snapshot.agents.map(a=>[`agent:${a.id}`,a.name] as [string,string])]);
}
export function eventLinks(event:CoreEvent,names:Map<string,string>):EventLink[] {
  const found=new Map<string,EventLink>();
  const add=(kind:string,id:unknown)=>{
    if(typeof id!=='string'||!id)return;
    const label=names.get(kind+':'+id);
    found.set(kind+':'+id,{kind,id,label:label||id});
  };
  const data=event.data,target=data.target as {kind?:string;id?:string;ids?:string[]}|undefined;
  if(target?.kind){add(target.kind,target.id);if(Array.isArray(target.ids))for(const id of target.ids)add('task',id);}
  const fields:Record<string,string>={taskId:'task',sourceTaskId:'task',agentId:'agent',leadId:'agent',teamId:'team',fromTeamId:'team',toTeamId:'team',parentId:'team',requestId:'request',controlId:'control',candidateId:'candidate',verificationId:'verification'};
  for(const[key,kind]of Object.entries(fields))add(kind,data[key]);
  for(const key of ['taskIds','directTaskIds','affectedTaskIds'])if(Array.isArray(data[key]))for(const id of data[key])add('task',id);
  if(event.actor?.kind==='agent')add('agent',event.actor.id);
  if(Array.isArray(data.publicChanges))for(const change of data.publicChanges)if(change&&typeof change.kind==='string')add(change.kind,change.id);
  return [...found.values()];
}
export function searchableEvent(event:CoreEvent,links:EventLink[]) {
  const {publicChanges,...data}=event.data;
  return [event.kind,event.seq,event.actor?.id,JSON.stringify(data),...links.flatMap(link=>[link.id,link.label])].filter(value=>value!==undefined).join(' ');
}

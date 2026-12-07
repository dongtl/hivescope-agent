import {conversationApp} from './conversation-app.mjs';
export async function workCatalogApp(t,{count=1,taskCount=50}={}){
 let respond;const f=await conversationApp(t,{respond:args=>respond?.(args)??'Metadata fixture reply'});await f.runtime.executor.close();const conversationId=(await f.create()).conversation.id,ids=[],actor={kind:'human',id:'local-user',scopeId:'work-catalog-fixture'};
 for(let n=0;n<count;n++){
  const executionId=(await f.runtime.command({commandId:'catalog-work-'+n,actor,kind:'execution.start',payload:{conversationId,goal:'Metadata fixture '+n+' / '+'界'.repeat(500),inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;ids.push(executionId);
  f.runtime.update(executionId,{kind:'fixture.metadata_only'},snapshot=>{const first=snapshot.tasks[0];snapshot.tasks=Array.from({length:taskCount},(_,index)=>({...first,id:index?'metadata-task-'+n+'-'+index:first.id,title:'Recorded task '+index+' / '+'字'.repeat(500),status:'done',outputVerified:true,dependencyIds:[],artifactRefs:[]}));});
 }
 return {...f,conversationId,ids,setRespond:value=>respond=value};
}

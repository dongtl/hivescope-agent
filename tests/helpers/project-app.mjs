import { conversationApp } from './conversation-app.mjs';
export function projectWorker(worker){return ({toolHost})=>({
  async openSession(ref){return {...ref,nativeSessionId:'project-fixture-'+ref.activationId};},async resume(ref){return ref;},async checkpoint(ref){return ref;},async cancel(){return {state:'interrupted',pendingEffects:[]};},async close(){},
  async *sendInput({session,requestId,input,signal}){const value=JSON.parse(input),invoke=(tool,args,callId='call-'+crypto.randomUUID())=>toolHost.invoke({...session,requestId,tool,args,callId,signal});const text=await worker?.({value,invoke,session,signal})??(value.task.purpose==='discussion_summary'?'Summary of the recorded perspectives.':'Perspective: '+value.task.goal);yield {kind:'message.completed',data:{text}};}
});}
export async function projectApp(t,options={}){return conversationApp(t,{...options,coreOptions:{...options.coreOptions,adapterFactory:projectWorker(options.worker)}});}
export async function until(read,description,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}throw Error('Timed out: '+description);}

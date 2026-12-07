const {createApp}=await import(process.env.HIVE_APP_MODULE||'../../server/main.mjs');
import {setTimeout as sleep} from 'node:timers/promises';
const dataDir=process.argv[2];let inputs=0,configuration;
const config={model:'configured-model',apiKey:'fixed-configuration-fixture',turnTimeoutMs:1000};
const app=createApp({dataDir,harness:false,conversationOptions:{config},coreOptions:{config,adapterFactory:args=>{configuration={profile:args.profile,permissions:args.config.permissions,model:args.config.model,turnTimeoutMs:args.config.turnTimeoutMs};return {async openSession(s){return {...s,profile:'sdk',sdkVersion:'0.2.2rc2',runtimeVersion:'0.2.2rc2'};},async checkpoint(s){return s;},async close(){},async *sendInput(){inputs++;yield {kind:'message.completed',data:{text:'Configuration fixture'}};}};}}});
try{
 await app.ready;const service=app.coordinator.conversations,runtime=app.coordinator.core,cid=(await service.create({clientId:'configured-entry'})).conversation.id,capability=service.capability({refresh:true});
 const eid=(await runtime.command({commandId:'configured-worker',actor:{kind:'human',id:'fixture',scopeId:'config-fixture'},kind:'execution.start',payload:{conversationId:cid,goal:'Configuration fixture only',inputs:[],acceptance:{verifierId:'human'}}})).result.executionId;
 const end=Date.now()+5000;while(Date.now()<end){const task=runtime.read(eid).tasks[0];if(!runtime.executor.active.size&&['blocked','awaiting_submission'].includes(task.status))break;await sleep(10);}
 const task=runtime.read(eid).tasks[0];process.stdout.write(JSON.stringify({ready:capability.ready,model:capability.model,code:capability.code,inputs,configuration,status:task.status,reason:task.reason}));
}finally{await app.close();}

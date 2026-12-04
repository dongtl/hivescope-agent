// Explicit fixed-response native protocol diagnostic. Never counts as real-model acceptance.
import http from 'node:http';
import {once} from 'node:events';
import {resolve,join} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {createApp} from '../server/main.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {modelResponse} from './helpers/model-response.mjs';
const root=resolve('data/qa/conversation-native-probe',Date.now().toString());await mkdir(root,{recursive:true});
let calls=0;const server=http.createServer(async(req,res)=>{let text='';for await(const chunk of req)text+=chunk;calls++;modelResponse(res,JSON.parse(text),[{type:'text',text:'本机固定回复，协议探针'}]);});server.listen(0,'127.0.0.1');await once(server,'listening');
const results=[];
try{for(const name of ['short','long-'+('x'.repeat(45))]){const dataDir=join(root,name),errors=[];let app;
 try{app=createApp({dataDir,harness:false,conversationOptions:{capability:()=>({ready:true,model:'deepseek-v4-flash'}),adapterFactory:({toolHost})=>{const native=createDeepSeekAdapter({dataRoot:join(dataDir,'conversations/sessions'),toolHost,config:{apiKey:'probe-local-fixture',model:'deepseek-v4-flash',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'}});const record=(phase,e)=>errors.push({phase,code:e.code,message:String(e.message).replace(/Bearer [A-Za-z0-9._-]+/g,'Bearer [redacted]')});return {...native,async openSession(ref){try{return await native.openSession(ref);}catch(e){record('open',e);throw e;}},async *sendInput(args){try{yield* native.sendInput(args);}catch(e){record('input',e);throw e;}},async checkpoint(ref){try{return await native.checkpoint(ref);}catch(e){record('checkpoint',e);throw e;}}};}}});await app.ready;const service=app.coordinator.conversations,c=await service.create(),id=c.conversation.id;await service.sendMessage(id,{clientId:crypto.randomUUID(),text:'只聊天，不执行',attachmentIds:[]});await service.whenIdle(id);results.push({name,dataDirLength:dataDir.length,status:service.snapshot(id).messages[0].status,errors,calls});}
 catch(error){results.push({name,code:error.code,message:error.code?error.message:'probe failed',errors});}finally{await app?.close();}
}}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
await writeFile(join(root,'report.json'),JSON.stringify({mode:'fixed-response-native-probe',calls,results},null,2));console.log(JSON.stringify({mode:'fixed-response-native-probe',calls,results},null,2));

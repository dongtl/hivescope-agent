import http from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
/** Explicit layout/replay fixture. It performs zero model requests. */
export async function hiveSceneApp(){
 const now=Date.now(),streams=new Set(),writes=[],events=[];
 const conversation={id:'hive-layout-chat',projectId:'project_personal',title:'Layout fixture · 1,024 identities',executionIds:['hive-layout-work']};
 const teams=Array.from({length:58},(_,i)=>({id:'team-'+i,name:'Team '+i,parentId:i?'team-0':null,status:'active',description:'Recorded fixture role '+i}));
 const agents=Array.from({length:1024},(_,i)=>({id:'agent-'+i,name:'Member '+i,role:i===0?'queen':'worker',teamId:'team-'+(i%58),status:i===1000?'lost':i>1000?'retired':'idle'}));
 const messages=[];
 const execution={id:'hive-layout-work',conversationId:conversation.id,goal:'Explicit UI fixture · no real model calls',status:'running',createdAt:now-5000};
 const tasks=teams.map((t,i)=>({id:'task-'+i,teamId:t.id,title:'Read source '+i,status:i<37?'running':'waiting_dependencies',taskVersion:1,acceptance:{verifierId:'human'}}));
 const snapshot={execution,teams,agents,tasks,requests:[],messages:[],artifacts:[],artifactVersions:[],controls:[],candidates:[],verifications:[]};
 const push=(kind,data={},broadcast=false)=>{const seq=events.length+1,event={streamId:'execution:'+execution.id,seq,eventId:'execution:'+execution.id+':'+seq,kind,timestamp:now-1000+Math.min(seq,900),data};events.push(event);if(broadcast)for(const res of streams)res.write('data: '+JSON.stringify(event)+'\n\n');return event;};
 push('execution.started',{publicChanges:[{kind:'execution',id:execution.id,body:execution},...teams.map(body=>({kind:'team',id:body.id,body})),...agents.map(body=>({kind:'agent',id:body.id,body})),...tasks.map(body=>({kind:'task',id:body.id,body}))]});
 for(const a of agents.slice(0,37))push('worker.activity',{agentId:a.id,activity:{kind:'model.started',data:{callId:'request-'+a.id}}});
 while(events.length<10000)push('fixture.record',{status:'recorded'});
 const json=(res,data)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(data));};
 const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1'),path=url.pathname;
  if(req.method!=='GET'){writes.push(path);res.writeHead(409);res.end();return;}
  if(path.endsWith('/stream')){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});res.flushHeaders();streams.add(res);res.on('close',()=>streams.delete(res));return;}
  if(path==='/api/config')return json(res,{v2:{ready:true,model:'Explicit layout fixture'}});
  if(path==='/api/projects')return json(res,{projects:[{id:'project_personal',title:'Layout fixture',status:'active',isDefault:true,version:1}]});
  if(path.endsWith('/overview'))return json(res,{project:{id:'project_personal',title:'Layout fixture',status:'active'},headSeq:0,feedSeq:0,conversations:[conversation],works:[{id:execution.id,kind:'execution',conversationId:conversation.id,title:execution.goal,status:'running',createdAt:now}],teams:[],materials:[],facts:[],connections:[],requests:[],pending:[]});
  if(path.endsWith('/activities'))return json(res,{events:[]});
  if(path.endsWith('/pending'))return json(res,{items:[]});
  if(path==='/api/workspace/version')return json(res,{version:0});
  if(path==='/api/workspace/works')return json(res,{works:[{kind:'execution',id:execution.id,conversationId:conversation.id,title:execution.goal,status:'running',createdAt:now}]});
  if(path==='/api/conversations')return json(res,[conversation]);
  if(path==='/api/conversations/'+conversation.id)return json(res,{conversation,messages,attachments:[],questions:[],approvals:[],connections:[],unresolvedEffects:[],headSeq:messages.length,activity:'idle',capability:{ready:true,model:'Explicit layout fixture'}});
  if(path.endsWith('/native-effects'))return json(res,{groups:[]});
  if(path==='/api/executions/'+execution.id)return json(res,{...snapshot,headSeq:events.length});
  if(path.endsWith('/events'))return json(res,{events:events.filter(e=>e.seq>Number(url.searchParams.get('after')||0)).slice(0,Math.min(500,Number(url.searchParams.get('limit')||500))),headSeq:events.length});
  const root=resolve('dist'),file=resolve(root,'.'+(path==='/'?'/index.html':decodeURIComponent(path)));if(!file.startsWith(root+sep))throw Error('outside fixture');res.writeHead(200,{'content-type':({'.html':'text/html','.css':'text/css','.js':'text/javascript'})[extname(file)]||'application/octet-stream'});res.end(await readFile(file));
 }catch{if(!res.headersSent)res.writeHead(404);res.end();}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {base:'http://127.0.0.1:'+server.address().port,conversation,execution,events,messages,writes,push,async close(){for(const res of streams)res.end();server.closeAllConnections();await new Promise(r=>server.close(r));}};
}

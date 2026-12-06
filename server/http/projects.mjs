import { once } from 'node:events';
import { sendJson, readJson, publicExecution, statusFor } from './core.mjs';
import { fail } from '../core/contracts.mjs';
import { feedPagination } from '../projects/feed.mjs';
import { downloadFile } from '../files/download.mjs';

function options(url,req){return {...feedPagination(req.headers['last-event-id']??url.searchParams.get('after')??0,url.searchParams.get('limit')??100),...(url.searchParams.get('conversationId')?{conversationId:url.searchParams.get('conversationId')}:{})};}
function startProjectStream({req,res,projects,projectId,url,streams}){
  let {after:cursor,conversationId}=options(url,req);projects.activities(projectId,{after:cursor,limit:1,conversationId});
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',Connection:'keep-alive'});res.flushHeaders();streams.add(res);
  const controller=new AbortController();let pumping=false;
  const pump=async()=>{if(pumping||controller.signal.aborted)return;pumping=true;try{while(!controller.signal.aborted){const page=projects.activities(projectId,{after:cursor,limit:500,conversationId});for(const event of page.events){const writable=res.write('id: '+event.feedSeq+'\ndata: '+JSON.stringify(event)+'\n\n');if(!writable)await once(res,'drain',{signal:controller.signal});}if(page.nextCursor===cursor)break;cursor=page.nextCursor;}}catch{res.destroy();}finally{pumping=false;}};
  projects.repository.on('event',pump);void pump();const heartbeat=setInterval(()=>{if(!pumping&&!res.destroyed)res.write(': keep-alive\n\n');},10000);
  res.on('close',()=>{controller.abort();clearInterval(heartbeat);projects.repository.off('event',pump);streams.delete(res);});
}
export async function handleProjectRequest({req,res,url,coordinator,streams}){
  const p=url.pathname.split('/').filter(Boolean);if(p[0]!=='api'||p[1]!=='projects')return false;const projects=coordinator.projects;
  try{
    if(req.method==='POST')await coordinator.ready;
    if(p.length===2){if(req.method==='GET'){sendJson(res,200,{projects:projects.list(),defaultProjectId:'project_personal'});return true;}if(req.method==='POST'){sendJson(res,201,projects.create(await readJson(req)));return true;}}
    const id=p[2];if(p.length===4&&req.method==='POST'&&['rename','archive','unarchive','delete','restore'].includes(p[3])){sendJson(res,200,projects.lifecycle.manage(id,p[3],await readJson(req)));return true;}projects.get(id);
    if(p[3]==='discussions'&&p.length===4&&req.method==='POST'){sendJson(res,201,await projects.startDiscussion(id,await readJson(req)));return true;}
    if(p[3]==='requests'){
      if(p.length===4&&req.method==='GET'){sendJson(res,200,projects.requests.list(id));return true;}
      if(p.length===4&&req.method==='POST'){sendJson(res,201,projects.requests.open(id,await readJson(req)));return true;}
      if(p.length===6&&req.method==='POST'&&['respond','share','fulfill','answer'].includes(p[5])){sendJson(res,200,projects.requests[p[5]](id,p[4],await readJson(req)));return true;}
    }
    if(p[3]==='connections'){
      if(p.length===4&&req.method==='GET'){sendJson(res,200,projects.state(id).connections.map(({id,name,status,grantVersion,mode,allowCommands,autoApply,manifestRef})=>({id,name,status,grantVersion,mode,allowCommands,autoApply,manifestRef})));return true;}
      if(p.length===4&&req.method==='POST'){sendJson(res,201,projects.connections.share(id,await readJson(req)));return true;}
      if(p.length===6&&req.method==='POST'&&['adopt','revoke'].includes(p[5])){sendJson(res,200,await projects.connections[p[5]](id,{...await readJson(req),projectConnectionId:p[4]}));return true;}
    }
    if(p[3]==='teams'){
      if(p.length===4&&req.method==='GET'){sendJson(res,200,projects.teams.roster(id));return true;}
      if(p.length===4&&req.method==='POST'){sendJson(res,201,projects.teams.register(id,await readJson(req)));return true;}
      if(p[4]&&p[5]==='messages'){
        if(p.length===6&&req.method==='GET'){sendJson(res,200,projects.channels.messages(id,p[4]));return true;}
        if(p.length===6&&req.method==='POST'){sendJson(res,201,projects.channels.send(id,{...await readJson(req),teamId:p[4]}));return true;}
        if(p[6]&&p[7]==='retry'&&req.method==='POST'){sendJson(res,202,await projects.channels.retry(id,{...await readJson(req),teamId:p[4],messageId:p[6]}));return true;}
        if(p[6]&&p[7]==='cancel'&&req.method==='POST'){sendJson(res,202,await projects.channels.cancel(id,{...await readJson(req),teamId:p[4],messageId:p[6]}));return true;}
      }
    }
    if(p[3]==='materials'){
      if(p.length===4&&req.method==='GET'){sendJson(res,200,projects.materials.list(id));return true;}
      if(p.length===4&&req.method==='POST'){sendJson(res,201,projects.materials.share(id,await readJson(req)));return true;}
      if(p[4]&&p[5]==='revoke'&&req.method==='POST'){sendJson(res,200,await projects.materials.revoke(id,{...await readJson(req),materialId:p[4]}));return true;}
      if(p[4]&&p[5]==='download'&&['GET','HEAD'].includes(req.method)){
        const item=projects.materials.get(id,p[4]);projects.materials.resolve(id,item.sourceRef,{materialId:item.id,owner:true});
        await downloadFile(req,res,coordinator.conversations.attachments.blobs,item,'original');return true;
      }
      if(p[4]&&p[5]==='document'&&req.method==='GET'){
        const item=projects.materials.get(id,p[4]);projects.materials.resolve(id,item.sourceRef,{materialId:item.id,owner:true});
        const query=Object.fromEntries([...url.searchParams].map(([k,v])=>[k,['page','offset','length','limit'].includes(k)?Number(v):v]));
        sendJson(res,200,await coordinator.conversations.attachments.blobs.documents.read(item.digest,query));return true;
      }
    }
    if(p[3]==='facts'){
      if(p.length===4&&req.method==='GET'){sendJson(res,200,projects.facts.list(id));return true;}
      if(p.length===4&&req.method==='POST'){sendJson(res,201,projects.facts.propose(id,await readJson(req)));return true;}
      if(p[4]&&p[5]==='confirm'&&req.method==='POST'){sendJson(res,200,projects.facts.confirm(id,{...await readJson(req),factId:p[4]}));return true;}
      if(p[4]&&p[5]==='withdraw'&&req.method==='POST'){sendJson(res,200,await projects.facts.withdraw(id,{...await readJson(req),factId:p[4]}));return true;}
    }
    if(req.method==='GET'){
      if(p.length===3||p[3]==='overview'){sendJson(res,200,projects.overview(id));return true;}
      if(p[3]==='pending'){const selected=Object.fromEntries(['scope','conversationId','executionId','includeConversation'].filter(key=>url.searchParams.has(key)).map(key=>[key,url.searchParams.get(key)]));sendJson(res,200,await projects.pending(id,selected));return true;}
      if(p[3]==='activities'){sendJson(res,200,url.searchParams.has('tail')?projects.feed.tail(id,{limit:url.searchParams.get('tail'),until:url.searchParams.get('until')??projects.feed.head(id)}):projects.activities(id,options(url,req)));return true;}
      if(p[3]==='stream'){startProjectStream({req,res,projects,projectId:id,url,streams});return true;}
      if(p[3]==='conversations'){sendJson(res,200,projects.overview(id).conversations);return true;}
      if(p[3]==='works'&&p[4]){projects.assertMember(id,'execution',p[4]);sendJson(res,200,publicExecution(coordinator.core.read(p[4])));return true;}
    }fail('ROUTE_NOT_FOUND');
  }catch(error){if(!res.headersSent)sendJson(res,statusFor(error.code||'INVALID_COMMAND'),{code:error.code||'INVALID_COMMAND',error:error.code?error.message:'Project request failed'});else res.end();return true;}
}

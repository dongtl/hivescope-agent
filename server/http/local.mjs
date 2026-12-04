import {requestLocale} from '../i18n.mjs';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {digest,fail} from '../core/contracts.mjs';
import {acknowledgeCommand} from '../local/reconcile.mjs';
export async function localRequest({req,res,url,parts,conversationId,service,readJson,sendJson}){
 const local=service.local,action=parts[4],controller=new AbortController(),abort=()=>{if(!res.writableFinished)controller.abort();};res.on('close',abort);const signal=controller.signal;
 try{let result;
  if(req.method==='GET'){
   const connectionId=url.searchParams.get('connectionId');
   if(!action)result={connections:service.snapshot(conversationId).connections};
   else if(action==='drafts')result={drafts:await local.drafts.list(conversationId,connectionId)};
   else if(action==='diff-file')result=await local.drafts.file(conversationId,url.searchParams.get('diffId'),url.searchParams.get('path'),{signal});
   else if(action==='applies'){local.get(conversationId,connectionId);result={applies:await local.applier.list(conversationId,connectionId)};}
   else if(action==='candidates'){local.get(conversationId,connectionId);result={candidates:service.snapshot(conversationId).conversation.executionIds.flatMap(id=>{const s=service.runtime.read(id);return s.candidates.filter(c=>c.localChangeSet?.connectionId===connectionId).map(c=>({id:c.id,executionId:id,status:c.status,title:s.tasks.find(t=>t.id===c.fence.taskId)?.title||'团队成果',changes:c.localChangeSet.changes}));})};}
   else if(action==='logs'){
    local.get(conversationId,connectionId);const rows=[];
    for(const owner of await readdir(local.terminal.root,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){if(!owner.isDirectory()||owner.isSymbolicLink())continue;for(const name of await readdir(join(local.terminal.root,owner.name))){if(!/^[a-f0-9]{64}\.json$/.test(name))continue;const m=JSON.parse(await readFile(join(local.terminal.root,owner.name,name),'utf8'));if(m.conversationId===conversationId&&m.connectionId===connectionId)rows.push({id:owner.name+'/'+name.slice(0,-5),state:m.state,command:m.command,cwd:m.cwd,result:m.result||local.latestOutput?.get(m.owner),startedAt:m.startedAt});}}
    result={logs:rows.reverse()};
   }else if(action==='log'){
    const id=url.searchParams.get('id');if(!/^[a-f0-9]{64}\/[a-f0-9]{64}$/.test(id))fail('SCOPE_DENIED');const m=JSON.parse(await readFile(join(local.terminal.root,id+'.json'),'utf8'));if(m.conversationId!==conversationId)fail('SCOPE_DENIED');const {createReadStream}=await import('node:fs'),{pipeline}=await import('node:stream/promises');res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':'attachment; filename="command.log"','Cache-Control':'no-store'});await pipeline(createReadStream(join(local.terminal.root,id+'.log')),res,{signal});return;
   }else fail('ROUTE_NOT_FOUND');
  }else if(req.method==='POST'){
   const input={...await readJson(req),signal};
   if(action==='open')result=await local.openPath(conversationId,input);
   else if(action==='connect')result=await local.connect(conversationId,input);
   else if(action==='refresh')result=await local.refresh(conversationId,input);
   else if(action==='select')result=local.select(conversationId,input);
   else if(action==='permissions')result=await local.permissions(conversationId,input);
   else if(action==='revoke')result=await local.revoke(conversationId,input);
   else if(action==='pick')result=await local.owned(conversationId,input,s=>local.picker({...input,locale:requestLocale(req),signal:s}));
   else if(action==='diff')result=await local.owned(conversationId,input,s=>local.drafts.diff(conversationId,{...input,signal:s}));
   else if(action==='apply')result=await local.drafts.apply(conversationId,input);
   else if(action==='reconcile-commands'){local.get(conversationId,input.connectionId);result=await local.terminal.recover();}
   else if(action==='ack-command')result=await acknowledgeCommand(service,conversationId,input);
   else if(action==='apply-candidate'){const s=service.runtime.read(input.executionId);if(s.execution.conversationId!==conversationId)fail('SCOPE_DENIED');const c=s.candidates.find(c=>c.id===input.candidateId);if(!c)fail('LOCAL_DRAFT_NOT_FOUND');if(c.localChangeSet?.connectionId!==input.connectionId)fail('SCOPE_DENIED');result=await local.applyPublishedCandidate(service.runtime,c,input.clientId);}
   else fail('ROUTE_NOT_FOUND');
  }else fail('ROUTE_NOT_FOUND');
  if(!res.destroyed)sendJson(res,action==='open'||action==='connect'?201:200,result);
 }finally{res.off('close',abort);}
}

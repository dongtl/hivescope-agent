import {Readable} from 'node:stream';
import {digest,fail} from '../core/contracts.mjs';
import {candidateDraftReady,candidateMaterials} from '../core/provisional.mjs';
export const workCatalogAlias='source/work-catalog.jsonl';
export const workPreviewBudget=16*1024;
const prefix='source/work-catalog/';
const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');
const clipped=(value,limit)=>{const text=String(value??''),raw=Buffer.from(text);return raw.length<=limit?text:new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(0,limit),{stream:true});};
export function workProgressRecord(snapshot,{allDrafts=false}={}){
 const s=snapshot,base={executionId:s.execution.id,mode:s.execution.mode||'execution',status:s.execution.status};
 if(s.tasks.some(t=>t.contextRevoked))return {...base,contextStatus:'withdrawn',teams:[],tasks:s.tasks.map(({id,teamId,status})=>({id,teamId,status})),artifacts:[],questions:[]};
 const drafts=s.candidates.flatMap(c=>candidateMaterials(c).filter(m=>candidateDraftReady(s,m.ref)));
 return {...base,goal:s.execution.goal,teams:s.teams.map(({id,name,parentId})=>({id,name,parentId})),tasks:s.tasks.map(({id,title,teamId,status,reason})=>({id,title,teamId,status,reason})),drafts:allDrafts?drafts:drafts.slice(-40),draftCount:drafts.length,artifacts:s.artifacts.filter(a=>a.status==='published').map(({id,path,version,digest})=>({id,path,version,digest})),questions:s.requests.filter(r=>['blocked','escalated'].includes(r.status)).map(({id,question,message})=>({id,question:question||message}))};
}
function range(buffer,{offset=0,length=65536}={}){
 const end=Math.min(buffer.length,offset+length),part=buffer.subarray(offset,end),content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(part,{stream:end<buffer.length}),nextOffset=offset+Buffer.byteLength(content);
 return {content,nextOffset,eof:nextOffset>=buffer.length,size:buffer.length};
}
/** Per-turn fact snapshots. Metadata discovery never expands output-material grants. */
export function createWorkCatalog(service,conversationId,message){
 const pins=new Map(),used=new Map();
 const selected=works=>message.executionId||message.boundExecutionId||message.startedExecutionId||(!message.newWork&&works.length===1?works[0].execution.id:null);
 function capture(){
  const works=service.works(conversationId).filter(s=>!s.execution.discussion?.channelId),state=service.persistence.load(conversationId),projectId=service.projects?.projectFor('conversation',conversationId)||null;
  const authorization={workspace:service.workspace?.version()||0,projectId,projectHead:projectId?service.repository.head('project:'+projectId):0,permission:state.conversation.permissions?.revision||0,contextEpoch:state.conversation.master?.contextEpoch||0,contextRevision:state.conversation.master?.contextRevision||0};
  const snapshotId=digest({schemaVersion:1,conversationId,authorization,selected:selected(works),heads:works.map(s=>[s.execution.id,s.headSeq])});
  if(pins.has(snapshotId))return pins.get(snapshotId);
  const pin={snapshotId,path:prefix+snapshotId+'/index.jsonl',detailPrefix:prefix+snapshotId+'/details/',works,selectedId:selected(works),byId:new Map(works.map(s=>[s.execution.id,s])),withdrawn:new Set(works.filter(s=>s.tasks.some(t=>t.contextRevoked)).map(s=>s.execution.id)),buffers:new Map()};
  pins.set(snapshotId,pin);return pin;
 }
 const initial=capture();
 function validWork(pin,id){
  service.workspace?.assertVisible('conversation',conversationId);service.workspace?.assertVisible('execution',id);
  const state=service.persistence.load(conversationId),current=service.runtime.read(id);
  if(current.execution.conversationId!==conversationId||!state.conversation.executionIds.includes(id))fail('SCOPE_DENIED');
  if(current.tasks.some(t=>t.contextRevoked)&&!pin.withdrawn.has(id))fail('CONTEXT_REVOKED');
 }
 function valid(file){if(file.executionId)validWork(file.pin,file.executionId);else{service.workspace?.assertVisible('conversation',conversationId);for(const s of file.pin.works)validWork(file.pin,s.execution.id);}}
 function locate(path,{remember=true}={}){
  let file;
  if(path===workCatalogAlias)file={pin:initial,path:initial.path};
  else if(typeof path==='string'&&path.startsWith(prefix)){
   const match=/^source\/work-catalog\/([a-f0-9]{64})\/(index\.jsonl|details\/([^/]+)\.jsonl)$/.exec(path),pin=match&&pins.get(match[1]);
   if(!pin||match[3]&&!pin.byId.has(match[3]))fail('SCOPE_DENIED');
   file={pin,path,...(match[3]?{executionId:match[3]}:{})};
  }else return null;
  valid(file);if(remember)used.set(file.path,file);return file;
 }
 function summary(pin,s,{fullGoal=false}={}){
  const withdrawn=pin.withdrawn.has(s.execution.id);
  return {executionId:s.execution.id,mode:s.execution.mode||'execution',status:s.execution.status,...(withdrawn?{contextStatus:'withdrawn'}:{goal:fullGoal?s.execution.goal:clipped(s.execution.goal,768)}),teamCount:s.teams.length,taskCount:s.tasks.length,artifactCount:withdrawn?0:s.artifacts.filter(a=>a.status==='published').length,questionCount:withdrawn?0:s.requests.filter(r=>['blocked','escalated'].includes(r.status)).length,detailPath:pin.detailPrefix+s.execution.id+'.jsonl'};
 }
 function contents(file){
  if(file.pin.buffers.has(file.path))return file.pin.buffers.get(file.path);
  const pin=file.pin;let records;
  if(!file.executionId)records=[{recordType:'work-catalog',schemaVersion:1,snapshotId:pin.snapshotId,totalWorks:pin.works.length},...pin.works.map(s=>({recordType:'work',...summary(pin,s)}))];
  else{
   const s=pin.byId.get(file.executionId),record=workProgressRecord(s,{allDrafts:true}),{teams,tasks,drafts,artifacts,questions,...base}=record;
   records=[{recordType:'work-detail',schemaVersion:1,snapshotId:pin.snapshotId,...base,...summary(pin,s,{fullGoal:true})},...teams.map(row=>({recordType:'team',...row})),...tasks.map(row=>({recordType:'task',...row})),...(drafts||[]).map(row=>({recordType:'draft',...row})),...artifacts.map(row=>({recordType:'artifact',...row})),...questions.map(row=>({recordType:'question',...row}))];
  }
  const buffer=Buffer.from(records.map(row=>JSON.stringify(row)).join('\n')+'\n');pin.buffers.set(file.path,buffer);return buffer;
 }
 function preview(materials=[],{refresh=false}={}){
  const pin=refresh?capture():initial,out={works:[],sources:[],workCatalog:{schemaVersion:1,snapshotId:pin.snapshotId,path:pin.path,totalWorks:pin.works.length},workPreview:{budgetBytes:workPreviewBudget,omittedWorks:pin.works.length,omittedSources:materials.length}};
  const ordered=[...pin.works].sort((a,b)=>Number(b.execution.id===pin.selectedId)-Number(a.execution.id===pin.selectedId)||Number(!['completed','cancelled'].includes(b.execution.status))-Number(!['completed','cancelled'].includes(a.execution.status))||(b.execution.createdAt||0)-(a.execution.createdAt||0));
  const workRows=ordered.map(s=>summary(pin,s)),sourceRows=[...materials].sort((a,b)=>Number(b.kind==='work-result')-Number(a.kind==='work-result')),addedWorks=new Set(),addedSources=new Set();
  const append=(kind,row,quota=workPreviewBudget)=>{
   const candidate={...out,[kind]:[...out[kind],row],workPreview:{budgetBytes:workPreviewBudget,omittedWorks:pin.works.length-out.works.length-(kind==='works'?1:0),omittedSources:materials.length-out.sources.length-(kind==='sources'?1:0)}};
   if(bytes(candidate)>quota)return false;out[kind].push(row);out.workPreview=candidate.workPreview;return true;
  };
  if(workRows[0]&&append('works',workRows[0]))addedWorks.add(workRows[0].executionId);
  if(sourceRows[0]&&append('sources',sourceRows[0]))addedSources.add(sourceRows[0].path);
  for(const row of workRows)if(!addedWorks.has(row.executionId)&&append('works',row,Math.floor(workPreviewBudget*0.6)))addedWorks.add(row.executionId);
  for(const row of sourceRows)if(out.sources.length<40&&!addedSources.has(row.path)&&append('sources',row))addedSources.add(row.path);
  for(const row of workRows)if(!addedWorks.has(row.executionId)&&append('works',row))addedWorks.add(row.executionId);
  for(const row of out.works){const file={pin,path:row.detailPath,executionId:row.executionId};valid(file);used.set(file.path,file);}
  return out;
 }
 return {
  preview,listPaths:()=>[workCatalogAlias,...[...pins.values()].map(pin=>pin.path)],
  assertPath(path){locate(path);},assertCurrent(){for(const file of used.values())valid(file);},
  async readVirtualFile(args){args.signal?.throwIfAborted();const file=locate(args.path);if(!file)return undefined;if(args.view)fail('INVALID_FILE_VIEW','Use offset and length for work metadata records');const result=range(contents(file),args);args.signal?.throwIfAborted();valid(file);return {...result,path:args.path,snapshotId:file.pin.snapshotId};},
  async openVirtualFile(path,{signal:parentSignal}={}){parentSignal?.throwIfAborted();const file=locate(path);if(!file)return undefined;const buffer=contents(file);valid(file);return {size:buffer.length,open({offset=0,length,signal:childSignal}={}){const signals=[parentSignal,childSignal].filter(Boolean),signal=signals.length?AbortSignal.any(signals):undefined;signal?.throwIfAborted();valid(file);return Readable.from((async function*(){let cursor=offset,end=length===undefined?buffer.length:Math.min(buffer.length,offset+length);while(cursor<end){signal?.throwIfAborted();valid(file);const next=Math.min(end,cursor+65536),chunk=buffer.subarray(cursor,next);cursor=next;yield chunk;signal?.throwIfAborted();valid(file);}signal?.throwIfAborted();valid(file);})(),{objectMode:false,highWaterMark:0,signal});}};}
 };
}
export const workCatalogInstructions=' works and sources are bounded previews, not the complete history or catalog. Read workCatalog.path with file.read offset/length and nextOffset to discover all authorized work metadata; each entry has a pinned detailPath with full team/task/result metadata. snapshotId pins those facts, while hive.progress returns a fresh bounded preview and catalog version. Metadata discovery does not grant file contents of unselected work: verified result bytes remain in the selected-work source/index.json catalog. Do not infer missing tasks or completion from omitted preview entries.';

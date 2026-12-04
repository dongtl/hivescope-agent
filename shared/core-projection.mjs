const collections = { team:'teams',agent:'agents',task:'tasks',request:'requests',artifact:'artifacts',artifactVersion:'artifactVersions',candidate:'candidates',verification:'verifications',control:'controls',message:'messages' };
const bad = (code, message = code) => { throw Object.assign(new Error(message), {code}); };
export function emptyExecutionView() {
  return { streamId:null,seq:0,at:0,execution:null,...Object.fromEntries(Object.values(collections).map(k=>[k,{}])),activity:{},signals:[],layout:{teams:[],seats:{},nextSeat:{}} };
}
/** Copy each changed collection once per batch; checkpoints stay immutable. */
function reduceEvents(previous, events, cursor = Infinity) {
  let next = previous, layoutCopied = false;
  const copied = new Set();
  const writable = key => { if (!copied.has(key)) { next[key] = {...previous[key]}; copied.add(key); } return next[key]; };
  for (const event of events) {
    if (event.seq <= next.seq || event.seq > cursor) continue;
    if (event.seq !== next.seq + 1 || next.streamId && next.streamId !== event.streamId) bad('EVENT_GAP');
    if (next === previous) next = {...previous};
    next.streamId = event.streamId; next.seq = event.seq; next.at = event.at ?? event.timestamp;
    for (const c of event.data?.publicChanges || []) {
      const key = Object.hasOwn(collections,c.kind) ? collections[c.kind] : null;
      const body = c.body && {...c.body,...(Number.isSafeInteger(c.version)?{version:c.version}:{})};
      if (c.kind === 'execution') next.execution = body;
      else if (key) {
        const items = writable(key); if (c.body === null) delete items[c.id]; else items[c.id] = body;
        const newTeam = c.kind === 'team' && c.body && !next.layout.teams.includes(c.id);
        const newAgent = c.kind === 'agent' && c.body && !next.layout.seats[c.id];
        if (newTeam || newAgent) {
          if (!layoutCopied) { next.layout = {teams:[...previous.layout.teams],seats:{...previous.layout.seats},nextSeat:{...previous.layout.nextSeat}}; layoutCopied = true; }
          if (newTeam) next.layout.teams.push(c.id);
          if (newAgent) { const teamId = c.body.teamId, index = next.layout.nextSeat[teamId] || 0; next.layout.seats[c.id] = {teamId,index}; next.layout.nextSeat[teamId] = index + 1; }
        }
      }
    }
    const data = event.data || {}, agentId = data.agentId, activity = data.activity;
    if (agentId && (activity || event.kind === 'task.turn_settled')) {
      const values = writable('activity'), current = {...values[agentId],at:next.at,eventId:event.eventId};
      if (activity?.kind === 'model.started') current.modelActive = true;
      if (activity?.kind === 'model.finished' || event.kind === 'task.turn_settled') current.modelActive = false;
      if (activity?.kind === 'tool.started') current.tool = activity.data?.tool || 'tool';
      if (activity?.kind === 'tool.finished' || event.kind === 'task.turn_settled') current.tool = null;
      current.lastKind = activity?.kind || event.kind; values[agentId] = current;
    }
    if ((data.fromTeamId || data.fromScopeId) && (data.toTeamId || data.toScopeId)) {
      if (!copied.has('signals')) { next.signals = [...previous.signals]; copied.add('signals'); }
      next.signals.push({eventId:event.eventId || event.streamId+':'+event.seq,kind:event.kind,seq:event.seq,at:next.at,fromTeamId:data.fromTeamId,toTeamId:data.toTeamId,fromScopeId:data.fromScopeId,toScopeId:data.toScopeId,requestId:data.requestId});
      if (next.signals.length > 32) next.signals.shift();
    }
  }
  return next;
}
export function projectExecution(previous, event) { return reduceEvents(previous,[event]); }
export function projectAt(checkpoint, events, cursor) { return reduceEvents(checkpoint,events,cursor); }
export class ExecutionLog {
  constructor(){this.events=[];this.pending=new Map();this.checkpoints=new Map([[0,emptyExecutionView()]]);this.live=emptyExecutionView();this.cursor=null;this.selected=this.live;}
  get head(){return this.live.seq;} get hasGap(){return this.pending.size>0;} get view(){return this.cursor===null?this.live:this.selected;}
  append(events){
    for(const event of events){if(!Number.isSafeInteger(event.seq)||event.seq<1)bad('INVALID_EVENT');if(event.seq<=this.head){const saved=this.events[event.seq-1];if(saved&&JSON.stringify(saved)!==JSON.stringify(event))bad('EVENT_CONFLICT');continue;}const saved=this.pending.get(event.seq);if(saved&&JSON.stringify(saved)!==JSON.stringify(event))bad('EVENT_CONFLICT');this.pending.set(event.seq,event);}
    while(this.pending.has(this.head+1)){const batch=[],room=500-this.head%500;for(let seq=this.head+1;this.pending.has(seq)&&batch.length<room;seq++){batch.push(this.pending.get(seq));this.pending.delete(seq);}this.live=projectAt(this.live,batch,batch.at(-1).seq);this.events.push(...batch);if(this.head%500===0)this.checkpoints.set(this.head,this.live);}
    return this.view;
  }
  stateAt(cursor){if(!Number.isSafeInteger(cursor)||cursor<0||cursor>this.head)bad('INVALID_CURSOR');const key=Math.floor(cursor/500)*500,checkpoint=this.checkpoints.get(key)||this.checkpoints.get(0);return projectAt(checkpoint,this.events.slice(checkpoint.seq,cursor),cursor);}
  seek(cursor){if(cursor===null)return this.followLive();this.selected=this.stateAt(cursor);this.cursor=cursor;return this.selected;}
  followLive(){this.cursor=null;this.selected=this.live;return this.live;}
}
export function detailAgents(state, limit=120, teamId=null){
  const all=Object.values(state.agents).filter(a=>!teamId||a.teamId===teamId),exceptions=all.filter(a=>['lost','unknown','failed','quarantined'].includes(a.status)),exceptionIds=new Set(exceptions.map(a=>a.id)),normal=all.filter(a=>!exceptionIds.has(a.id)),visible=[...exceptions,...normal].slice(0,limit);
  const counts={};for(const a of all)counts[a.status]=(counts[a.status]||0)+1;
  return {visible,total:all.length,hidden:Math.max(0,all.length-visible.length),counts,exceptions};
}
export function executionSnapshot(view){return {execution:view.execution,...Object.fromEntries(Object.values(collections).map(k=>[k,Object.values(view[k])])),headSeq:view.seq};}
/** A complete current snapshot is never inserted into the historical journal. */
export function currentExecutionView(snapshot){
  const changes=[{kind:'execution',id:snapshot.execution.id,body:snapshot.execution},...Object.entries(collections).flatMap(([kind,key])=>(snapshot[key]||[]).map(body=>({kind,id:body.id,body})))];
  const view=projectExecution(emptyExecutionView(),{streamId:'execution:'+snapshot.execution.id,seq:1,timestamp:snapshot.execution.createdAt||0,data:{publicChanges:changes}});
  return {...view,seq:snapshot.headSeq,currentOnly:true};
}

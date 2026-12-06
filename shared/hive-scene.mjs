const pageOf=(rows,page,size)=>{const pages=Math.max(1,Math.ceil(rows.length/size)),index=Math.max(0,Math.min(pages-1,Number(page)||0));return {visible:rows.slice(index*size,(index+1)*size),total:rows.length,page:index,pages,hidden:Math.max(0,rows.length-size)};};
const matches=(query,...values)=>values.some(v=>String(v||'').toLowerCase().includes(query));
export function hiveTeams(view,snapshot,{query='',page=0,pageSize=7,focusTeamId}={}){
 const text=query.trim().toLowerCase(),order=new Map(view.layout.teams.map((id,i)=>[id,i]));
 const rows=snapshot.teams.filter(t=>(!focusTeamId||t.id===focusTeamId)&&(!text||matches(text,t.id,t.name,t.description)||snapshot.agents.some(a=>a.teamId===t.id&&matches(text,a.id,a.name)))).sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity));
 return pageOf(rows,page,pageSize);
}
export function hiveMembers(view,snapshot,{teamId,query='',page=0,pageSize=80}={}){
 const text=query.trim().toLowerCase();
 const rows=snapshot.agents.filter(a=>(!teamId||a.teamId===teamId)&&(!text||matches(text,a.id,a.name,a.role))).sort((a,b)=>(view.layout.seats[a.id]?.index??0)-(view.layout.seats[b.id]?.index??0)||a.id.localeCompare(b.id));
 return pageOf(rows,page,pageSize);
}
export function hivePoint(view,teamId,{focusTeamId,pageSize=7,slot}={}){
 if(focusTeamId)return {x:500,y:210};
 const index=slot??Math.max(0,view.layout.teams.indexOf(teamId))%pageSize;
 return index===0?{x:500,y:115}:{x:175+(index-1)%3*325,y:320+Math.floor((index-1)/3)*205};
}
export function hiveSignals(view,snapshot,{now=Date.now(),historical=false}={}){
 const teamById=new Map(snapshot.teams.flatMap(t=>[[t.id,t],...(t.scopeId?[[t.scopeId,t]]:[])]));
 return [...new Map(view.signals.map(s=>[s.eventId,s])).values()].slice(-8).map(s=>({...s,from:teamById.get(s.fromTeamId||s.fromScopeId),to:teamById.get(s.toTeamId||s.toScopeId),animate:!historical&&now>=s.at&&now-s.at<1600})).filter(s=>s.from&&s.to);
}

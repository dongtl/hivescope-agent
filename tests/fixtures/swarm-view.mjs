export function swarmFixture() {
  const teams = Array.from({length:4},(_,i)=>({id:'team-'+i,name:['协调与交付','用户资料整理','独立计算','验证与复核'][i],parentId:i?'team-0':null,leadId:'agent-'+i,status:'active'}));
  const agents = Array.from({length:1000},(_,i)=>({id:'agent-'+i,name:'成员 '+(i+1),teamId:'team-'+(i%4),role:i===0?'queen':i<4?'lead':i%13===0?'verifier':'worker',status:i===999?'lost':i%9===0?'retired':i%7===0?'queued':i%3?'idle':'working'}));
  const tasks = teams.map((t,i)=>({id:'task-'+i,teamId:t.id,title:'用户定义的工作 '+i,goal:'按用户输入生成可检查文件',status:i===2?'waiting_collaboration':'running',taskVersion:1,acceptance:{verifierId:'human'}}));
  const execution={id:'fixture-execution',conversationId:'fixture-conversation',goal:'通用蜂群展示验收 · 模拟数据，不调用模型',status:'running',createdAt:1000};
  const events=[]; const push=(kind,changes,data={})=>{const seq=events.length+1; const event={streamId:'execution:'+execution.id,seq,eventId:'execution:'+execution.id+':'+seq,timestamp:1000+seq*10,at:1000+seq*10,kind,data:{...data,publicChanges:changes}}; events.push(event); return event;};
  const c=(kind,body)=>({kind,id:body.id,body});
  push('execution.started',[c('execution',execution),...teams.map(t=>c('team',t)),...tasks.map(t=>c('task',t))]);
  for(let i=0;i<agents.length;i+=20) push('agent.created',agents.slice(i,i+20).map(a=>c('agent',a)));
  while(events.length<10000){ const i=events.length%997,a=agents[i]; const status=events.length%7?'idle':'working'; push('worker.activity',[c('agent',{...a,status})],{agentId:a.id,taskId:'task-'+(i%4),activity:{kind:events.length%7?'model.finished':'model.started',data:{}}}); }
  return {events,push,snapshot:{execution,teams,agents,tasks,requests:[],artifacts:[],artifactVersions:[],messages:[],controls:[],candidates:[],verifications:[],headSeq:events.length}};
}

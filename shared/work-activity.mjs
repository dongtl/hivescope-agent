const safe = value => typeof value === 'string' && value.length <= 128 && !/[\x00-\x1f]/.test(value) ? value : undefined;
const entries = value => Object.values(value || {});
function recordedHumanActions(snapshot,tasks){
 const actions=new Set((snapshot.requests||[]).filter(r=>['blocked','escalated'].includes(r.status)).map(r=>'request:'+r.id));
 for(const task of tasks){if(['unknown','blocked','failed','awaiting_submission'].includes(task.status))actions.add('task:'+task.id);else if(task.status==='waiting_human')actions.add(task.humanRequestId?'request:'+task.humanRequestId:'task:'+task.id);}
 for(const c of snapshot.candidates||[]){if(c.status!=='unverified')continue;const task=tasks.find(t=>t.id===c.fence?.taskId),verification=(snapshot.verifications||[]).filter(v=>v.candidateId===c.id).at(-1);if(task?.status==='unverified'&&verification?.verifierId==='human'&&(!c.fence.taskVersion||c.fence.taskVersion===task.taskVersion))actions.add('candidate:'+c.id);}
 return actions.size;
}
/** Active operations only. Immutable, deliberately independent of tool arguments and model text. */
export function observeActivity(previous, event) {
  const next = { ...previous, modelCalls: { ...previous?.modelCalls }, modelQueue: { ...previous?.modelQueue }, toolCalls: { ...previous?.toolCalls }, at: event.at, lastKind: event.kind };
  if (safe(event.requestId)) next.requestId = event.requestId;
  const data = event.data || {}, callId = safe(data.callId), at = event.at;
  if (event.kind === 'model.queued' && callId) next.modelQueue[callId] = { at };
  if (event.kind === 'model.started') {
    if (callId) { next.modelCalls[callId] = { at }; delete next.modelQueue[callId]; }
    else next.logicalModelActive = true;
  }
  if (event.kind === 'model.finished') {
    if (callId) { delete next.modelCalls[callId]; delete next.modelQueue[callId]; }
    else next.logicalModelActive = false;
  }
  if (event.kind === 'tool.started') next.toolCalls[callId || 'legacy'] = { at, tool: safe(data.tool) || 'tool' };
  if (event.kind === 'tool.finished') delete next.toolCalls[callId || 'legacy'];
  if (['task.turn_settled', 'session.idle', 'session.interrupted', 'session.failed'].includes(event.kind)) {
    next.modelCalls = {}; next.modelQueue = {}; next.toolCalls = {}; next.logicalModelActive = false;
  }
  next.modelActive = Boolean(next.logicalModelActive || entries(next.modelCalls).length);
  next.tool = entries(next.toolCalls).at(-1)?.tool || null;
  return next;
}

/** Counts are observations at this cursor, never the roster interpreted as running requests. */
export function summarizeWorkActivity(view, snapshot, { now = Date.now(), staleAfterMs = 60000 } = {}) {
  const agents = snapshot.agents || entries(view.agents), tasks = snapshot.tasks || entries(view.tasks), observations = entries(view.activity), historical = view.currentOnly === true;
  const lost = agents.filter(a => ['lost', 'unknown', 'quarantined', 'failed'].includes(a.status)).length;
  const models = observations.filter(a => a.modelActive).length, tools = observations.reduce((n, a) => n + entries(a.toolCalls).length, 0);
  const working = observations.filter(a => a.modelActive || entries(a.toolCalls).length).length;
  const queue = observations.reduce((n, a) => n + entries(a.modelQueue).length, 0);
  const waiting = tasks.filter(t => ['blocked', 'waiting', 'waiting_human', 'waiting_dependency', 'awaiting_verification'].includes(t.status)).length;
  const pending = recordedHumanActions(snapshot,tasks),unknown=tasks.some(t=>t.status==='unknown');
  const status = snapshot.execution?.status || view.execution?.status;
  const lastProgressAt = Math.max(view.at || 0, ...observations.map(a => a.at || 0));
  const terminal = { completed: 'completed', cancelled: 'completed', failed: 'failed', paused: 'paused', pausing: 'stopping', cancelling: 'stopping', unknown: 'unknown', recovering: 'recovering' };
  const phase = terminal[status] || (tools ? 'tool' : models ? 'model' : queue ? 'queued' : unknown ? 'unknown' : status==='needs_attention' ? 'blocked' : pending ? 'waiting_human' : lost ? 'unknown' : waiting ? 'waiting_team' : tasks.some(t => ['queued', 'ready', 'pending'].includes(t.status)) ? 'queued' : status === 'running' ? 'waiting_team' : 'idle');
  return { registered: agents.length, working: historical ? null : working, models: historical ? null : models, modelRequests: historical || observations.some(a => a.logicalModelActive) ? null : observations.reduce((n, a) => n + entries(a.modelCalls).length, 0), tools: historical ? null : tools, queued: historical ? null : queue, waiting, attention: pending, retired: agents.filter(a => a.status === 'retired').length, lost, phase, reason: phase, lastProgressAt, stale: Boolean(!terminal[status] && lastProgressAt && now - lastProgressAt > staleAfterMs), coverage: historical ? 'current-only' : 'events' };
}

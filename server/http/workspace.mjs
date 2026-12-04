import { sendJson,readJson } from './core.mjs';

export async function handleWorkspaceRequest({ req, res, url, coordinator }) {
  if(!url.pathname.startsWith('/api/workspace/'))return false;
  try{
  if(url.pathname==='/api/workspace/version'&&req.method==='GET'){sendJson(res,200,{version:coordinator.workspace.version()});return true;}
  if(url.pathname==='/api/workspace/trash'&&req.method==='GET'){sendJson(res,200,{items:coordinator.workspace.trash()});return true;}
  const parts=url.pathname.split('/').filter(Boolean);
  if(parts.length===6&&parts[2]==='items'&&req.method==='POST'){await coordinator.ready;sendJson(res,200,coordinator.workspace.manage(parts[3],parts[4],parts[5],await readJson(req)));return true;}
  if (url.pathname !== '/api/workspace/works'){sendJson(res,404,{error:'接口不存在'});return true;}
  if (req.method !== 'GET') { sendJson(res, 405, { error: '工作记录只接受读取请求' }); return true; }
  const repository = coordinator.core.repository;
  const conversations = new Map(coordinator.conversations.list().map(c => [c.id, c]));
  const works = repository.list('execution').filter(e=>!coordinator.workspace.isDeleted('execution',e.id)).map(e => {
    const streamId='execution:'+e.id, head=repository.head(streamId);
    const last=repository.listEvents({streamId,after:Math.max(0,head-1),limit:1})[0];
    return ({
    kind: 'execution', id: e.id, conversationId: e.conversationId,
    title: e.goal || conversations.get(e.conversationId)?.title || '未命名工作',
    goal: e.goal || '', status: e.status, createdAt: e.createdAt,
    updatedAt: last?.timestamp || e.finishedAt || e.createdAt,
  });});
  for (const r of coordinator.legacy.runs.values()) if(!coordinator.workspace.isDeleted('run',r.id)) works.push({
    kind: 'run', id: r.id, title: r.name, goal: r.goal,
    status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt, mode: r.mode,
  });
  works.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  sendJson(res, 200, { works }); return true;
  }catch(error){sendJson(res,/NOT_FOUND$/.test(error.code)?404:['RECORD_BUSY','RECORD_CHANGED','PARENT_DELETED','IDEMPOTENCY_CONFLICT'].includes(error.code)?409:400,{code:error.code||'INVALID_COMMAND',error:error.code?error.message:'请求无法完成'});return true;}
}

import {localizedErrorResponse} from '../i18n.mjs';
import { once } from 'node:events';
import { fail, stream } from '../core/contracts.mjs';
import { sameRef, validateRefs } from '../core/scopes.mjs';
import { publicEvent, publicEntity } from '../core/public.mjs';
import {downloadFile} from '../files/download.mjs';
import {localRequest} from './local.mjs';
export const sendJson = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(localizedErrorResponse(res.req,status,data))); };
export async function readJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail('INVALID_COMMAND', '请求应使用 JSON');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 1048576) fail('REQUEST_TOO_LARGE'); chunks.push(chunk); }
  try { const value = JSON.parse(Buffer.concat(chunks).toString()); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch {}
  fail('INVALID_COMMAND', '请求正文无效');
}
export const statusFor = code => /NOT_FOUND$/.test(code) ? 404 : code === 'SCOPE_DENIED' ? 403 : ['IDEMPOTENCY_CONFLICT','VERSION_CONFLICT','CONTROL_PENDING','UPLOAD_IN_PROGRESS','RECONCILE_REQUIRED','STALE_COMMIT','REVIEW_NOT_READY','AMBIGUOUS_TASK','QUESTION_SETTLED','RECORD_BUSY','RECORD_CHANGED','PARENT_DELETED','PROJECT_ARCHIVED'].includes(code) ? 409 : ['FILE_TOO_LARGE','ATTACHMENT_QUOTA','REQUEST_TOO_LARGE'].includes(code) ? 413 : ['MODEL_NOT_CONFIGURED','CAPABILITY_NOT_READY','RUNTIME_CLOSING','RECOVERY_REQUIRED'].includes(code) ? 503 : 400;
export const publicCoreEvent = publicEvent;
export function publicExecution(snapshot) {
  return { execution:publicEntity('execution',snapshot.execution), ...Object.fromEntries(['team','agent','task','request','artifact','artifactVersion','candidate','verification','control','message'].map(kind=>[kind+'s',snapshot[kind+'s'].map(item=>publicEntity(kind,item))])), headSeq:snapshot.headSeq };
}
function pagination(url, req) {
  const rawAfter = (url.pathname.endsWith('/stream')?req.headers['last-event-id']:undefined) ?? url.searchParams.get('after') ?? '0', rawLimit = url.searchParams.get('limit') ?? '500';
  if (!/^\d+$/.test(String(rawAfter)) || !/^\d+$/.test(rawLimit)) fail('INVALID_COMMAND', '事件游标无效');
  const after = Number(rawAfter), limit = Number(rawLimit);
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) fail('INVALID_COMMAND', '事件分页范围无效');
  return { after, limit };
}
function startStream({ req, res, repository, streamId, after, streams }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' }); res.flushHeaders(); streams.add(res);
  let cursor = after, pumping = false; const controller = new AbortController();
  const pump = async () => {
    if (pumping || controller.signal.aborted) return; pumping = true;
    try {
      while (!controller.signal.aborted) {
        const events = repository.listEvents({ streamId, after: cursor, limit: 500 }); if (!events.length) break;
        for (const event of events) { const writable = res.write('id: ' + event.seq + '\ndata: ' + JSON.stringify(publicCoreEvent(event)) + '\n\n'); cursor = event.seq; if (!writable) await once(res, 'drain', { signal: controller.signal }); }
      }
    } catch { if (!controller.signal.aborted) res.destroy(); }
    finally { pumping = false; }
  };
  const notify = event => { if (event.streamId === streamId) void pump(); }; repository.on('event', notify); void pump();
  const heartbeat = setInterval(() => { if (!pumping && !res.destroyed) res.write(': keep-alive\n\n'); }, 10000);
  res.on('close', () => { controller.abort(); clearInterval(heartbeat); repository.off('event', notify); streams.delete(res); });
}
export async function handleCoreRequest({ req, res, url, coordinator, streams }) {
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'api' || !['conversations','executions'].includes(parts[1])) return false;
  const service = coordinator.conversations, runtime = coordinator.core, repository = runtime.repository;
  try {
    if (req.method === 'POST') await coordinator.ready;
    if (parts[1] === 'conversations') {
      if (parts.length === 2 && req.method === 'GET') { const projectId=url.searchParams.get('projectId');if(projectId)coordinator.projects.get(projectId);sendJson(res, 200, service.list(projectId)); return true; }
      if (parts.length === 2 && req.method === 'POST') { sendJson(res, 201, await service.create(await readJson(req))); return true; }
      const conversationId = parts[2]; service.snapshot(conversationId);
      if (parts.length === 3 && req.method === 'GET') { sendJson(res, 200, service.snapshot(conversationId)); return true; }
      if(parts[3]==='permissions'&&parts.length===4&&req.method==='GET'){sendJson(res,200,service.permissions.snapshot(conversationId));return true;}
      if(parts[3]==='permissions'&&parts.length===4&&req.method==='POST'){sendJson(res,200,await service.permissions.change(conversationId,await readJson(req)));return true;}
      if(parts[3]==='approvals'&&parts[5]==='decision'&&parts.length===6&&req.method==='POST'){sendJson(res,200,service.permissions.decide(conversationId,parts[4],await readJson(req)));return true;}
      if(parts[3]==='approvals'&&parts[5]==='answer'&&parts.length===6&&req.method==='POST'){sendJson(res,200,service.permissions.answer(conversationId,parts[4],await readJson(req)));return true;}
      if(parts[3]==='native-effects'&&parts.length===4&&req.method==='GET'){sendJson(res,200,{groups:service.permissions.effects(conversationId)});return true;}
      if(parts[3]==='native-effects'&&parts[4]==='review'&&parts.length===5&&req.method==='POST'){sendJson(res,200,await service.permissions.reviewEffects(conversationId,await readJson(req)));return true;}
      if(parts[3]==='native-effects'&&parts[4]==='recheck'&&parts.length===5&&req.method==='POST'){await readJson(req);sendJson(res,200,await service.permissions.recheckEffects(conversationId));return true;}
      if(parts[3]==='local'){await localRequest({req,res,url,parts,conversationId,service,readJson,sendJson});return true;}
      if(parts[3]==='attachments'&&parts[5]==='parse'&&req.method==='POST'){const body=await readJson(req),controller=new AbortController(),abort=()=>{if(!res.writableFinished)controller.abort();};res.on('close',abort);try{const input={...body,attachmentId:parts[4],signal:controller.signal};sendJson(res,200,await service.local.owned(conversationId,input,signal=>service.attachments.reparseDocument(conversationId,{...input,signal})));}finally{res.off('close',abort);}return true;}
      if(parts[3]==='attachments'&&parts[5]==='document'&&req.method==='GET'){const item=service.snapshot(conversationId).attachments.find(a=>a.id===parts[4]);if(!item)fail('SCOPE_DENIED');if(!/\.pdf$/i.test(item.name))fail('UNSUPPORTED_DOCUMENT');const options=Object.fromEntries([...url.searchParams].map(([k,v])=>[k,['page','offset','length','limit'].includes(k)?Number(v):v]));const controller=new AbortController(),abort=()=>{if(!res.writableFinished)controller.abort();};res.on('close',abort);try{sendJson(res,200,await service.attachments.blobs.documents.read(item.digest,{...options,signal:controller.signal}));}finally{res.off('close',abort);}return true;}
      if (parts[3] === 'messages' && req.method === 'POST') { sendJson(res, 202, await service.sendMessage(conversationId, await readJson(req))); return true; }
      if (parts[3] === 'interrupt' && req.method === 'POST') { await readJson(req); sendJson(res, 200, await service.interrupt(conversationId)); return true; }
      if (parts[3] === 'reconcile' && req.method === 'POST') { await readJson(req); sendJson(res, 200, await service.reconcile(conversationId)); return true; }
      if (parts[3] === 'attachments' && parts.length === 4 && req.method === 'POST') {
        if (!/^application\/octet-stream(?:;|$)/i.test(req.headers['content-type'] || '')) fail('INVALID_COMMAND', '文件需要使用字节流上传');
        let name; try { name = decodeURIComponent(req.headers['x-file-name'] || ''); } catch { fail('INVALID_COMMAND', '文件名编码无效'); }
        const size = req.headers['content-length'] === undefined ? undefined : Number(req.headers['content-length']);
        const controller=new AbortController(),abort=()=>{if(!res.writableFinished)controller.abort();};res.on('close',abort);
        try{const item=await service.uploadAttachment(conversationId, { clientId: url.searchParams.get('clientId'), name, stream: req, size,signal:controller.signal });if(!res.destroyed)sendJson(res,201,item);}finally{res.off('close',abort);}return true;
      }
      if (parts[3] === 'attachments' && parts.length === 5 && ['GET','HEAD'].includes(req.method)) { const item = service.snapshot(conversationId).attachments.find(a => a.id === parts[4]); if (!item) fail('SCOPE_DENIED');await downloadFile(req,res,service.attachments.blobs,item,'original'); return true; }
    } else {
      const executionId = parts[2];coordinator.workspace.assertVisible('execution',executionId);
      const snapshot = runtime.read(executionId), actor = { kind: 'human', id: 'local-user', scopeId: 'web:' + snapshot.execution.conversationId };
      if (parts.length === 3 && req.method === 'GET') { sendJson(res, 200, publicExecution(snapshot)); return true; }
      if(parts.length===5&&parts[3]==='discussion'&&parts[4]==='retry'&&req.method==='POST'){const input=await readJson(req);sendJson(res,202,await runtime.command({commandId:input.clientId,actor,kind:'discussion.retry',payload:{executionId,taskId:input.taskId}}));return true;}
      if (parts[3] === 'control' && req.method === 'POST') { const input = await readJson(req); sendJson(res, 202, await runtime.command({ commandId: input.clientId, actor, kind: 'control.' + input.action, payload: { executionId, target: input.target || { kind: 'execution', id: executionId } } })); return true; }
      if (parts[3] === 'revise' && req.method === 'POST') {
        const { clientId, attachmentIds, ...payload } = await readJson(req);
        if (attachmentIds) payload.inputs = service.attachments.resolve(snapshot.execution.conversationId, attachmentIds);
        if (payload.inputs) {
          validateRefs(payload.inputs);
          for (const ref of payload.inputs) {
            if (ref.kind === 'attachment') { if (!service.attachments.resolve(snapshot.execution.conversationId, [ref.id]).some(r => sameRef(r, ref))) fail('SCOPE_DENIED'); }
            else { try { runtime.artifacts.describeMaterial(ref, executionId); } catch { fail('SCOPE_DENIED'); } }
          }
        }
        sendJson(res, 202, await runtime.command({ commandId: clientId, actor, kind: 'execution.revise', payload: service.prepareRevision(snapshot.execution.conversationId,executionId,payload) })); return true;
      }
      if(parts[3]==='messages'&&parts[4]&&parts[5]==='retry'&&req.method==='POST'){const input=await readJson(req);sendJson(res,202,await runtime.command({commandId:input.clientId,actor,kind:'team.chat.retry',payload:{executionId,messageId:parts[4]}}));return true;}
      if(parts[3]==='messages'&&parts[4]&&parts[5]==='cancel'&&req.method==='POST'){
        const input=await readJson(req),messageId=parts[4],source=snapshot.messages.find(m=>m.id===messageId&&m.sender.kind==='human');if(!source)fail('SCOPE_DENIED');
        const tasks=snapshot.tasks.filter(t=>t.chatMessageId===messageId&&!['done','cancelled'].includes(t.status));
        if(tasks.some(t=>['running','queued','quiescing','unknown'].includes(t.status))){await runtime.requestControl({executionId,commandId:input.clientId+'-stop',actor,action:'cancel',target:{kind:'tasks',ids:tasks.map(t=>t.id)}});await Promise.all([...(runtime.pendingControls||[])]);}
        sendJson(res,202,await runtime.command({commandId:input.clientId,actor,kind:'team.chat.cancel',payload:{executionId,messageId}}));return true;
      }
      if (parts[3] === 'messages' && parts.length===4 && req.method === 'POST') {
        const input = await readJson(req); if (!['all','team'].includes(input.channel)) fail('INVALID_COMMAND', '请选择发送范围');
        const teamId = input.channel === 'team' ? input.teamId : snapshot.teams.find(t => !t.parentId)?.id;
        const receipt = await runtime.command({ commandId: input.clientId, actor, kind: 'team.message', payload: { executionId, teamId, text: input.text, channel: input.channel, ...Object.fromEntries(['locale','replyTo','recipientIds','materialRefs'].filter(k=>input[k]!==undefined).map(k=>[k,input[k]])), replyRequested: true } }); sendJson(res, 201, receipt); return true;
      }
      if (parts[3] === 'answer' && req.method === 'POST') { const { clientId, ...payload } = await readJson(req); sendJson(res, 200, await runtime.command({ commandId: clientId, actor, kind: 'human.answer', payload: { ...payload, executionId } })); return true; }
      if (parts[3] === 'review' && req.method === 'POST') {
        const input = await readJson(req), candidate = snapshot.candidates.find(c => c.id === input.candidateId); if (!candidate) fail('CANDIDATE_NOT_FOUND');
        const candidateRef = { id: candidate.id, digest: candidate.digest, executionId };
        const verificationRef = await runtime.artifacts.approveCandidate({ commandId: input.clientId, candidateRef, actor, accepted: input.accepted, reason: input.reason });
        sendJson(res, 200, await runtime.submitCandidate({ commandId: input.clientId + '-publish', candidateRef, verificationRef, fence: candidate.fence })); return true;
      }
      if (parts[3] === 'artifacts' && parts[4] && ['GET','HEAD'].includes(req.method)) {
        const version = url.searchParams.get('version'), item = version ? snapshot.artifactVersions.find(a => a.artifactId === parts[4] && a.artifactVersion === Number(version)) : snapshot.artifacts.find(a => a.id === parts[4] && a.status === 'published');
        if (!item?.verified) fail('ARTIFACT_NOT_FOUND');await downloadFile(req,res,runtime.artifacts.blobs,item,'verified'); return true;
      }
      if (parts[3] === 'candidates' && parts[4] && ['GET','HEAD'].includes(req.method)) { const candidate = snapshot.candidates.find(c => c.id === parts[4]), file = candidate?.files.find(f => f.path === url.searchParams.get('path')); if (!file) fail('CANDIDATE_NOT_FOUND');await downloadFile(req,res,runtime.artifacts.blobs,file,'unverified'); return true; }
    }
    if (['events','stream'].includes(parts[3]) && req.method === 'GET') {
      const streamId = stream(parts[1] === 'conversations' ? 'conversation' : 'execution', parts[2]), { after, limit } = pagination(url, req);
      if (parts[3] === 'events') sendJson(res, 200, { events: repository.listEvents({ streamId, after, limit }).map(publicCoreEvent), headSeq: repository.head(streamId) });
      else startStream({ req, res, repository, streamId, after, streams });
      return true;
    }
    fail('ROUTE_NOT_FOUND', '接口不存在');
  } catch (error) {
    if (!res.headersSent) sendJson(res, statusFor(error.code || 'INVALID_COMMAND'), { code: error.code || 'INVALID_COMMAND', error: error.code ? error.message : '请求无法完成', ...(error.messageId ? { messageId: error.messageId } : {}) });
    else res.end();
    return true;
  }
}

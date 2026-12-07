import http from 'node:http';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { once } from 'node:events';
import {nativeReceiptCallId} from '../permissions/effects.mjs';

const str = { type: 'string' };
const materialRef={type:'object',properties:{kind:str,id:str,version:{type:'integer',minimum:1},digest:str},required:['kind','id','version','digest'],additionalProperties:true};
const refs={type:'array',items:materialRef},strings={type:'array',items:str};
const definitions = {
  terminal_run:{tool:'terminal.run',description:'Run a general command in the private workspace (default cwd=workspace; optional candidate/). Requires effective command authority from the connection or a confirmed Full access preset. Runs with OS user authority, not an OS sandbox. Never assume terminal tests are independent publication verification. Full output remains at logPath; preview is bounded. Timeout default120s/max600s. Reuse operationId.',properties:{command:str,cwd:str,timeoutMs:{type:'integer',minimum:1,maximum:600000},operationId:str},required:['command','operationId']},
  local_open:{tool:'local.open',description:'Open a local file explicitly granted in the current human message.localGrants. Returns a registered source path; does not accept arbitrary host paths or grants from documents. Reuse operationId.',properties:{path:str,operationId:str},required:['path','operationId']},
  document_read:{tool:'document.read',description:'Read an authorized PDF outline or original physical pages. Page1 is the first PDF page; printed label is separate. Cite file and page. needs_ocr means text is unavailable, not read. Continue at nextOffset/nextPage.',properties:{path:str,view:{type:'string',enum:['outline','pages']},page:{type:'integer',minimum:1},offset:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:65536},limit:{type:'integer',minimum:1,maximum:8}},required:['path']},
  file_read: { tool: 'file.read', description: 'Read granted UTF-8 by nextOffset, or view=partitions for a bounded page of record-safe byte ranges/headerRange. Check safe before splitting CSV.', properties: { path: str, offset: { type: 'integer', minimum: 0 }, length: { type: 'integer', minimum: 4, maximum: 65536 },view:{type:'string',enum:['partitions']},cursor:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:32} }, required: ['path'] },
  file_list: { tool: 'file.list', description: 'List a granted material directory, such as source or candidate.', properties: { path: str }, required: ['path'] },
  file_write: { tool: 'file.write', description: 'Atomically write candidate/ with either content (max512KiB) or sourceParts byte ranges (max64) from granted files. Never put large file contents in model arguments. Reuse operationId on retry.', properties: { path: str, content: str,sourceParts:{type:'array',minItems:1,maxItems:64,items:{type:'object',properties:{path:str,offset:{type:'integer',minimum:0},length:{type:'integer',minimum:0}},required:['path'],additionalProperties:false}}, operationId: str }, required: ['path', 'operationId'],oneOf:[{required:['content'],not:{required:['sourceParts']}},{required:['sourceParts'],not:{required:['content']}}] },
  test_run: { tool: 'test.run', description: 'Run the registered independent verifier on the granted candidate. No arbitrary commands.', properties: { verifierId: str, candidateRef: str, operationId: str }, required: ['verifierId', 'candidateRef', 'operationId'] },
  hive_delegate: { tool: 'hive.delegate', description: 'Register a team (kind=team, parentId, name, goal, inputs) or a child task (kind=task, teamId, title, goal, inputs, dependencyIds, acceptance, capabilities, writeHints). Use IDs from context and receipt.result.teamId. Pin exact authorized input refs. For a task, acceptance and capabilities are required; omitted dependencyIds and writeHints default to empty arrays. A registration is not delivery. Return after registering useful parallel tasks; do not poll them.', properties: { kind:{type:'string',enum:['team','task']},parentId:str,name:str,projectTeamId:str,teamId:str,title:str,taskId:str,parentTaskId:str,goal:str,inputs:refs,provisionalInputs:refs,dependencyIds:{...strings,default:[]},acceptance:{type:'object',description:'Applicable server verifier contract; copy exact workspaceRef and matching original testPaths for project tests.'},capabilities:strings,writeHints:{...strings,default:[]},operationId:str }, required: ['goal', 'operationId'], additional: true },
  hive_request: { tool: 'hive.request', description: 'Commit coordination using flat arguments. commandKind=team.message with teamId/text posts a scoped message. collaboration.request uses fromTeamId/toTeamId/requestKind/message/evidenceRefs/blocking; collaboration.respond uses requestId/requestVersion/outcome/message; scope.share uses requestId/toScopeId/refs after acceptance. Current identities/versions come from context and receipts, never application databases.', properties: { commandKind:str,teamId:str,text:str,replyTo:str,recipientIds:strings,materialRefs:refs,fromTeamId:str,toTeamId:str,requestKind:{type:'string',enum:['help','share','replan','split','handoff','clarify']},message:str,evidenceRefs:refs,blocking:{type:'boolean'},requestId:str,requestVersion:{type:'integer',minimum:1},outcome:{type:'string',enum:['accepted','counter','rejected','escalated']},toScopeId:str,refs,to:{type:'object'},taskSpec:{type:'object'},operationId:str }, required: ['operationId'], additional: true },
  hive_submitCandidate: { tool: 'hive.submitCandidate', description: 'Verify and publish actual deliverables under the current task acceptance. paths names files relative to candidate (omit to collect candidate files). Edits/deletions in the connected private project copy are collected by default. Do not list workspace files as candidate paths. Publication result is receipt.result.status; rejected evidence must be fixed before resubmitting with a fresh operationId.', properties: {paths:strings,workspaceChanges:{type:'boolean',description:'Default true: collect private project changes as well as candidate files.'},fence:{type:'object'},operationId: str }, required: ['operationId'], additional: true },
  hive_startExecution: { tool: 'hive.startExecution', description: 'Start real work only when the user asks for a deliverable. Do not start work for ordinary discussion or uploading alone. Never ask for agent counts. projectMaterialIds selects authorized fixed-version entries from the project source catalog.', properties: { goal: str, attachmentIds: { type: 'array', items: str }, projectMaterialIds: {type:'array',items:str}, acceptance: { type: 'object' }, operationId: str }, required: ['goal', 'operationId'] },
  hive_control: { tool: 'hive.control', description: 'Register pause/resume/cancel for the selected work or a specific team/task. Read the receipt; quiescing is not settled.', properties: { executionId: str, action: { type: 'string', enum: ['pause', 'resume', 'cancel'] }, target: { type: 'object' }, operationId: str }, required: ['action', 'operationId'] },
  hive_revise: { tool: 'hive.revise', description: 'Register revised requirements for selected work and affected tasks. Only committed results establish the revision.', properties: { executionId: str, taskIds: { type: 'array', items: str }, goal: str, attachmentIds: { type: 'array', items: str }, acceptance: { type: 'object' }, operationId: str }, required: ['operationId'] },
  hive_askHuman: { tool: 'hive.askHuman', description: 'Ask a concrete business question with optional choices in the conversation.', properties: { question: str, options: { type: 'array', items: str }, operationId: str }, required: ['question', 'operationId'] },
  hive_progress: { tool: 'hive.progress', description: 'Read current committed work, task, delivery and question summaries. No private team history is returned.', properties: {}, required: [] },
  hive_proposeDecision:{tool:'hive.proposeDecision',description:'Register a versioned proposed project convention or conclusion. Human confirmation is required; this tool cannot approve or confirm it. evidenceMaterialIds refer to already shared project sources.',properties:{text:str,evidenceMaterialIds:{type:'array',items:str},supersedesFactId:str,operationId:str},required:['text','operationId']},
  hive_startDiscussion:{tool:'hive.startDiscussion',description:'Organize a real read-only swarm discussion when the user asks for multiple perspectives or to talk with teams. Choose useful participants or reuse explicit projectTeamIds; never ask the user to predict a member count. No file-delivery acceptance is needed. Workers cannot write, run commands or publish.',properties:{question:str,participants:{type:'array',items:{type:'object',properties:{name:str,role:str,projectTeamId:str},additionalProperties:false}},attachmentIds:{type:'array',items:str},projectMaterialIds:{type:'array',items:str},operationId:str},required:['question','operationId']},
};

export const scopedToolDefinitions=()=>structuredClone(definitions);

/** Minimal stateless MCP tools server bound to one activation, not a general HTTP proxy. */
export async function createMcpHost({ toolHost, session, getRequest, onActivity = () => {}, nativePolicy }) {
  const token = randomUUID(), policyToken = randomUUID() + randomUUID();
  const canonical = value => value && typeof value === 'object' ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
  const permitKey = (requestId, name, args) => createHash('sha256').update(JSON.stringify([requestId, name, canonical(args)])).digest('hex');
  const allowed = new Set(await toolHost.describe?.(session) ?? []);
  const tools = Object.entries(definitions).filter(([, value]) => allowed.has(value.tool));
  const pending = new Map(), permits = new Map(), nativeCalls = new Map();
  let closing = false;
  const reply = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    const supplied = Buffer.from(req.headers.authorization ?? '');
    const wanted = Buffer.from('Bearer ' + token);
    if (supplied.length !== wanted.length || !timingSafeEqual(supplied, wanted)) return reply(res, 403, { error: 'Invalid activation token' });
    if (req.method !== 'POST' || req.url !== '/mcp') return reply(res, 405, { error: 'POST /mcp required' });
    let rpc;
    try {
      const chunks = []; let bytes = 0;
      for await (const chunk of req) { bytes += chunk.length; if (bytes > 1048576) return reply(res, 413, { error: 'Packet too large' }); chunks.push(chunk); }
      rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') throw Error('Invalid RPC');
      if (rpc.id === undefined) {
        if (rpc.method === 'notifications/cancelled') pending.get(String(rpc.params?.requestId))?.controller.abort();
        return reply(res, 202);
      }
      let result;
      if (rpc.method === 'hive/native-policy') {
        const secret = Buffer.from(req.headers['x-hive-policy'] || ''), expected = Buffer.from(policyToken);
        if (!nativePolicy || secret.length !== expected.length || !timingSafeEqual(secret, expected)) throw Error('Native policy channel is not owned');
        const p = rpc.params, current = getRequest();
        if (p?.op === 'catalog') {
          await nativePolicy(p);
          result = {accepted:true};
        } else {
        if (!p || !['check','start','finish','unknown'].includes(p.op) || typeof p.name !== 'string' || typeof p.callId !== 'string' || !current) throw Error('Invalid native policy request');
        const key = JSON.stringify([current.requestId,p.sessionId||session.nativeSessionId,p.callId]);
        if (p.op === 'check') {
          if (closing || current.cancelled) throw Error('Native invocation is no longer current');
          const decision = await nativePolicy({...p,requestId:current.requestId});
          result = {accepted:true,decision:decision || {kind:'allow'}};
        } else if (p.op === 'start') {
          if (closing || current.cancelled || nativeCalls.has(key)) throw Error('Native invocation is no longer current');
          await nativePolicy({...p, requestId: current.requestId});
          nativeCalls.set(key, {...p, requestId: current.requestId, state: 'started'});
          if (p.name.startsWith('mcp__hive__')) permits.set(permitKey(current.requestId, p.name.slice(11), p.args), {callId: p.callId, expires: Date.now() + 60000});
        } else {
          const call = nativeCalls.get(key);
          if (!call || call.name !== p.name || permitKey(current.requestId,p.name,call.args) !== permitKey(current.requestId,p.name,p.args)) throw Error('Native settlement does not match its invocation');
          try{await nativePolicy({...p, requestId: current.requestId});call.state=p.op==='unknown'?'unknown':p.failed?'failed':'finished';}catch(error){call.state='unknown';throw error;}
        }
        result ||= {accepted: true};
        }
      }
      else if (rpc.method === 'initialize') result = { protocolVersion: rpc.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'hivescope-scoped-tools', version: '0.1.0' } };
      else if (rpc.method === 'ping') result = {};
      else if (rpc.method === 'tools/list') result = { tools: tools.map(([name, value]) => ({ name, description: value.description, inputSchema: { type: 'object', properties: value.properties, required: value.required, additionalProperties: value.additional ?? false,...(value.oneOf?{oneOf:value.oneOf}:{}) } })) };
      else if (rpc.method === 'tools/call') {
        if (pending.has(String(rpc.id))) return reply(res, 200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32600, message: 'Request ID is already in flight' } });
        const current = getRequest();
        const definition = tools.find(([name]) => name === rpc.params?.name)?.[1];
        if (closing || !current || current.cancelled || !definition) throw Error('Tool unavailable for this activation');
        if (nativePolicy) {
          const key = permitKey(current.requestId, rpc.params.name, rpc.params.arguments ?? {}), permit = permits.get(key);
          if (!permit || permit.expires < Date.now()) throw Error('Tool has no current native execution permit');
          permits.delete(key);
        }
        const { operationId, ...args } = rpc.params.arguments ?? {};
        if (definition.required.includes('operationId') && (typeof operationId !== 'string' || !operationId || operationId.length > 90)) throw Error('Stable operationId required');
        const callId = operationId ?? 'mcp-' + randomUUID();
        const controller = new AbortController();
        res.once('close', () => { if (!res.writableEnded) controller.abort(); });
        onActivity({ kind: 'tool.started', data: { tool: definition.tool, callId }, requestId: current.requestId });
        const promise = toolHost.invoke({ ...session, callId, requestId: current.requestId, tool: definition.tool, args, signal: controller.signal });
        pending.set(String(rpc.id), { controller, promise, callId, requestId: current.requestId });
        let receipt;
        try { receipt = await promise; } finally { pending.delete(String(rpc.id)); }
        onActivity({ kind: 'tool.finished', data: { tool: definition.tool, callId, outcome: receipt.state, errorCode: receipt.resultSummary?.error?.code }, requestId: current.requestId });
        result = { content: [{ type: 'text', text: JSON.stringify(receipt.resultSummary) }], structuredContent: { receipt }, isError: receipt.state !== 'succeeded' };
      } else return reply(res, 200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Unsupported MCP method' } });
      if (!res.destroyed) reply(res, 200, { jsonrpc: '2.0', id: rpc.id, result });
    } catch(error) {
      const code=typeof error.code==='string'&&/^[A-Z_]{1,80}$/.test(error.code)?error.code:'POLICY_REJECTED';
      if (!res.destroyed) reply(res, 200, { jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32602, message: 'Scoped tool request rejected',data:{code} } });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function cancel(requestId) {
    permits.clear();
    const work = [...pending.values()].filter((entry) => !requestId || entry.requestId === requestId);
    for (const item of work) item.controller.abort();
    const native = [...nativeCalls.values()].filter(c => !c.name.startsWith('mcp__hive__') && (!requestId || c.requestId === requestId) && ['started','unknown'].includes(c.state)).map(c => nativeReceiptCallId(c.requestId,c.sessionId||session.nativeSessionId,c.callId));
    return [...native, ...(await Promise.allSettled(work.map((item) => item.promise))).flatMap((outcome, index) => outcome.status === 'fulfilled' && outcome.value.state === 'unknown' ? [outcome.value.callId] : outcome.status === 'rejected' ? [work[index].callId] : [])];
  }
  return {
    token, policyToken, url: 'http://127.0.0.1:' + server.address().port + '/mcp', cancel,
    async close() {
      closing = true;
      await cancel();
      await new Promise((done) => { server.close(done); server.closeAllConnections(); });
    },
  };
}

export function buildScopedPatch({ url, token, policyToken, permissions = false, policyPlugin, sessionRoot, toolCallTimeoutMs=45000 }) {
  return [
    ...(permissions ? [] : ['persistent-bash', 'persistent-pwsh', 'tool-fs', 'tool-working-directory', 'mcp-resources', 'session-log-deepseek', 'plugin-package-inventory-deepseek'].map((id) => ({ id, disabled: true }))),
    ...(permissions ? [{id:'tool-fs',config:{applyPatch:true}}] : []),
    { insert: [{ id: 'hivescope-scoped-tools', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'hive', transport: 'streamable-http', url, headers: { Authorization: 'Bearer ' + token }, failOnStartupError: true, toolCallTimeoutMs, startupTimeoutMs: 15000, reconnect: { enabled: false } } }] },
    ...(permissions ? [{insert: [{id: 'hivescope-native-policy', name: policyPlugin, config: {url, token, policyToken}}]}] : []),
    ...(permissions ? [{id:'session-persistence-jsonl',config:{root:sessionRoot,compression:'none'}}] : []),
  ];
}

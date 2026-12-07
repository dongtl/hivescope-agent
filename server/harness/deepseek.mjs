import {observeModelAdmissions} from './model-activity.mjs';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, rename, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { harnessPython } from '../harness.mjs';
import { decodeEnvelope, sanitizeActivity } from './protocol.mjs';
import { createMcpHost, buildScopedPatch } from './mcp.mjs';
import {saveJournal,saveJournalSync} from '../local/journal.mjs';
import { InputJournal } from './input-journal.mjs';
import { hiveApprovalRequired } from './native-policy.mjs';
import {createRequestProxy} from './request-proxy.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
export function nativeMaxTokens(config={},env=process.env){
  const raw=config.maxTokens??env.HIVE_MODEL_MAX_TOKENS;if(raw===undefined)return undefined;const value=Number(raw);
  if(!/^\d+$/.test(String(raw))||!Number.isSafeInteger(value)||value<1)throw fail('INVALID_OUTPUT_BUDGET','HIVE_MODEL_MAX_TOKENS must be a positive safe integer accepted by the configured provider');
  return value;
}
const identityKeys = ['adapter', 'agentId', 'activationId', 'scopeId', 'nativeSessionId', 'homeRef'];
const versionKeys = ['sdkVersion', 'runtimeVersion', 'profile'];
function checkId(id, limit = 90) { if (typeof id !== 'string' || !id || id.length > limit || !/^[A-Za-z0-9_-]+$/.test(id)) throw fail('INVALID_SESSION_ID', 'Invalid session identity'); }
function assertReference(expected, actual) {
  if (identityKeys.some((key) => expected[key] !== actual[key])) throw fail('SESSION_REFERENCE_MISMATCH', 'Session identity and scope cannot be changed');
  if (versionKeys.some((key) => actual[key] !== undefined && expected[key] !== undefined && expected[key] !== actual[key])) throw fail('SESSION_COMPATIBILITY_CHANGED', 'Saved session requires its verified SDK, runtime and profile');
}
function queue() {
  const values = [], readers = []; let terminal;
  return {
    put(value) { if (terminal) return; if (readers.length) readers.shift().resolve({ value, done: false }); else values.push(value); },
    finish(error) { if (terminal) return; terminal = { error }; while (readers.length) { const reader = readers.shift(); if (error) reader.reject(error); else reader.resolve({ done: true }); } },
    next() { if (values.length) return Promise.resolve({ value: values.shift(), done: false }); if (terminal) return terminal.error ? Promise.reject(terminal.error) : Promise.resolve({ done: true }); return new Promise((resolve, reject) => readers.push({ resolve, reject })); },
    [Symbol.asyncIterator]() { return this; },
  };
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Native sessions are private activation resources, not mutable caller-owned references. */
export function createDeepSeekAdapter({ config = {}, dataRoot, toolHost, permissionHost,modelHost }, { spawnProcess = spawn } = {}) {
  const root = resolve(dataRoot), slots = new Map();
  const profile = config.permissions ? 'sdk' : 'sdk-minimal';
  const canonical = value => value && typeof value === 'object' ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])) : value;
  const argumentDigest = value => createHash('sha256').update(JSON.stringify(canonical(value)) ?? 'undefined').digest('hex');
  const nativeCallKey=(sessionId,callId)=>JSON.stringify([sessionId,callId]);
  const keyOf = (id) => process.platform === 'win32' ? id.toLowerCase() : id;
  const folderOf = (ref) => join(root, ref.activationId);
  function validate(ref) {
    for (const key of ['agentId', 'activationId', 'scopeId']) checkId(ref?.[key]);
    checkId(ref.nativeSessionId, 128);
    if (ref.adapter !== 'deepseek' || ref.homeRef !== ref.activationId + '/native') throw fail('INVALID_SESSION_ID', 'Invalid native home reference');
  }
  async function storedRef(ref) {
    const saved = await readFile(join(folderOf(ref), 'session-ref.json'), 'utf8').then(JSON.parse).catch((error) => { if (error.code === 'ENOENT') return null; if (error instanceof SyntaxError) throw fail('SESSION_CORRUPT', 'Persisted session reference is unreadable'); throw error; });
    if (saved) {
      const upgraded = config.permissions && saved.profile === 'sdk' && ref.profile === 'sdk-minimal';
      if (upgraded) {
        const receipt = await readFile(join(folderOf(ref), 'profile-upgrade.json'), 'utf8').then(JSON.parse).catch(()=>null);
        if (receipt?.nativeSessionId !== ref.nativeSessionId || receipt.from !== 'sdk-minimal' || receipt.to !== 'sdk') throw fail('SESSION_COMPATIBILITY_CHANGED', 'Missing explicit profile migration receipt');
        assertReference({...saved,profile:'sdk-minimal'}, ref);
      } else assertReference(saved, ref);
    }
    return saved;
  }
  function remove(entry) { if (slots.get(entry.slot.key) === entry.slot && entry.phase === 'closed') slots.delete(entry.slot.key); }
  async function lifecycle(entry, state, confirmedNativeStop = false) {
    const file = join(folderOf(entry.identity), 'bridge-recovery.json'), temp = file + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify({ nativeSessionId: entry.identity.nativeSessionId, bridgePid: entry.proc?.pid || null, nativePid: entry.nativePid || null, state, confirmedNativeStop, requestId: entry.current?.requestId || null, inputState: entry.current ? entry.journal.get(entry.current.requestId)?.state : null, updatedAt: Date.now() }));
    await rename(temp, file);
  }
  async function inspectPersisted(ref, requestId) {
    const folder = folderOf(ref);
    const marker = await readFile(join(folder, 'bridge-recovery.json'), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw fail('RECOVERY_RECORD_CORRUPT', 'Native ownership record is unreadable'); });
    if (marker && marker.nativeSessionId !== ref.nativeSessionId) throw fail('RECOVERY_RECORD_MISMATCH', 'Native ownership record names a different session');
    let state = 'unknown', evidence = 'missing_positive_stop';
    if (marker?.state === 'stopped' && marker.confirmedNativeStop === true) { state = 'stopped'; evidence = 'owned_teardown_confirmed'; }
    else if (marker && Number.isSafeInteger(marker.bridgePid) && marker.bridgePid > 0 && Number.isSafeInteger(marker.nativePid) && marker.nativePid > 0) {
      const absent = pid => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
      if (absent(marker.bridgePid) && absent(marker.nativePid)) { state = 'stopped'; evidence = 'recorded_processes_absent'; }
      else { state = 'running'; evidence = 'recorded_process_still_present'; }
    }
    const journal = new InputJournal(join(folder, 'input-receipts.json')), receipt = requestId ? journal.get(requestId) : null;
    return { state, evidence, nativeSessionId: ref.nativeSessionId, inputState: receipt?.state || marker?.inputState || null, pendingEffects: receipt?.pendingEffects || [] };
  }
  function settlePending(entry, error) { for (const item of entry.pending.values()) { clearTimeout(item.timer); item.reject(error); } entry.pending.clear(); }
  async function contextFor(entry) {
    const context = await permissionHost?.context?.({...(entry.session||entry.identity),...(entry.current?{requestId:entry.current.requestId}:{})}) || {preset: entry.permission?.preset || 'workspace-write', revision: 0};
    if (typeof context.preset!=='string' || entry.catalog&&!entry.catalog.options.some(o=>o.value===context.preset) || !Number.isSafeInteger(context.revision)) throw fail('PERMISSION_CONTEXT_INVALID', 'The native permission context is unavailable');
    return context;
  }
  function approvalWait(entry, delta) {
    entry.approvalWaiters = Math.max(0, (entry.approvalWaiters || 0) + delta);
    for (const op of entry.pending.values()) if (op.payload.op === 'input'&&op.remaining!==null) {
      if (delta > 0 && !op.paused) { op.remaining = Math.max(1, op.remaining - (Date.now()-op.startedAt)); clearTimeout(op.timer); op.paused = true; }
      else if (!entry.approvalWaiters && op.paused) { op.paused = false; op.startTimer(); }
    }
  }
  async function nativePolicy(entry, call) {
    if (call.op === 'catalog') {
      const catalog = call.catalog;
      if (!Array.isArray(catalog?.options) || !catalog.options.length || catalog.options.length > 100 || catalog.options.some(o=>typeof o.value !== 'string'||!/^[a-z0-9_-]{1,80}$/i.test(o.value)||o.value==='custom')) throw fail('INVALID_PERMISSION_CATALOG','The runtime permission catalog is malformed');
      entry.catalog = structuredClone(catalog);
      await permissionHost?.catalog?.(entry.session || entry.identity,entry.catalog);
      return;
    }
    const current = entry.current;
    if (!current || call.requestId !== current.requestId) throw fail('SCOPE_DENIED', 'Native call does not own this input');
    if (call.op === 'start' || call.op === 'check') {
      const context = await contextFor(entry);
      if (current.cancelled || context.revision !== current.permissionContext.revision || context.preset !== current.permissionContext.preset) throw fail('PERMISSION_CHANGED', 'Permission changed before native dispatch');
      const {resourceDigest,...decision} = await permissionHost?.authorize?.({...context, ...entry.identity, requestId:current.requestId}, call) || {kind:'allow'};
      const latest=await contextFor(entry);if(current!==entry.current||current.cancelled||latest.revision!==current.permissionContext.revision||latest.preset!==current.permissionContext.preset)throw fail('PERMISSION_CHANGED','Permission changed during native authorization');
      const callKey=nativeCallKey(call.sessionId||entry.identity.nativeSessionId,call.callId);
      if (call.op === 'check') {current.nativeCalls.set(callKey,{name:call.name,args:call.args,cwd:call.cwd,resourceDigest});return {...decision,preset:context.preset,writableRoots:context.nativeWritableRoots||[]};}
      if (decision.kind === 'deny') throw fail('SCOPE_DENIED',decision.reason || 'The native call is outside this task authority');
      const grant=current.approvalGrants.get(callKey);
      if(grant&&(grant.digest!==argumentDigest(call.args)||grant.cwd!==call.cwd||grant.resourceDigest!==resourceDigest)||!grant&&(decision.kind==='ask'||hiveApprovalRequired(call.name,context.preset)))throw fail('APPROVAL_REQUIRED','This tool input, working directory or physical target has no matching one-operation approval');
      if(grant)current.approvalGrants.delete(callKey);
    }
    await permissionHost?.nativeEffect?.({...current.permissionContext,...entry.identity,requestId:current.requestId}, call);
    if (!call.name?.startsWith('mcp__hive__') && ['start','finish','unknown'].includes(call.op)) {
      const callId = 'native-' + createHash('sha256').update(nativeCallKey(call.sessionId || entry.identity.nativeSessionId, call.callId)).digest('hex').slice(0,32);
      emit(entry, call.op === 'start' ? 'tool.started' : 'tool.finished', {callId,tool:call.name,...(call.op === 'unknown' ? {outcome:'unknown'} : {})}, current.requestId);
    }
  }
  async function nativeApproval(entry, packet) {
    const p = {...packet.payload}, current = entry.current, controller = new AbortController();let context;
    if (!current || p.requestId !== current.requestId || p.rootSessionId !== entry.identity.nativeSessionId || typeof p.approvalId !== 'string' || typeof p.toolName !== 'string' || typeof p.sessionId !== 'string') return;
    current.approvals.set(p.approvalId, controller); approvalWait(entry, 1);
    try {
      const checked=current.nativeCalls.get(nativeCallKey(p.sessionId,p.callId));
      if(checked){if(checked.name!==p.toolName||'arguments'in p&&argumentDigest(p.arguments)!==argumentDigest(checked.args)||p.cwd!==undefined&&p.cwd!==checked.cwd)throw fail('APPROVAL_CALL_MISMATCH','Approval details differ from the immutable tool input');p.arguments=checked.args;p.cwd=checked.cwd;}
      if(p.callId&&(!checked||!('arguments'in p)))throw fail('APPROVAL_DETAILS_UNAVAILABLE','No verified original arguments are available for this approval');
      context = await contextFor(entry);
      if (context.revision !== current.permissionContext.revision || current.cancelled) throw fail('PERMISSION_CHANGED', 'Approval is stale');
      const decision = await permissionHost?.request?.({...context,...entry.identity,requestId:current.requestId}, p, {signal:controller.signal}) || {outcome:'rejected'};
      const latest=await contextFor(entry);
      const outcome = !current.cancelled && !controller.signal.aborted && latest.revision===current.permissionContext.revision && ['allowed-once','rejected','cancelled'].includes(decision.outcome) ? decision.outcome : 'cancelled';
      if (outcome === 'allowed-once' && p.callId) current.approvalGrants.set(nativeCallKey(p.sessionId,p.callId), {digest:argumentDigest(p.arguments),cwd:p.cwd,resourceDigest:checked.resourceDigest});
      const receipt = await entry.rpc({op:'approval',approvalId:p.approvalId,requestId:p.requestId,outcome});
      if(receipt.approvalId!==p.approvalId||receipt.outcome!==outcome||receipt.delivered!==true)throw fail('APPROVAL_DELIVERY_UNKNOWN','The native decision receipt does not match this request');
      await permissionHost?.delivered?.(context, p.approvalId, receipt);
    } catch {
      current.approvalGrants.delete(nativeCallKey(p.sessionId,p.callId));
      if(context)await Promise.resolve().then(()=>permissionHost?.delivered?.(context,p.approvalId,{delivered:false})).catch(()=>{});
      await entry.rpc({op:'approval',approvalId:p.approvalId,requestId:p.requestId,outcome:'cancelled'},5000).catch(()=>{});
    } finally {
      current.approvals.delete(p.approvalId); approvalWait(entry, -1);
    }
  }
  async function nativeQuestion(entry,packet){
    const p=packet.payload,current=entry.current,controller=new AbortController();let context;
    if(!current||p.requestId!==current.requestId||p.rootSessionId!==entry.identity.nativeSessionId||typeof p.questionId!=='string'||!Array.isArray(p.questions))return;
    current.approvals.set(p.questionId,controller);approvalWait(entry,1);
    try{
      context=await contextFor(entry);
      if(context.revision!==current.permissionContext.revision||current.cancelled)throw fail('PERMISSION_CHANGED','Question is stale');
      let answer=await permissionHost?.question?.({...context,...entry.identity,requestId:current.requestId},p,{signal:controller.signal})||{cancelled:true};
      const latest=await contextFor(entry);
      if(current.cancelled||controller.signal.aborted||latest.revision!==current.permissionContext.revision||answer.outcome==='cancelled')answer={cancelled:true};
      const receipt=await entry.rpc({op:'question',questionId:p.questionId,requestId:p.requestId,...answer});
      if(receipt.questionId!==p.questionId||receipt.delivered!==true)throw fail('QUESTION_DELIVERY_UNKNOWN','The native answer receipt does not match this request');
      await permissionHost?.delivered?.(context,p.questionId,receipt);
    }catch{if(context)await Promise.resolve().then(()=>permissionHost?.delivered?.(context,p.questionId,{delivered:false})).catch(()=>{});await entry.rpc({op:'question',questionId:p.questionId,requestId:p.requestId,cancelled:true},5000).catch(()=>{});}
    finally{current.approvals.delete(p.questionId);approvalWait(entry,-1);}
  }
  async function processExited(entry, ms = 3000) {
    if (entry.exitedFlag) return true;
    let timer;
    try { return await Promise.race([entry.exited.then(() => true), new Promise((done) => { timer = setTimeout(() => done(false), ms); })]); }
    finally { clearTimeout(timer); }
  }
  async function nativeStopped(entry) {
    if (!entry.nativePid) return Boolean(entry.closeAcknowledged && entry.exitedFlag);
    if (entry.nativePid === entry.proc.pid) return entry.exitedFlag;
    for (let i = 0; i < 100; i++) {
      try { process.kill(entry.nativePid, 0); }
      catch (error) { return error.code === 'ESRCH'; }
      await sleep(20);
    }
    return false;
  }
  function emit(entry, kind, data, requestId = entry.current?.requestId) {
    if (!entry.current || entry.current.requestId !== requestId) return;
    const event = sanitizeActivity({ requestId, sessionId: entry.identity.nativeSessionId, localSeq: ++entry.seq, at: Date.now(), kind, data });
    if (event) entry.current.queue.put(event);
  }
  async function cleanup(entry, unexpected = false) {
    const effects = await entry.mcp.cancel();
    entry.expectedExit = true;
    if (!entry.exitedFlag) {
      if (!unexpected && !entry.transportBroken) { try { const stopped = await entry.rpc({ op: 'close' }, 20000); entry.closeAcknowledged = stopped.confirmedNativeStop === true; if (Number.isSafeInteger(stopped.nativePid) && stopped.nativePid > 0) entry.nativePid = stopped.nativePid; } catch { unexpected = true; } }
      entry.proc.stdin.end();
      if (!await processExited(entry)) { entry.proc.kill(); await processExited(entry); unexpected = true; }
    }
    await entry.mcp.close();
    await entry.modelProxy?.close();
    const confirmed = entry.exitedFlag && await nativeStopped(entry);
    if(confirmed&&entry.lastPermissionContext)await permissionHost?.stopped?.({...entry.lastPermissionContext,...entry.identity});
    await lifecycle(entry, confirmed ? 'stopped' : 'unknown', confirmed);
    entry.phase = confirmed ? 'closed' : 'quarantined';
    remove(entry);
    return { effects, confirmed, unexpected };
  }
  async function reconcileClosed(entry) {
    if (entry?.phase !== 'quarantined' || !entry.exitedFlag || !await nativeStopped(entry)) return false;
    await lifecycle(entry, 'stopped', true); entry.phase = 'closed'; remove(entry); return true;
  }
  function transportFailure(entry, error) {
    if (entry.expectedExit || entry.failure) return;
    entry.failure = error; entry.transportBroken = true; entry.phase = 'closing';
    if (entry.current) {entry.current.cancelled = true;entry.current.preparation?.abort(error);}
    settlePending(entry, error);
    entry.disposal = cleanup(entry, true).then((result) => {
      if (entry.current) entry.journal.finish(entry.current.requestId, 'unknown', result.effects);
      Object.assign(error, { pendingEffects: result.effects, nativeStopConfirmed: result.confirmed, requiresReconciliation: true });
      entry.current?.queue.finish(error);
      return result;
    }).catch((cause) => { entry.phase = 'quarantined'; entry.current?.queue.finish(error); return { confirmed: false, effects: ['cleanup-unconfirmed'], error: cause.code }; });
  }
  function wire(entry, proc) {
    entry.proc = proc;
    entry.exited = new Promise((done) => proc.once('close', () => { entry.exitedFlag = true; done(); }));
    let partial = '';
    proc.once('error', () => transportFailure(entry, fail('BRIDGE_CLOSED', 'Native bridge could not run')));
    proc.once('close', () => {
      const error = fail(partial ? 'INVALID_ENVELOPE' : 'BRIDGE_CLOSED', partial ? 'Native bridge ended with an incomplete packet' : 'Native bridge ended without a terminal receipt');
      if (!entry.expectedExit) transportFailure(entry, error); else settlePending(entry, error);
    });
    proc.stdin.on('error', () => { if (!entry.expectedExit) transportFailure(entry, fail('BRIDGE_CLOSED', 'Native bridge input closed')); });
    proc.stderr.resume();
    proc.stdout.setEncoding('utf8').on('data', (chunk) => {
      partial += chunk;
      try {
        let newline;
        while ((newline = partial.indexOf('\n')) >= 0) {
          const packet = decodeEnvelope(partial.slice(0, newline)); partial = partial.slice(newline + 1);
          if (packet.type === 'approval_request') { void nativeApproval(entry, packet); continue; }
          if (packet.type === 'question_request') { void nativeQuestion(entry,packet); continue; }
          if (packet.type === 'approval_closed') { entry.current?.approvals?.get(packet.payload.approvalId)?.abort(); continue; }
          if (packet.type === 'question_closed') { entry.current?.approvals?.get(packet.payload.questionId)?.abort(); continue; }
          if (packet.type === 'activity') {
            const activity = sanitizeActivity(packet.payload);
            if (activity && activity.sessionId === entry.identity.nativeSessionId) emit(entry, activity.kind, activity.data, activity.requestId);
            continue;
          }
          const operation = entry.pending.get(packet.id); if (!operation) continue;
          entry.pending.delete(packet.id); clearTimeout(operation.timer);
          if (packet.type === 'error') { if (Number.isSafeInteger(packet.payload.nativePid) && packet.payload.nativePid > 0) entry.nativePid = packet.payload.nativePid; const error = fail(packet.payload.code ?? 'NATIVE_ERROR', packet.payload.message ?? 'Native operation failed'); for(const key of ['finishReason','errorType','nativeKind'])if(typeof packet.payload[key] === 'string' && /^[a-z][a-z0-9_.:\/-]{0,63}$/i.test(packet.payload[key]))error[key]=packet.payload[key]; operation.reject(error); }
          else if (packet.type === 'response') operation.resolve(packet.payload);
          else throw Error('Unexpected native packet');
        }
        if (Buffer.byteLength(partial) > 1048576) throw Error('Oversized native packet');
      } catch { transportFailure(entry, fail('INVALID_ENVELOPE', 'Native protocol packet was rejected')); }
    });
    entry.rpc = (payload, timeout = 30000) => new Promise((resolve, reject) => {
      if (entry.transportBroken || entry.exitedFlag) return reject(fail('BRIDGE_CLOSED', 'Native bridge is unavailable'));
      const id = randomUUID(), packet = JSON.stringify({ v: 1, id, type: 'request', payload }) + '\n';
      if (Buffer.byteLength(packet) > 1048576) return reject(fail('PACKET_TOO_LARGE', 'Native input exceeds the bridge limit'));
      const operation = {resolve,reject,payload,remaining:timeout,startedAt:Date.now(),paused:false,timer:null,startTimer(){this.startedAt=Date.now();this.timer=setTimeout(()=>{entry.pending.delete(id);reject(fail('NATIVE_TIMEOUT','Native operation timed out; its effects require reconciliation'));},this.remaining);}};
      if(timeout!==null)operation.startTimer(); entry.pending.set(id, operation); proc.stdin.write(packet);
    });
  }
  async function initialize(slot, supplied, mode) {
    const folder = folderOf(slot.identity);
    const saved = await storedRef(supplied);
    if (!saved && mode === 'resume') throw fail('SESSION_MISSING', 'No persisted native session reference');
    if (saved) mode = 'resume';
    if (saved && (await inspectPersisted(saved)).state !== 'stopped') throw fail('RECONCILE_REQUIRED', 'Original native execution has not been confirmed stopped');
    await mkdir(join(folder, 'workspace'), { recursive: true });
    const entry = { slot, identity: slot.identity, session: null, phase: 'opening', seq: 0, pending: new Map(), current: null, journal: new InputJournal(join(folder, 'input-receipts.json')) };
    slot.entry = entry;
    try {
      // A prepared activation has no admitted input or native history to resume.
      // Preserve its identity and use the official start API only with durable proof.
      const admissionFile=join(folder,'activation-admission.json');
      const admission=await readFile(admissionFile,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      const nativeFiles=await readdir(join(folder,'native'),{recursive:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
      const hasHistory=nativeFiles.some(path=>/session\.v4\.jsonl(?:\.zstd)?$/.test(path)),prepared=admission?.schemaVersion===1&&admission.nativeSessionId===entry.identity.nativeSessionId&&admission.state==='prepared';
      if(!saved){
        if(entry.journal.values.size||hasHistory||admission&&!prepared)throw fail('SESSION_CORRUPT','A missing reference cannot discard existing native input evidence');
        if(!admission)await saveJournal(admissionFile,{schemaVersion:1,nativeSessionId:entry.identity.nativeSessionId,state:'prepared'});
      }
      if(saved&&!entry.journal.values.size&&prepared&&!hasHistory)mode='open';
      entry.mcp = await createMcpHost({ toolHost, session: entry.identity, getRequest: () => ['running','closing'].includes(entry.phase) ? entry.current : null, onActivity: (event) => emit(entry, event.kind, event.data, event.requestId), ...(config.permissions?{nativePolicy:call=>nativePolicy(entry,call)}:{}) });
      if(config.permissions){const observation=observeModelAdmissions(modelHost?.acquire,{queued:e=>emit(entry,'model.queued',{callId:e.id},e.requestId),cancelled:e=>emit(entry,'model.finished',{callId:e.id,outcome:'cancelled'},e.requestId)});entry.modelProxy=await createRequestProxy({upstreamBaseURL:config.baseUrl||process.env.DEEPSEEK_BASE_URL||'https://api.deepseek.com/anthropic',apiKey:config.apiKey||process.env.DEEPSEEK_API_KEY,getRequest:()=>entry.phase==='running'?entry.current:null,acquire:observation.acquire,onStart:e=>{observation.started(e);emit(entry,'model.started',{callId:e.id},e.requestId);},onFinish:e=>emit(entry,'model.finished',{callId:e.id,outcome:String(e.status),durationMs:e.durationMs},e.requestId)});}
      const patch = join(folder, 'scoped.patch.json'); await writeFile(patch, JSON.stringify(buildScopedPatch({...entry.mcp,permissions:config.permissions,policyPlugin:fileURLToPath(new URL('./native-policy.mjs',import.meta.url)),sessionRoot:join(folder,'native','sessions'),toolCallTimeoutMs:(config.fileIOTimeoutMs??600000)+50000})), 'utf8');
      const options = { cwd: join(folder, 'workspace'), dsh_home: join(folder, 'native'), profile, ...(config.permissions?{approval_requests:true}:{}), patches: [patch], provider: 'deepseek-official', model: config.model ?? process.env.HIVE_MODEL ?? 'deepseek-v4-flash', ...(nativeMaxTokens(config)!==undefined?{max_tokens:nativeMaxTokens(config)}:{}), initialize_timeout_seconds: 25, shutdown_timeout_seconds: 15, ...(entry.modelProxy?{base_url:entry.modelProxy.url,api_key:entry.modelProxy.token}:{...(config.baseUrl?{base_url:config.baseUrl}:{}),...(config.apiKey?{api_key:config.apiKey}:{})}), ...(process.platform === 'win32' ? { runtime_cwd: 'C:/' } : {}) };
      wire(entry, spawnProcess(config.python ?? harnessPython(), ['-B', fileURLToPath(new URL('./session_bridge.py', import.meta.url))], { cwd: folder, windowsHide: true, env: { ...process.env, PYTHONUTF8: '1',...(entry.modelProxy?{DEEPSEEK_API_KEY:entry.modelProxy.token,DEEPSEEK_BASE_URL:entry.modelProxy.url}:{}) }, stdio: ['pipe', 'pipe', 'pipe'] }));
      await lifecycle(entry, 'opening');
      const opened = await entry.rpc({ op: mode, nativeSessionId: entry.identity.nativeSessionId, options, recoveryFile: join(folder, 'bridge-recovery.json') });
      if (Number.isSafeInteger(opened.nativePid) && opened.nativePid > 0) entry.nativePid = opened.nativePid;
      await lifecycle(entry, 'running');
      if (opened.nativeSessionId !== entry.identity.nativeSessionId) throw fail('SESSION_ID_MISMATCH', 'Native handshake returned a different session');
      const upgrading = config.permissions && saved?.profile === 'sdk-minimal' && opened.profile === 'sdk';
      if (opened.profile !== profile || typeof opened.sdkVersion !== 'string' || !opened.sdkVersion || opened.sdkVersion !== opened.runtimeVersion || saved && versionKeys.some((key) => saved[key] !== opened[key] && !(key === 'profile' && upgrading))) throw fail('SESSION_COMPATIBILITY_CHANGED', 'Native restore does not match its saved SDK, runtime or profile');
      entry.session = Object.freeze({ ...entry.identity, ...Object.fromEntries(versionKeys.map((key) => [key, opened[key]])) });
      if (upgrading) await writeFile(join(folder,'profile-upgrade.json'),JSON.stringify({from:'sdk-minimal',to:'sdk',nativeSessionId:entry.identity.nativeSessionId,at:Date.now()}),'utf8');
      const temp = join(folder, 'session-ref.' + randomUUID() + '.tmp');
      await writeFile(temp, JSON.stringify(entry.session, null, 2), 'utf8'); await rename(temp, join(folder, 'session-ref.json'));
      entry.phase = 'idle'; return entry;
    } catch (error) {
      let result;
      try {
        if (entry.disposal) result = await entry.disposal;
        else if (entry.proc) { entry.phase = 'closing'; entry.disposal = cleanup(entry); result = await entry.disposal; }
        else if (entry.mcp) {await entry.mcp.close();await entry.modelProxy?.close();}
      } catch { result = { confirmed: false, effects: ['cleanup-unconfirmed'] }; entry.phase = 'quarantined'; }
      if (result && !result.confirmed) Object.assign(error, { startupCode: error.code, code: 'RECONCILE_REQUIRED', nativeStopConfirmed: false, requiresReconciliation: true, pendingEffects: result.effects });
      throw error;
    }
  }
  function connect(ref, mode) {
    validate(ref);
    const key = keyOf(ref.activationId), existing = slots.get(key);
    if (existing) {
      assertReference(existing.identity, ref);
      return existing.ready.then((entry) => { assertReference(entry.session, ref); if (entry.phase === 'closing') throw fail('SESSION_CLOSING', 'Activation is closing'); if (entry.phase === 'quarantined') throw fail('RECONCILE_REQUIRED', 'Native stop is not confirmed'); return entry; });
    }
    const identity = Object.freeze(Object.fromEntries(identityKeys.map((key) => [key, ref[key]])));
    const slot = { key, identity, entry: null, ready: null };
    slots.set(key, slot);
    slot.ready = initialize(slot, structuredClone(ref), mode).catch((error) => { if (slots.get(key) === slot && slot.entry?.phase !== 'quarantined') slots.delete(key); throw error; });
    return slot.ready;
  }
  async function cancelEntry(entry, requestId) {
    if (entry.control) {
      if (entry.control.requestId !== requestId) throw fail('INVALID_REQUEST', 'Cancellation targets another input');
      return entry.control.promise;
    }
    if (!entry.current || entry.current.requestId !== requestId) { if (entry.current) throw fail('INVALID_REQUEST', 'Cancellation targets another input'); return { state: 'already_idle', pendingEffects: [] }; }
    entry.current.cancelled = true; entry.current.preparation?.abort(fail('INTERRUPTED','Input was interrupted')); entry.phase = 'closing';
    const control = { requestId, promise: null }; entry.control = control;
    control.promise = (async () => {
      const effectsPromise = entry.mcp.cancel(requestId);
      let state;
      try { state = (await entry.rpc({ op: 'cancel', requestId }, 20000)).state; } catch { state = 'unknown'; }
      const effects = await effectsPromise;
      entry.disposal ??= cleanup(entry);
      const result = await entry.disposal;
      if (!result.confirmed) state = 'unknown';
      const pendingEffects = [...new Set([...effects, ...result.effects])];
      entry.journal.finish(requestId, state === 'unknown' ? 'unknown' : 'interrupted', pendingEffects);
      return { state, pendingEffects };
    })();
    return control.promise;
  }
  function assertInputOwner(entry,current){
    if(current.preparation.signal.aborted)throw current.preparation.signal.reason;
    if(entry.failure)throw entry.failure;
    if(current.cancelled||current.signal?.aborted)throw fail('INTERRUPTED','Input was cancelled before dispatch');
    if(entry.current!==current||!['preparing','running'].includes(entry.phase))throw fail('SESSION_CLOSING','Activation is no longer available');
  }
  async function preparing(entry,current,operation){
    assertInputOwner(entry,current);
    let listener;
    const stopped=new Promise((_,reject)=>{listener=()=>reject(current.preparation.signal.reason);current.preparation.signal.addEventListener('abort',listener,{once:true});});
    try{const result=await Promise.race([Promise.resolve().then(()=>{assertInputOwner(entry,current);return operation();}),stopped]);assertInputOwner(entry,current);return result;}
    finally{current.preparation.signal.removeEventListener('abort',listener);}
  }
  function inputOwner(entry,requestId,signal){
    if(entry.phase==='closing'||entry.control)throw fail('SESSION_CLOSING','Previous input is still closing');
    if(entry.phase!=='idle'||entry.current)throw fail('SESSION_BUSY','Activation already owns an input');
    if(signal?.aborted)throw fail('INTERRUPTED','Input was cancelled before admission');
    const current={requestId,queue:queue(),cancelled:false,done:false,issued:false,signal,preparation:new AbortController(),approvals:new Map(),approvalGrants:new Map(),nativeCalls:new Map()};
    entry.current=current;entry.phase='preparing';return current;
  }
  async function configureOwnedPermissions(entry,current,{preset,workingDirectory}){
    if(!entry.catalog?.options.some(o=>o.value===preset))throw fail('INVALID_PERMISSION','The selected preset is not advertised by the native runtime');
    let receipt;
    try{receipt=await preparing(entry,current,()=>entry.rpc({op:'permissions',preset,...(workingDirectory?{workingDirectory}:{})}));}
    catch(error){current.permissionFailed=true;throw error;}
    if(receipt.verified!==true||receipt.preset!==preset){current.permissionFailed=true;throw fail('PERMISSION_NOT_CONFIRMED','The official runtime did not confirm this preset');}
    entry.permission=receipt;
    return {...receipt,catalog:structuredClone(entry.catalog),nativeSessionId:entry.identity.nativeSessionId,profile};
  }
  async function releaseInputOwner(entry,current){
    for(const controller of current.approvals.values())controller.abort();
    if(!current.done&&!entry.control&&!entry.disposal&&(current.issued||current.permissionFailed))await cancelEntry(entry,current.requestId);
    if(entry.control)await entry.control.promise;
    if(entry.disposal)await entry.disposal;
    if(entry.current===current&&entry.phase!=='quarantined'){entry.current=null;if(['running','preparing'].includes(entry.phase))entry.phase='idle';}
  }
  const adapter = {
    supportsApprovals: Boolean(config.permissions),
    managesModelRequests:Boolean(config.permissions&&modelHost?.acquire),
    async configurePermissions({session,preset,workingDirectory}) {
      if (!config.permissions) throw fail('PERMISSIONS_NOT_CONNECTED','Native permissions require the official SDK profile');
      const entry=await connect(session,'resume'),current=inputOwner(entry,null);
      try{const receipt=await configureOwnedPermissions(entry,current,{preset,workingDirectory});current.done=true;return receipt;}
      finally{await releaseInputOwner(entry,current);}
    },
    async inspectSession(session, { requestId } = {}) {
      validate(session); await storedRef(session);
      const slot = slots.get(keyOf(session.activationId));
      if (slot?.entry && !['closed', 'quarantined'].includes(slot.entry.phase)) { assertReference(slot.identity, session); return { state: 'running', evidence: 'owned_live_activation', nativeSessionId: session.nativeSessionId, inputState: slot.entry.current?.requestId ? slot.entry.journal.get(slot.entry.current.requestId)?.state||null : null, pendingEffects: [] }; }
      return inspectPersisted(session, requestId);
    },
    async openSession({ agentId, activationId, scopeId }) {
      for (const id of [agentId, activationId, scopeId]) checkId(id);
      const entry = await connect({ adapter: 'deepseek', agentId, activationId, scopeId, nativeSessionId: 'hive-' + activationId, homeRef: activationId + '/native' }, 'open');
      return structuredClone(entry.session);
    },
    async *sendInput({ session, requestId, input, signal }) {
      checkId(requestId);
      const entry = await connect(session, 'resume');
      const current=inputOwner(entry,requestId,signal);
      const abort=()=>{void cancelEntry(entry,requestId).catch(()=>{});};
      signal?.addEventListener('abort',abort,{once:true});
      try{
        const permissionContext=config.permissions?await preparing(entry,current,()=>contextFor(entry)):null;
        current.permissionContext=permissionContext;
        if(permissionContext){
          entry.lastPermissionContext=permissionContext;
          const receipt=await configureOwnedPermissions(entry,current,{preset:permissionContext.preset,workingDirectory:permissionContext.workingDirectory});
          await preparing(entry,current,()=>permissionHost?.applied?.({...permissionContext,...entry.identity},receipt));
        }
        assertInputOwner(entry,current);
        saveJournalSync(join(folderOf(entry.identity),'activation-admission.json'),{schemaVersion:1,nativeSessionId:entry.identity.nativeSessionId,state:'input_admitted',requestId});
        assertInputOwner(entry,current);
        entry.journal.claim(requestId,input);current.issued=true;entry.phase='running';
        if(!entry.modelProxy)emit(entry,'model.started',{});
        void entry.rpc({op:'input',input,requestId},config.turnTimeoutMs??null).then(async result=>{
          await entry.modelProxy?.whenIdle(requestId);
          if(current.cancelled)throw fail('INTERRUPTED','Input was interrupted');
          entry.journal.finish(requestId,'completed');current.done=true;
          if(!entry.modelProxy)emit(entry,'model.finished',{});emit(entry,'message.completed',{text:result.text});current.queue.finish();
        }).catch(async error=>{
          try{if(entry.disposal)await entry.disposal;else if(entry.control)await entry.control.promise;else await cancelEntry(entry,requestId);}catch{entry.phase='quarantined';}
          current.done=true;current.queue.finish(error);
        });
        for await(const event of current.queue)yield event;
      }finally{
        signal?.removeEventListener('abort',abort);
        await releaseInputOwner(entry,current);
      }
    },
    async cancel({ session, requestId }) {
      validate(session); checkId(requestId);
      const slot = slots.get(keyOf(session.activationId));
      if (slot) { assertReference(slot.identity, session); const entry = await slot.ready; assertReference(entry.session, session); if (entry.failure) { await entry.disposal; return { state: 'unknown', pendingEffects: entry.failure.pendingEffects ?? [] }; } return cancelEntry(entry, requestId); }
      const saved = await storedRef(session);
      if (saved) { const receipt = new InputJournal(join(folderOf(session), 'input-receipts.json')).get(requestId); if (receipt && ['issued', 'unknown'].includes(receipt.state)) return { state: 'unknown', pendingEffects: receipt.pendingEffects ?? [] }; }
      return { state: 'already_idle', pendingEffects: [] };
    },
    async checkpoint(session) { await adapter.closeSession(session); return structuredClone(session); },
    async resume(session) {
      validate(session);
      const slot = slots.get(keyOf(session.activationId));
      if (slot) {
        assertReference(slot.identity, session); const entry = await slot.ready.catch(async error => { if (await reconcileClosed(slot.entry)) return slot.entry; throw error; });
        if (entry.disposal) await entry.disposal;
        if (entry.phase === 'quarantined') { if (!await nativeStopped(entry)) throw fail('RECONCILE_REQUIRED', 'Original native process has not stopped'); entry.phase = 'closed'; remove(entry); }
      }
      return structuredClone((await connect(session, 'resume')).session);
    },
    async closeSession(session) {
      validate(session); const slot = slots.get(keyOf(session.activationId)); if (!slot) return;
      assertReference(slot.identity, session); const entry = await slot.ready.catch(async error => { if (await reconcileClosed(slot.entry)) return slot.entry; throw error; });
      if (entry.phase === 'closed') return;
      assertReference(entry.session || entry.identity, session);
      if (entry.current && !entry.current.done) await cancelEntry(entry, entry.current.requestId);
      if (!entry.disposal) { entry.phase = 'closing'; entry.disposal = cleanup(entry); }
      const result = await entry.disposal;
      if (!result.confirmed && !await reconcileClosed(entry)) throw fail('RECONCILE_REQUIRED', 'Native close is not confirmed');
    },
    async close() { const results = await Promise.allSettled([...slots.values()].map(async (slot) => { await adapter.closeSession(slot.entry?.session || slot.identity); })); const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason); if (errors.length) throw new AggregateError(errors, 'Native resources require reconciliation'); },
  };
  return adapter;
}

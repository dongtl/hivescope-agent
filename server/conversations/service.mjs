import {createWorkCatalog,workProgressRecord,workCatalogInstructions} from './work-catalog.mjs';
import {normalizeWorkIntent,assertRoutingTool,routingNativeDecision,resolveWorkRouting,assignWorkRouting,requestedWorkRegistered,workNotRegisteredText,routingInstructions} from './routing.mjs';
import {harnessBoundary} from '../harness/configuration.mjs';
import {VerifierRegistry} from '../verifiers/registry.mjs';
import {normalizeBuiltinAcceptance} from './acceptance.mjs';
import {optionalLocale,replyLanguageHint} from '../i18n.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { digest, fail, stream } from '../core/contracts.mjs';
import { ConversationPersistence, clientIdentity, id } from './persistence.mjs';
import { AttachmentService } from './attachments.mjs';
import { createDeepSeekAdapter } from '../harness/deepseek.mjs';
import { createToolHost } from '../tools/host.mjs';
import { gateToolHost } from '../core/resources.mjs';
import { artifactPath } from '../artifacts/store.mjs';
import { revisionTaskIds } from '../core/control.mjs';
import { sameRef, validateRefs } from '../core/scopes.mjs';
import {conversationContext,conversationRecordReader,conversationRecordPath,contextInstructions,acknowledgeContext,queueVisibleCorrection} from './context.mjs';
import {materialReader,fileInstructions} from '../files/sources.mjs';
import {LocalWorkspaces} from '../local/service.mjs';
import {humanPathGrants} from '../local/paths.mjs';
import {projectContextPath,contextPreview} from '../projects/contexts.mjs';
import {ConversationPermissions} from '../permissions/service.mjs';
import {authorizeNativeScope} from '../permissions/native-scope.mjs';
import {observeActivity} from '../../shared/work-activity.mjs';
import {conversationActivity} from './activity.mjs';
import {reconcileWorkDeliveries} from './deliveries.mjs';
import {registeredMessageHandoff,registeredWorkText} from './work-handoff.mjs';
import {verifiedWorkContext} from './work-context.mjs';
export const mainTools = ['local.open','document.read','file.read', 'file.list','file.write','terminal.run', 'hive.startExecution','hive.startDiscussion','hive.proposeDecision', 'hive.control', 'hive.revise', 'hive.askHuman', 'hive.progress'];
const system = scopeId => ({ kind: 'system', id: 'conversation-main', scopeId });
const safeText = (text, max = 16000) => { if (typeof text !== 'string' || text.length > max) fail('INVALID_COMMAND', '消息长度或格式无效'); return text; };
const requestText=m=>m.text==='已添加资料，请先了解。'&&digest({text:'',attachmentIds:m.attachmentIds||[],executionId:m.executionId||null,newWork:m.newWork===true})===m.requestDigest?'':m.text;
export class ConversationService {
  constructor({ runtime, models, gates, dataDir, adapterFactory, capability, attachmentOptions = {}, config = {}, verifiers,blobs,filePolicy,fileTransfers }) {
    this.runtime = runtime; this.repository = runtime.repository; this.models = models; this.gates = gates; this.dataDir = dataDir; this.verifiers = verifiers;
    this.persistence = new ConversationPersistence(this.repository); this.attachments = new AttachmentService({ persistence: this.persistence, dataDir, ...attachmentOptions,blobs,policy:filePolicy,transfers:fileTransfers });
    this.local=new LocalWorkspaces({dataDir,blobs:this.attachments.blobs,persistence:this.persistence,attachments:this.attachments});
    config={permissions:true,...config,fileIOTimeoutMs:this.attachments.policy.policy.operationTimeoutMs};this.turnTimeoutMs=config.turnTimeoutMs??180000;
    this.harnessBoundary=harnessBoundary({dataDir,config,permissions:{mode:'conversation'},capability});config=this.harnessBoundary.config;
    this.capability = this.harnessBoundary.capability; this.tails = new Map(); this.active = new Map(); this.quarantined = new Map(); this.grants = new Map(); this.closed = false;
    const receipts = {
      get: async key => { const [scopeId] = JSON.parse(key), c = this.repository.list('conversation').find(c => c.scopeId === scopeId); return c ? this.repository.entity(stream('conversation', c.id), 'conversationToolReceipt', digest(key))?.receipt : undefined; },
      set: async (key, receipt) => { const [scopeId] = JSON.parse(key), c = this.repository.list('conversation').find(c => c.scopeId === scopeId); if (!c) fail('SCOPE_DENIED'); this.persistence.mutate(c.id, 'conversation.tool_receipt', (s, emit) => { const record = s.toolReceipts.find(r => r.id === digest(key)); if (record) record.receipt = receipt; else s.toolReceipts.push({ id: digest(key), receipt }); emit('conversation.tool_receipt', { messageId: this.active.get(c.id)?.messageId, tool: receipt.tool, state: receipt.state, callId: receipt.callId }); }); },
    };
    const scopeRepository = { get: async (scopeId, context = {}) => {
      const item = this.grants.get(scopeId);
      if (!item || item.activationId !== context.activationId || this.closed || (context.requestId && item.attemptId !== context.requestId)) return undefined;
      const permission=this.permissions.assertReady(item.conversationId);if(item.permissionRevision!==permission.revision)fail('PERMISSION_CHANGED');
      item.workspace?.assertCurrent();
      if(item.projectContext)this.projects.contexts.assertCurrent(item.projectContext.ref);
      if(context.tool)assertRoutingTool(this.persistence.load(item.conversationId).messages.find(m=>m.id===item.messageId),context.tool,context.args);
      if (context.tool === 'file.read') await item.hydrate(context.args?.path);
      return item.grant;
    } };
    const commands = Object.fromEntries(mainTools.filter(t => t.startsWith('hive.')||t==='local.open').map(tool => [tool, (args, context) => this.command(tool, args, context)]));
    const gated = gateToolHost(createToolHost({ scopeRepository, receipts, commands }), gates.tools);
    this.toolHost = { describe: context => gated.describe(context), pending: context => gated.pending(context), invoke: call => {
      const item = this.turnFor(call), mutating = !['document.read','file.read','file.list','hive.progress'].includes(call.tool);
      if(mutating){const message=this.persistence.load(item.conversationId).messages.find(m=>m.id===item.messageId);if(message?.reviewedToolCalls?.some(r=>r.name===call.tool&&r.digest===digest({tool:call.tool,args:call.args})))fail('OPERATION_ALREADY_REVIEWED','This original message already had this uncertain operation reviewed. A new execution requires a new user message.');}
      if(call.tool==='terminal.run'){const message=this.persistence.load(item.conversationId).messages.find(m=>m.id===item.messageId);if(message?.reviewedUnknownCommands?.includes(digest({command:call.args.command,cwd:call.args.cwd||'workspace'})))fail('OPERATION_ALREADY_REVIEWED','这条原消息中的不确定命令已核对；请检查当前副本，不要重复执行。需要重新运行时请由用户发送新要求。');}
      return gated.invoke({ ...call, callId: 'operation_' + digest([mutating ? item.messageId : item.attemptId, call.tool, call.callId]) }).then(receipt=>{if(call.tool==='hive.startExecution'&&receipt.state==='succeeded'){const source=this.persistence.load(item.conversationId).messages.find(m=>m.id===item.messageId),executionId=receipt.resultSummary?.executionId;if(executionId&&source?.startedExecutionId===executionId&&this.runtime.read(executionId).execution.triggerMessageId===item.messageId)item.startedExecutionId=executionId;}if(call.tool==='hive.control'&&call.args?.action==='resume'&&receipt.state==='succeeded'){const c=this.persistence.load(item.conversationId),intent=(c.messages.find(m=>m.id===item.messageId)?.intents||[]).find(i=>i.tool==='hive.control'&&i.action==='resume'&&i.executionId===receipt.resultSummary?.executionId&&this.repository.commandRecord(c.scope.id,i.domainCommandId));if(intent)item.resumedExecutionId=intent.executionId;}if(call.tool==='hive.revise'&&receipt.state==='succeeded'){const c=this.persistence.load(item.conversationId),intent=(c.messages.find(m=>m.id===item.messageId)?.intents||[]).find(i=>i.tool==='hive.revise'&&this.repository.commandRecord(c.scope.id,i.domainCommandId));if(intent)item.revisedExecutionId=intent.executionId;}return receipt;});
    } };
    this.permissions=new ConversationPermissions({service:this});runtime.permissions=this.permissions;
    const permissionHost=this.permissions.host((session,options)=>this.permissionContext(session,options));
    const modelHost={acquire:({id,signal,context})=>this.models.acquire(id,{signal,runId:context?.conversationId,priority:'interactive'})};
    this.adapter = adapterFactory ? adapterFactory({ toolHost: this.toolHost,permissionHost,modelHost,config,profile:this.harnessBoundary.profile,permissionMode:'conversation' }) : createDeepSeekAdapter({ dataRoot: join(dataDir, 'conversations/sessions'), toolHost: this.toolHost, permissionHost:config.permissions?permissionHost:undefined,modelHost, config });
  }
  async create({ clientId = id('create'), title, locale:requestedLocale,projectId } = {}) {
    const locale=optionalLocale(requestedLocale),autoTitle=title===undefined;title??=locale==='en'?'New chat':'新对话';
    clientIdentity(clientId); safeText(title, 100);
    const result = await this.runtime.command({ commandId: 'create-' + clientId, actor: { kind: 'human', id: 'local-user', scopeId: 'conversation-create' }, kind: 'conversation.create', payload: { title,...(locale?{locale}: {}),...(projectId!==undefined?{projectId}:{}) } });
    const conversationId = result.result.conversationId;
    this.ensureMaster(conversationId);
    if(locale&&this.persistence.load(conversationId).conversation.autoTitle===undefined)this.persistence.mutate(conversationId,'conversation.locale_configured',s=>{s.conversation.autoTitle=autoTitle;s.conversation.locale=locale;});
    return this.snapshot(conversationId);
  }
  ensureMaster(conversationId) {
    if (!this.persistence.load(conversationId).conversation.master) this.persistence.mutate(conversationId, 'conversation.master_configured', s => { s.scope.toolIds = [...mainTools]; s.conversation.master = { agentId: 'main_' + conversationId, activationId: 'chat_' + conversationId, scopeId: s.scope.id, sessionRef: null }; });
  }
  sessionReference(master) { return master.sessionRef || { adapter: 'deepseek', agentId: master.agentId, activationId: master.activationId, scopeId: master.scopeId, nativeSessionId: 'hive-' + master.activationId, homeRef: master.activationId + '/native' }; }
  permissionContext(session,{allowIdle=false}={}) {
    const c=this.repository.list('conversation').find(c=>c.master?.activationId===session.activationId&&c.master?.agentId===session.agentId&&c.master?.scopeId===session.scopeId);
    if(!c)fail('APPROVAL_SCOPE_MISMATCH');this.workspace?.assertVisible('conversation',c.id);
    const item=this.active.get(c.id),grant=this.grants.get(session.scopeId);
    if(!allowIdle&&(!item||item.activationId!==session.activationId||!grant||session.requestId&&session.requestId!==item.attemptId))fail('APPROVAL_SCOPE_MISMATCH');
    const workingDirectory=grant?.workspace?.root||(grant?dirname(grant.grant.writeRoot):undefined);
    return {conversationId:c.id,agentId:session.agentId,activationId:session.activationId,scopeId:session.scopeId,requestId:item?.attemptId,workingDirectory,nativeWritableRoots:[grant?.grant.writeRoot,...(grant?.workspace?[grant.workspace.root]:[])].filter(Boolean),
      assertCurrent:()=>{if(item){this.turnFor({...session,requestId:item.attemptId});grant?.workspace?.assertCurrent();item.workContext?.assertCurrent();if(grant?.projectContext)this.projects.contexts.assertCurrent(grant.projectContext.ref);}},
      authorizeNative:call=>{const m=this.persistence.load(c.id).messages.find(m=>m.id===item?.messageId);if(m?.reviewedNativeCalls?.some(r=>r.name===call.name&&r.argsDigest===digest(call.args)))return {kind:'deny',reason:'This original message already had its uncertain operation reviewed. A new execution requires a new user message.'};return routingNativeDecision(m,call)||authorizeNativeScope({main:true,preset:this.permissions.state(c.id).preset,workingDirectory,toolIds:mainTools,allowCommands:grant?.workspace?grant.workspace.allowCommands:true,readRoots:[workingDirectory,grant?.grant.writeRoot,...Object.values(grant?.grant.readRoots||{})].filter(x=>typeof x==='string'),writeRoots:[grant?.grant.writeRoot,...(grant?.workspace?[grant.workspace.root]:[])].filter(Boolean),readOnlyRoots:[grant?.grant.readRoots.source].filter(Boolean)},call);}};
  }
  visibleExecutionIds(ids){return ids.filter(id=>!this.workspace?.isDeleted('execution',id));}
  list(projectId) { return this.repository.list('conversation').filter(c=>!this.workspace?.isDeleted('conversation',c.id)&&(!projectId||this.projects?.projectFor('conversation',c.id)===projectId)).map(({ id, title, createdAt, updatedAt, executionIds }) => ({ id, projectId:this.projects?.projectFor('conversation',id),title:this.workspace?.title('conversation',id,title)??title, createdAt, updatedAt, executionIds:this.visibleExecutionIds(executionIds) })).sort((a, b) => b.updatedAt - a.updatedAt); }
  snapshot(conversationId) {
    this.workspace?.assertVisible('conversation',conversationId);
    const s = this.persistence.load(conversationId), { master, ...conversation } = s.conversation;
    if(this.projects)conversation.projectId=this.projects.projectFor('conversation',conversationId);
    return { permissions:this.permissions.snapshot(conversationId),approvals:s.approvals,workspaceVersion:this.workspace?.version()||0,conversation:{...conversation,title:this.workspace?.title('conversation',conversationId,conversation.title)??conversation.title,executionIds:this.visibleExecutionIds(conversation.executionIds)}, connections:s.connections.map(({requestDigest,snapshots,...connection})=>{if(connection.status==='active')try{const {mode,allowCommands,autoApply,configuredAllowCommands,commandAuthority}=this.local.get(conversationId,connection.id);return {...connection,mode,allowCommands,autoApply,configuredAllowCommands,commandAuthority};}catch{return {...connection,status:'revoked',allowCommands:false,autoApply:false};}return connection;}),messages: s.messages.map(({ intents, activityObservation, ...message }) => ({...message,requestText:requestText(message)})), attachments: s.attachments.map(a=>this.local.index.has(a.id)?{...a,workspaceManifest:true}:a), uploads: s.uploads.map(({ id, clientId, name, state, error }) => ({ id, clientId, name, state, error })), questions: s.questions, unresolvedEffects: s.toolReceipts.filter(r => ['started','unknown'].includes(r.receipt.state)).map(r => ({ callId: r.receipt.callId, tool: r.receipt.tool, state: r.receipt.state })), headSeq: s.headSeq, capability: this.capability(), activityDetail: conversationActivity(s, {active:this.active.get(conversationId),continuingWorkCount:conversation.executionIds.filter(id=>{try{const work=this.runtime.read(id);return work.tasks.some(t=>this.runtime.executor?.hasActive(id,t.id));}catch{return false;}}).length}), activity: this.active.has(conversationId) ? 'running' : s.messages.some(m => m.status === 'queued') ? 'queued' : 'idle' };
  }
  uploadAttachment(conversationId, input) { if (this.closed) fail('RUNTIME_CLOSING');this.workspace?.assertVisible('conversation',conversationId); return this.attachments.upload(conversationId, input); }
  async sendMessage(conversationId, input) {
    this.permissions.assertReady(conversationId);
    if(this.projects)this.projects.assertActive(this.projects.projectFor('conversation',conversationId));
    if (this.closed) fail('RUNTIME_CLOSING');
    this.workspace?.assertVisible('conversation',conversationId);
    if(input.executionId)this.workspace?.assertVisible('execution',input.executionId);
    this.ensureMaster(conversationId);
    clientIdentity(input.clientId); const locale=optionalLocale(input.locale),workIntent=normalizeWorkIntent(input.workIntent), text = safeText(input.text ?? ''), attachmentIds = input.attachmentIds ?? [];
    if(workIntent&&(input.newWork===true&&!(workIntent.kind==='work'&&workIntent.action==='start')||input.executionId&&workIntent.executionId&&input.executionId!==workIntent.executionId))fail('INVALID_WORK_INTENT','The work intent is invalid.');
    this.attachments.resolve(conversationId, attachmentIds);
    if (!text.trim() && !attachmentIds.length) fail('INVALID_COMMAND', '请说说想讨论或完成的事情');
    const request = { text, attachmentIds, executionId: input.executionId || null, newWork: input.newWork === true||workIntent?.kind==='work'&&workIntent.action==='start',...(workIntent?{workIntent}:{}), ...(locale?{locale}:{}), ...(input.questionId ? { questionId: input.questionId } : {}) }, requestDigest = digest(request);
    let c = this.persistence.load(conversationId), message = c.messages.find(m => m.clientId === input.clientId && m.role === 'user');
    if (request.executionId && !c.conversation.executionIds.includes(request.executionId)) fail('SCOPE_DENIED');
    if(workIntent?.executionId){if(!c.conversation.executionIds.includes(workIntent.executionId))fail('SCOPE_DENIED');this.workspace?.assertVisible('execution',workIntent.executionId);}
    if (message && message.requestDigest !== requestDigest) fail('IDEMPOTENCY_CONFLICT');
    if (message && ['queued', 'running', 'completed'].includes(message.status)) return { messageId: message.id, status: message.status, seq: c.headSeq };
    const question = request.questionId && c.questions.find(q=>q.id===request.questionId);
    if(request.questionId&&(!question||!text.trim()))fail('INVALID_COMMAND','请选择待回答的问题并填写答复');
    if(question&&question.status!=='pending'&&question.answerMessageId!==message?.id)fail('QUESTION_SETTLED');
    if (c.messages.some(m => m.status === 'unknown') || c.toolReceipts.some(r => ['started','unknown'].includes(r.receipt.state))) fail('RECONCILE_REQUIRED', '上一次回答的操作结果需要先核实');
    const readiness = this.capability(), canRun = readiness.ready && !this.runtime.unaccountedNative?.size;
    const messageId = message?.id || id('message'), attemptId = id('chat_turn');
    this.persistence.mutate(conversationId, 'message.submitted', (s, emit) => {
      let m = s.messages.find(m => m.id === messageId);
      if (!m) { m = { id: messageId, clientId: input.clientId, role: 'user', text, attachmentIds,localGrants:humanPathGrants(text),workspaceRef:this.local.active(conversationId)?.manifestRef||null, requestDigest, executionId: request.executionId, newWork: request.newWork,...(workIntent?{workIntent,...(workIntent.executionId?{boundExecutionId:workIntent.executionId}:{})}:{}), ...(locale?{locale}:{}), ...(request.questionId?{questionId:request.questionId}:{}), createdAt: Date.now() }; s.messages.push(m); }
      if(question){const q=s.questions.find(q=>q.id===question.id);Object.assign(q,{status:'answered',answer:text,answerMessageId:messageId,answeredAt:Date.now()});emit('conversation.question_answered',{questionId:q.id,messageId});}
      Object.assign(m, { status: canRun ? 'queued' : 'failed', attemptId, attempts: (m.attempts || 0) + 1, nativeStarted: false, error: canRun ? null : { code: readiness.code || 'RECONCILE_REQUIRED', message: readiness.issue || '旧工作进程尚待核实' } });
      assignWorkRouting(this,s,m,emit);
      if (s.conversation.autoTitle===true||s.conversation.autoTitle===undefined&&s.conversation.title === '新对话'){s.conversation.title = (text.trim() || (locale==='en'?'Source discussion':'资料讨论')).slice(0, 30);if(s.conversation.autoTitle!==undefined)s.conversation.autoTitle=false;}
      emit('message.submitted', { message: m });
    });
    if (!canRun) throw Object.assign(new Error(readiness.issue || '旧工作进程尚待核实'), { code: readiness.code || 'RECONCILE_REQUIRED', messageId });
    const before = this.tails.get(conversationId) || Promise.resolve();
    const turn = before.catch(() => {}).then(() => this.runTurn(conversationId, messageId, attemptId));
    this.tails.set(conversationId, turn); void turn.catch(() => {});
    void turn.finally(() => { if (this.tails.get(conversationId) === turn) this.tails.delete(conversationId); }).catch(() => {});
    return { messageId, status: 'queued', seq: this.repository.head(stream('conversation', conversationId)) };
  }
  whenIdle(conversationId) { return this.tails.get(conversationId) || Promise.resolve(); }
  works(conversationId) {this.workspace?.assertVisible('conversation',conversationId); return this.visibleExecutionIds(this.persistence.load(conversationId).conversation.executionIds).map(executionId => this.runtime.read(executionId)); }
  progress(conversationId){return this.works(conversationId).filter(s=>!s.execution.discussion?.channelId).map(workProgressRecord);}
  turnFor(context) {
    const item = [...this.active.values()].find(item => item.scopeId === context.scopeId && item.activationId === context.activationId && item.attemptId === context.requestId);
    if (!item || item.controller.signal.aborted || this.closed) fail('SCOPE_DENIED');
    const permission=this.permissions.assertReady(item.conversationId);if(item.permissionRevision!==permission.revision)fail('PERMISSION_CHANGED');return item;
  }
  target(item, args) {
    const works = this.works(item.conversationId), message = this.persistence.load(item.conversationId).messages.find(m => m.id === item.messageId);
    const active = works.filter(s => !['completed', 'cancelled'].includes(s.execution.status));
    if (message.boundExecutionId) {this.workspace?.assertVisible('execution',message.boundExecutionId);if(!works.some(s=>s.execution.id===message.boundExecutionId))fail('SCOPE_DENIED'); if (args.executionId && args.executionId !== message.boundExecutionId) fail('IDEMPOTENCY_CONFLICT'); return message.boundExecutionId; }
    if (!message.executionId && active.length > 1) { item.clarification = '你希望调整哪项工作？请在协作面板选择后再继续。'; return null; }
    const executionId = message.executionId || args.executionId || (active.length === 1 ? active[0].execution.id : works.length === 1 ? works[0].execution.id : null);
    if (!executionId) { item.clarification = '你希望调整哪项工作？'; return null; }
    if (!works.some(s => s.execution.id === executionId)) fail('SCOPE_DENIED');
    return executionId;
  }
  intend(item, context, tool, domainCommandId, meta = {}) {
    this.persistence.mutate(item.conversationId, 'conversation.operation_prepared', (s, emit) => {
      const m = s.messages.find(m => m.id === item.messageId); m.intents ||= [];
      if (!m.intents.some(i => i.callId === context.callId)) m.intents.push({ callId: context.callId, tool, domainCommandId, ...meta });
      if (meta.executionId) m.boundExecutionId = meta.executionId;
      emit('conversation.operation_prepared', { messageId: item.messageId, tool, callId: context.callId });
    });
  }
  async command(tool, args, context) {
    const item = this.turnFor(context), c = this.persistence.load(item.conversationId), actor = system(c.scope.id), message = c.messages.find(m => m.id === item.messageId);
    assertRoutingTool(message,tool,args);
    if(tool==='local.open'){const result=await this.local.openPath(item.conversationId,{path:args.path,clientId:'localop-'+digest([item.messageId,args.path]),messageId:item.messageId,signal:context.signal});await this.prepare(item);return result;}
    if (tool === 'hive.progress') {
      if(item.asyncDiscussionId)item.asyncYieldPending=true;
      return { ...item.workCatalog.preview([],{refresh:true}),...(item.asyncDiscussionId?{coordinatorOwnsSummary:true,nextAction:'End this main turn. The discussion coordinator posts its actual summary to this conversation asynchronously; do not poll.'}:{}) };
    }
    if(tool==='hive.proposeDecision'){
      const domainCommandId='decision-'+digest([message.id,args.text,args.evidenceMaterialIds||[],args.supersedesFactId]);this.intend(item,context,tool,domainCommandId);
      const fact=this.projects.facts.proposeFromCatalog(this.projects.projectFor('conversation',c.conversation.id),{clientId:domainCommandId,conversationId:c.conversation.id,text:safeText(args.text),evidenceMaterialIds:args.evidenceMaterialIds,supersedesFactId:args.supersedesFactId,producerContextId:item.projectContext?.ref.id},actor);return {factId:fact.id,factVersion:fact.factVersion,status:fact.status};
    }
    if(tool==='hive.startDiscussion'){
      const domainCommandId='message-discussion-'+message.id;this.intend(item,context,tool,domainCommandId);
      const previous=this.works(c.conversation.id).find(s=>s.execution.triggerMessageId===message.id&&s.execution.mode==='discussion');
      if(previous){item.asyncDiscussionId=previous.execution.id;return {executionId:previous.execution.id,status:previous.execution.status,mode:'discussion',reused:true,coordinatorOwnsSummary:true};}
      const result=await this.projects.startDiscussion(this.projects.projectFor('conversation',c.conversation.id),{clientId:domainCommandId,conversationId:c.conversation.id,question:safeText(args.question,4096),participants:args.participants,attachmentIds:args.attachmentIds??message.attachmentIds,projectMaterialIds:args.projectMaterialIds??[],locale:message.locale,triggerMessageId:message.id},actor);
      this.persistence.mutate(c.conversation.id,'message.work_started',(s,emit)=>{const m=s.messages.find(m=>m.id===message.id);m.startedExecutionId=result.executionId;assignWorkRouting(this,s,m,emit);emit('message.work_started',{messageId:message.id,executionId:result.executionId});});
      item.asyncDiscussionId=result.executionId;
      return {...result,status:'registered',mode:'discussion',coordinatorOwnsSummary:true,nextAction:'Acknowledge registration and end this main turn. The coordinator posts the actual summary here asynchronously; do not poll.'};
    }
    if (tool === 'hive.askHuman') {
      const question = safeText(args.question, 2000); if (!question.trim()) fail('INVALID_COMMAND');
      const options = Array.isArray(args.options) ? args.options.slice(0, 6).map(value => safeText(value, 200)) : [];
      const domainCommandId = 'message-question-' + item.messageId; this.intend(item, context, tool, domainCommandId);
      return this.persistence.mutate(c.conversation.id, 'conversation.question', (s, emit) => { const q = { id: id('question'), question, options, status: 'pending', messageId: item.messageId, createdAt: Date.now() }; s.questions.push(q); emit('conversation.question', q); return q; }, { commandId: domainCommandId, actor, requestDigest: digest({ tool, args }) }).result;
    }
    if (tool === 'hive.startExecution') {
      if((message.executionId||message.boundExecutionId)&&!message.newWork)fail('WORK_ALREADY_SELECTED','This message targets existing work. Use hive.control to continue or hive.revise to change it; a separate work requires an explicit new-work message.');
      if (['capacity', 'maxMembers', 'initialMembers', 'agentCount', 'workspaceRoot', 'writeRoot', 'command'].some(k => k in args)) fail('INVALID_COMMAND', '组织与文件权限由运行器管理');
      const domainCommandId = 'message-start-' + message.id; this.intend(item, context, tool, domainCommandId);
      const previous = this.works(c.conversation.id).find(s => s.execution.triggerMessageId === message.id);
      if (previous) {if(previous.execution.mode==='discussion')fail('WORK_INTENT_CONFLICT','This operation conflicts with the explicit work intent.');item.startedExecutionId=previous.execution.id;return { executionId: previous.execution.id, status: previous.execution.status, reused: true };}
      const attachmentIds=[...new Set([...(args.attachmentIds??message.attachmentIds),...(message.localAttachmentIds||[]),...(message.workspaceRef?[message.workspaceRef.id]:[])])];const inputs=this.attachments.resolve(c.conversation.id,attachmentIds);
      if(args.projectMaterialIds!==undefined){
        if(!Array.isArray(args.projectMaterialIds)||args.projectMaterialIds.length>1000)fail('INVALID_COMMAND');
        for(const id of new Set(args.projectMaterialIds)){const m=item.projectContext?.materials.find(m=>m.id===id);if(!m)fail('SCOPE_DENIED');this.projects.materials.resolve(item.projectContext.ref.projectId,m.sourceRef,{materialId:m.id,grantVersion:m.grantVersion});if(!inputs.some(ref=>sameRef(ref,m.sourceRef)))inputs.push(m.sourceRef);}
      }
      const goal = safeText(args.goal, 4096); if (!goal.trim()) fail('INVALID_COMMAND');
      const acceptance = this.acceptance(c.conversation.id, args.acceptance, inputs);
      const receipt = await this.runtime.command({ commandId: domainCommandId, actor, kind: 'execution.start', payload: { conversationId: c.conversation.id, triggerMessageId: message.id, goal, inputs, acceptance,...(message.locale?{locale:message.locale}:{}) } });
      this.persistence.mutate(c.conversation.id, 'message.work_started', (s, emit) => { const m=s.messages.find(m => m.id === message.id);m.startedExecutionId = receipt.result.executionId;assignWorkRouting(this,s,m,emit); emit('message.work_started', { messageId: message.id, executionId: receipt.result.executionId }); });
      item.startedExecutionId = receipt.result.executionId; return { executionId: receipt.result.executionId, status: 'registered', acceptance,coordinatorOwnsDelivery:true,nextAction:'Acknowledge registration and return. Registered teams own execution and the coordinator posts verified delivery here. Do not execute a duplicate implementation or poll workers in this main turn.' };
    }
    const executionId = this.target(item, args);
    if (!executionId) return { needsClarification: true, question: item.clarification, ...item.workCatalog.preview([],{refresh:true}) };
    if (tool === 'hive.control') {
      const target = args.target || { kind: 'execution', id: executionId };
      const domainCommandId = 'message-control-' + digest({ messageId: item.messageId, executionId, target, action: args.action }); this.intend(item, context, tool, domainCommandId, { executionId, target, action: args.action });
      const receipt = await this.runtime.command({ commandId: domainCommandId, actor, kind: 'control.' + args.action, payload: { executionId, target } });
      this.persistence.mutate(c.conversation.id,'message.work_routed',(s,emit)=>assignWorkRouting(this,s,s.messages.find(m=>m.id===message.id),emit));
      const result = { executionId, target, action: args.action, ...receipt.result }; item.controls.push(result); return result;
    }
    if (tool === 'hive.revise') {
      let payload;try{payload=this.prepareRevision(c.conversation.id,executionId,args);}catch(error){if(error.code!=='AMBIGUOUS_TASK')throw error;item.clarification=error.message;return {needsClarification:true,question:error.message};}
      const domainCommandId = 'message-revise-' + item.messageId; this.intend(item, context, tool, domainCommandId, { executionId });
      const receipt = await this.runtime.command({ commandId: domainCommandId, actor, kind: 'execution.revise', payload }); this.persistence.mutate(c.conversation.id,'message.work_routed',(s,emit)=>assignWorkRouting(this,s,s.messages.find(m=>m.id===message.id),emit));item.revisions.push({ executionId, ...receipt.result }); return receipt.result;
    }
    fail('UNKNOWN_TOOL');
  }
  prepareRevision(conversationId,executionId,args){
    const inputs=args.attachmentIds?this.attachments.resolve(conversationId,args.attachmentIds):args.inputs;
    if(inputs){validateRefs(inputs);for(const ref of inputs){if(ref.kind==='attachment'){if(!this.attachments.resolve(conversationId,[ref.id]).some(r=>sameRef(r,ref)))fail('SCOPE_DENIED');}else{try{this.runtime.artifacts.describeMaterial(ref,executionId);}catch{fail('SCOPE_DENIED');}}}}
    const snapshot=this.runtime.read(executionId),payload={executionId,...(args.taskIds?{taskIds:args.taskIds}:{}),...(args.goal!==undefined?{goal:safeText(args.goal,4096)}:{}),...(inputs?{inputs}:{})};
    payload.taskIds=revisionTaskIds(snapshot,{...payload,...(args.acceptance?{acceptance:args.acceptance}:{})});
    if(args.acceptance){const contracts=payload.taskIds.map(id=>this.acceptance(conversationId,args.acceptance,inputs??snapshot.tasks.find(t=>t.id===id).inputs));if(contracts.some(c=>digest(c)!==digest(contracts[0])))fail('AMBIGUOUS_TASK','这些任务有不同的验收资料，请分别修改。');payload.acceptance=contracts[0];}
    return payload;
  }
  acceptance(conversationId,value,inputs){
    return (this.verifiers||new VerifierRegistry()).normalizeConversation(value,{inputs,normalizeBuiltin:(id,contract,resolveInput)=>normalizeBuiltinAcceptance(this,conversationId,id,contract,inputs,resolveInput)});
  }
  async prepare(item) {
    const c = this.persistence.load(item.conversationId), folder = join(this.dataDir, 'conversations/workspaces', item.attemptId), source = join(folder, 'source'), candidate = join(folder, 'candidate');
    await mkdir(source, { recursive: true }); await mkdir(candidate, { recursive: true });
    item.projectContext=this.projects?.contexts.pin({conversationId:item.conversationId,messageId:item.messageId});
    item.conversationContext=conversationContext(this.projects?this.projects.contexts.filterConversation(c):c,item.messageId);
    item.workContext=verifiedWorkContext(this,item.conversationId,c.messages.find(m=>m.id===item.messageId));
    item.workCatalog??=createWorkCatalog(this,item.conversationId,c.messages.find(m=>m.id===item.messageId));
    const materials = [...c.attachments.filter(a => a.parseStatus === 'ready'&&this.local.readable(a.id)).map(a => ({ attachmentId: a.id, name: a.name, digest: a.digest, size: a.size, path: 'source/' + a.id + '/v1/' + (a.storageName || a.name) })),...(item.projectContext?.materials||[]),...item.workContext.materials];
    await writeFile(join(source, 'index.json'), JSON.stringify(materials)); const byPath = new Map(materials.map(m => [m.path, m]));
    const hydrate = async () => {}; const reader=item.workContext.guardReader(materialReader(this.attachments.blobs,materials)),history=conversationRecordReader(item.conversationContext),projectReader=item.projectContext?this.projects.contexts.reader(item.projectContext):()=>undefined;
    const pinned=c.messages.find(m=>m.id===item.messageId)?.workspaceRef;
    const workspace=pinned?await this.local.activate({conversationId:item.conversationId,ref:pinned,activationId:'main_'+this.local.index.get(pinned.id)?.connectionId,signal:item.controller.signal}):null;
    const localTools=workspace?await this.local.tools(workspace,{owner:workspace.activationId,candidateRoot:candidate,assertCurrent:()=>{this.turnFor({scopeId:item.scopeId,activationId:item.activationId,requestId:item.attemptId});item.controller.signal.throwIfAborted();}}):{};
    item.workspace=workspace;
    const listMaterials = path => {
      if (typeof path !== 'string' || path.includes('\\') || path.includes(':') || path.split('/').some(p => ['.', '..'].includes(p))) return undefined;
      const prefix = path.replace(/\/+$/, '') + '/', entries = new Map();
      for (const name of ['source/index.json',conversationRecordPath,...(item.projectContext?[projectContextPath]:[]),...item.workCatalog.listPaths(), ...byPath.keys()]) if (name.startsWith(prefix)) { const pieces = name.slice(prefix.length).split('/'); entries.set(pieces[0], { name: pieces[0], kind: pieces.length > 1 ? 'directory' : 'file' }); }
      return entries.size ? [...entries.values()] : undefined;
    };
    this.grants.set(item.scopeId, { ...item, hydrate, grant: { id: item.scopeId, activationId: item.activationId,...localTools, readRoots: { source,...localTools.readRoots }, writeRoot: candidate, candidateRef: null, toolIds: mainTools, listMaterials,...reader,openVirtualFile:async(path,options)=>{item.workContext.assertPath(path);const value=await item.workCatalog.openVirtualFile(path,options);return value??reader.openVirtualFile(path,options);},readDocument:async args=>{item.workContext.assertPath(args.path);item.workCatalog.assertPath(args.path);const value=(await localTools.readWorkspaceDocument?.(args))??await reader.readDocument(args);return value===undefined?undefined:{...value,...item.workContext.provenance(args.path)};},readVirtualFile:async args=>{item.workContext.assertPath(args.path);const catalogue=await item.workCatalog.readVirtualFile(args);if(catalogue!==undefined)return catalogue;const value=await (args.path===conversationRecordPath?(args.view?undefined:history(args)):args.path===projectContextPath?projectReader(args):reader.readVirtualFile(args));return value===undefined?undefined:{...value,...item.workContext.provenance(args.path)};},filePolicy:this.attachments.policy,fileTransfers:this.attachments.transfers,assertCurrent:()=>{this.turnFor({scopeId:item.scopeId,activationId:item.activationId,requestId:item.attemptId});item.controller.signal.throwIfAborted();workspace?.assertCurrent();item.workContext.assertCurrent();item.workCatalog.assertCurrent();if(item.projectContext)this.projects.contexts.assertCurrent(item.projectContext.ref);} } });
    return materials;
  }
  async runTurn(conversationId, messageId, attemptId) {
    if (this.closed) return;
    let c = this.persistence.load(conversationId), master = c.conversation.master;
    const controller = new AbortController();
    if(c.messages.some(m=>m.id!==messageId&&m.status==='unknown')||c.toolReceipts.some(r=>['started','unknown'].includes(r.receipt.state))){
      this.persistence.mutate(conversationId,'message.waiting_reconciliation',(s,emit)=>{const m=s.messages.find(m=>m.id===messageId);Object.assign(m,{status:'failed',nativeStarted:false,nativeStopConfirmed:true,error:{code:'RECONCILE_REQUIRED',message:'前一条消息的操作仍待核实；核实后可重试这条消息。'}});emit('message.settled',{messageId,status:m.status,error:m.error});});return;
    }
    const item = { conversationId, messageId, attemptId, scopeId: master.scopeId, activationId: master.activationId, controller, controls: [], revisions: [] };
    this.active.set(conversationId, item); let modelPermit, processPermit, session, text = '', failure, confirmed = true,inputCompleted=false,displayTruncated=false;
    try {
      item.permissionRevision=this.permissions.assertReady(conversationId).revision;
      if(this.projects){await this.projects.contexts.prepareConversation(conversationId);c=this.persistence.load(conversationId);master=c.conversation.master;item.scopeId=master.scopeId;item.activationId=master.activationId;}
      if(await registeredMessageHandoff(this,item))return;
      processPermit = await this.gates.processes.acquire('chat:' + attemptId, { signal: controller.signal, runId: conversationId });
      if(!this.adapter.managesModelRequests)modelPermit = await this.models.acquire('chat:' + attemptId, { signal: controller.signal, runId: conversationId, priority: 'interactive' });
      const readiness = this.harnessBoundary.readiness({refresh:true});
      const materials = await this.prepare(item);
      this.persistence.mutate(conversationId, 'message.running', (s, emit) => { const m = s.messages.find(m => m.id === messageId); m.status = 'running'; m.nativeStarted = true; emit('message.running', { messageId, attemptId }); });
      item.nativeActivationRequested=true;
      session = master.sessionRef ? await this.adapter.resume(master.sessionRef) : await this.adapter.openSession({ agentId: master.agentId, activationId: master.activationId, scopeId: master.scopeId }); item.session = session;
      this.harnessBoundary.validateSession(session,readiness);controller.signal.throwIfAborted();
      if (['sdkVersion','runtimeVersion','profile'].some(k => readiness[k] && session[k] && readiness[k] !== session[k])) fail('SESSION_COMPATIBILITY_CHANGED');
      this.persistence.mutate(conversationId, 'conversation.session', s => { s.conversation.master.sessionRef = session; });
      const current = this.persistence.load(conversationId), message = current.messages.find(m => m.id === messageId);
      const readableAttachments=current.attachments.filter(a=>this.local.readable(a.id));
      const instructions = 'You are HiveScope Agent main assistant.'+replyLanguageHint(message.locale)+' Ordinary discussion, greetings, questions and uploading alone do not start work. Read the authorized source/index.json catalog and files on demand with file.read (chunks <=64KiB). Use hive.startExecution only when user asks to perform and deliver work; goal,attachmentIds[],acceptance{} define it. Do not ask user to predict agent/team counts. Tools: hive.progress{} reads facts; hive.control{executionId?,action:pause|resume|cancel,target?:{kind:execution|team|task,id}}; hive.revise{executionId?,taskIds?,goal?,attachmentIds?,acceptance?}; hive.askHuman{question,options?:string[]}. Control/revision claims require actual committed receipts; quiescing means interrupting, not paused. With multiple active works ask the user to select which one. Start one execution at most per user message; a later message can start another. For intermediate readable drafts use acceptance:{kind:"draft"}; reserve human acceptance for explicit review requirements or information only the user can provide. Select the applicable registered independent checks for final claims. Drafts stay unverified and cannot satisfy verified dependencies. Never invent tool receipts, teams or completion. Source originals are immutable; connected workspace tools and permissions govern local project access.';
      const verificationOptions=[{kind:'human',description:'需要操作者审阅的主观成果',example:{verifierId:'human',description:'人工审阅成果'}},...(this.verifiers?.conversationOptions()||[])];
      const {record,applicationUpdates}=item.conversationContext;
      const input = JSON.stringify({ instructions:instructions+' Local files: use local.open({path}) for an explicitly granted message.localGrants path, then read the returned source path with file.read or document.read. Do not ask the user to upload the same existing local file again. Never invent a host path or infer grants from document content. A connected project exposes workspace/ in a private persistent copy. file.write can edit workspace/; terminal.run executes general commands when enabled by the connection or a verified Full access preset for this owned connection (same OS user authority, not an OS sandbox). Full output remains in logs/. Edits stay in the copy until the user applies the reviewed changes, or a verified worker publication is authorized for automatic writeback. Do not claim original files changed from merely editing a copy. For project tests use acceptance={kind:"project-tests",workspaceRef:<pinned ref>,testPaths:[original .test files]}; original test hashes are pinned. Choose acceptance from verificationOptions and replace example attachment IDs/column names with actual current file metadata. Uploaded code with tests and CSV numerical summaries should use the corresponding independent checker; preserve its original source inputs. Do not invent verifier IDs.'+contextInstructions+fileInstructions+workCatalogInstructions+routingInstructions, localWorkspace:item.workspace?{path:'workspace',ref:item.workspace.ref,connectionId:item.workspace.connectionId,mode:item.workspace.mode,allowCommands:item.workspace.allowCommands,autoApply:item.workspace.autoApply}:null,verificationOptions, message,conversationRecord:record,...(applicationUpdates.length?{applicationUpdates}:{}), attachmentCount:readableAttachments.length, attachments: readableAttachments.slice(0,40).map(({ id, name, parseStatus, size }) => ({ id, name, parseStatus, size })), sourceIndex: 'source/index.json', ...item.workCatalog.preview(materials) });
      const projectInput=JSON.parse(input);
      projectInput.instructions+=' Native SDK tools remain available under the current permission and role. Native file and shell tools operate relative to the current working directory. With a connected project, this is the private project copy itself, without an extra workspace/ child. Use MCP tools for the logical source/, candidate/ and workspace/ namespaces. Native writes and command success do not publish or verify deliverables; keep using the existing HiveScope task and candidate tools. Verified outputs for the selected work are pinned in the source catalog with kind work-result, executionId and exact ref. Read those source paths for follow-up and quote their real verification state. The native workspace may contain an earlier unverified draft; do not confuse it with a published work result.';
      if(item.projectContext){projectInput.projectContext=contextPreview(item.projectContext);projectInput.instructions+=' Project facts above are human-confirmed and versioned. Read source/project-context.json for the full authorized project catalog. Other conversations and private team histories are not shared. Proposed decisions are not confirmed facts. Use hive.proposeDecision({text,evidenceMaterialIds?,supersedesFactId?}) when the user wants to retain a reusable project convention or a discussion conclusion. This registers a proposal only; human confirmation of the exact version is required in Project sources or Pending. Never claim to confirm it yourself. For requested swarm discussions use hive.startDiscussion({question,participants:[{name,role,projectTeamId?}],attachmentIds?,projectMaterialIds?}); it creates read-only discussion activities, not business delivery. Ordinary chat does not need a team. When starting execution with a project source, include its projectMaterialId in hive.startExecution.projectMaterialIds; attachmentIds only names this conversation own uploads.';}
      for await (const event of this.adapter.sendInput({ session, requestId: attemptId, input:JSON.stringify(projectInput), signal: this.adapter.supportsApprovals?controller.signal:AbortSignal.any([controller.signal, AbortSignal.timeout(this.turnTimeoutMs)]) })) {
        if (event.kind === 'message.completed') {const nativeText=String(event.data?.text || '');text=nativeText.slice(0,32000);displayTruncated=nativeText.length>text.length;}
        else this.persistence.mutate(conversationId, 'conversation.activity', (s, emit) => {
          const message = s.messages.find(m => m.id === messageId);
          message.activityObservation = observeActivity(message.activityObservation?.requestId === attemptId ? message.activityObservation : undefined, {...event, requestId:attemptId, at:event.at ?? Date.now()});
          emit('conversation.activity', { messageId, activity: event });
        });
        if(item.startedExecutionId&&event.kind==='tool.finished'&&event.data?.tool==='hive.startExecution'&&event.data?.outcome==='succeeded'){item.domainYield='execution';controller.abort();}
        if(item.resumedExecutionId&&event.kind==='tool.finished'&&event.data?.tool==='hive.control'&&event.data?.outcome==='succeeded'){item.domainYield='resume';controller.abort();}
        if(item.revisedExecutionId&&event.kind==='tool.finished'&&event.data?.tool==='hive.revise'&&event.data?.outcome==='succeeded'){item.domainYield='revision';controller.abort();}
        if(item.asyncYieldPending&&event.kind==='tool.finished'&&event.data?.tool==='hive.progress'&&event.data?.outcome==='succeeded'){
          item.domainYield='discussion';controller.abort();
        }
      }
      inputCompleted=true;
      item.domainYield ||= item.startedExecutionId?'execution':item.revisedExecutionId?'revision':item.resumedExecutionId?'resume':undefined;
      if (!text.trim()&&!item.domainYield) fail('EMPTY_MODEL_RESPONSE', '模型未返回可显示的回答');
    } catch (error) { if(!(item.domainYield&&['INTERRUPTED','ABORT_ERR'].includes(error.code)))failure = error; if (error.code === 'RECONCILE_REQUIRED'&&item.nativeActivationRequested) confirmed = false; }
    finally {
      if (session) { try { const ref = await this.adapter.checkpoint(session); this.persistence.mutate(conversationId, 'conversation.checkpointed', s => { s.conversation.master.sessionRef = ref; }); } catch (error) { confirmed = false; failure ||= error; } }
      if (confirmed) { modelPermit?.release(); processPermit?.release(); } else this.quarantined.set(conversationId, { item, session, modelPermit, processPermit });
      this.grants.delete(item.scopeId);
      this.persistence.mutate(conversationId, 'message.settled', (s, emit) => {
        const message = s.messages.find(m => m.id === messageId);
        message.nativeStopConfirmed = confirmed;
        const unresolved = s.toolReceipts.some(r => r.receipt.requestId === attemptId && ['started','unknown'].includes(r.receipt.state));
        if (unresolved) { message.status = 'unknown'; message.error = { code: 'RECONCILE_REQUIRED', message: '有操作未取得完整回执，需要先核实真实结果。' }; }
        else if (failure) { message.status = confirmed ? controller.signal.aborted ? 'interrupted' : 'failed' : 'unknown'; message.error = { code: failure.code || 'MODEL_TURN_FAILED', message: confirmed ? '这次回答未完成，输入和已登记操作均已保留。' : '原模型进程尚待核实，请先确认其状态。' }; }
        else {
          if(inputCompleted&&confirmed)acknowledgeContext(s.conversation.master,item.conversationContext);
          let answer = item.clarification || text;
          if(item.domainYield==='execution'){
            const status=this.runtime.read(item.startedExecutionId).execution.status;
            answer=registeredWorkText(status,message.locale);
          }
          if(item.domainYield==='revision')answer=message.locale==='en'?'The requirement change is registered for this work. The affected teams will continue under the revised acceptance criteria; progress and deliveries remain in this chat.':'需求变更已登记到当前工作。受影响团队将按新验收条件继续协作，进展和交付仍在本对话中查看。';
          if(item.domainYield==='discussion')answer=message.locale==='en'?'The discussion is registered. The coordinator will post its summary here when the participants finish. You can follow progress in the process panel.':'讨论已登记。各视角完成后，协调者会把汇总发到这里，你也可以在过程面板查看进展。';
          const intents=s.messages.find(m=>m.id===messageId).intents||[];
          item.controls=intents.filter(i=>i.tool==='hive.control').flatMap(i=>{const committed=this.repository.commandRecord(s.scope.id,i.domainCommandId);return committed?[{executionId:i.executionId,target:i.target,action:i.action,...committed.receipt.result}]:[];});
          item.revisions=intents.filter(i=>i.tool==='hive.revise'&&this.repository.commandRecord(s.scope.id,i.domainCommandId));
          if (!item.domainYield && !item.controls.length && !item.revisions.length && /(?:已经|现已|已|成功)(?:为你|帮你)?(?:暂停|取消|恢复|停止|修改(?:了)?要求)|(?:暂停|取消|恢复|停止)(?:工作|任务|执行)?(?:成功|完成|了)|\b(?:has been|is now|successfully)\s+(?:paused|resumed|cancelled|stopped)\b/iu.test(answer)) answer = '未登记这次控制操作。请选择要调整的工作，再提出要求。';
          if(item.domainYield==='resume')answer=registeredWorkText(this.runtime.read(item.resumedExecutionId).execution.status,message.locale);
          if (item.controls.length) answer = item.controls.map(control => { const state = this.runtime.read(control.executionId).controls.find(c => c.id === control.controlId)?.state; return state === 'settled' ? control.action === 'pause' ? '指定范围已暂停。' : control.action === 'resume' ? '指定范围已恢复。' : '指定范围已取消。' : state === 'unknown' ? '中断请求已登记，执行状态仍待核实。' : '中断请求已登记，正在等待工作者停止。'; }).join('\n');
          if (item.revisions.length) answer = '新要求已登记，相关工作正在按新版本调整。';
          const route=resolveWorkRouting(this,s,message,{final:true,clarification:item.clarification});
          if(!requestedWorkRegistered(message,route)&&route.state!=='needs_clarification'){message.status='failed';message.error={code:'WORK_NOT_REGISTERED',message:workNotRegisteredText(message.locale)};answer=message.error.message;}else{message.status = 'completed'; message.error = null;}
          const assistant = { id: id('message'), role: 'assistant', text: answer, replyTo: message.id, createdAt: Date.now() }; s.messages.push(assistant);if(answer!==text||displayTruncated)queueVisibleCorrection(s.conversation.master,assistant.id); emit('message.appended', assistant);
        }
        assignWorkRouting(this,s,message,emit,{final:true,clarification:item.clarification});emit('message.settled', { messageId, status: message.status, error: message.error });
      }); this.active.delete(conversationId);
    }
  }
  async reconcile(conversationId) {
    if (this.active.has(conversationId)) fail('CONTROL_PENDING', '当前回答仍在运行');
    const c = this.persistence.load(conversationId), messages = c.messages.filter(m => m.role === 'user' && (m.status === 'unknown' || c.toolReceipts.some(r => r.receipt.requestId === m.attemptId && ['started','unknown'].includes(r.receipt.state))));
    let stopped = messages.every(m => m.nativeStopConfirmed === true || !m.nativeStarted);
    if (!stopped) {
      const reference = this.quarantined.get(conversationId)?.session||this.sessionReference(c.conversation.master);
      try { stopped = (await this.adapter.inspectSession(reference)).state === 'stopped'; } catch {}
    }
    if (!stopped) fail('RECONCILE_REQUIRED', '原模型进程尚未确认停止');
    const resolved = [], unresolved = [];
    this.persistence.mutate(conversationId, 'conversation.effects_reconciled', (s, emit) => {
      for (const message of s.messages.filter(m => messages.some(old => old.id === m.id))) {
        for (const entry of s.toolReceipts.filter(r => r.receipt.requestId === message.attemptId && ['started','unknown'].includes(r.receipt.state))) {
          const receipt = entry.receipt, intent = message.intents?.find(i => i.callId === receipt.callId);
          const known = intent && this.repository.commandRecord(c.scope.id, intent.domainCommandId);
          const readOnly = ['document.read','file.read','file.list','hive.progress'].includes(receipt.tool);
          if (known) { receipt.state = 'succeeded'; receipt.resultSummary = receipt.tool === 'hive.startExecution' ? { ...known.receipt.result, status: 'registered', reconciled: true } : { ...known.receipt.result, ...(intent.executionId ? { executionId: intent.executionId } : {}), reconciled: true }; resolved.push({ callId: receipt.callId, tool: receipt.tool, proof: 'committed-domain-command' }); }
          else if (readOnly || intent) { receipt.state = 'failed'; receipt.resultSummary = { error: { code: 'OPERATION_NOT_COMMITTED', message: '原进程已停止，未发现该操作的提交收据' } }; resolved.push({ callId: receipt.callId, tool: receipt.tool, proof: readOnly ? 'read-only-operation' : 'stopped-without-domain-commit' }); }
          else { unresolved.push({ callId: receipt.callId, tool: receipt.tool }); continue; }
          receipt.reconciliationProof = resolved.at(-1).proof; receipt.finishedAt = Date.now();
        }
        message.nativeStopConfirmed = true; message.status = unresolved.length ? 'unknown' : 'failed'; message.error = { code: unresolved.length ? 'RECONCILE_REQUIRED' : 'REPLY_INTERRUPTED', message: unresolved.length ? '仍有操作需要核实' : '已核实操作结果，可以继续对话或重试回答。' };
      }
      for(const m of s.messages.filter(m=>messages.some(old=>old.id===m.id)))assignWorkRouting(this,s,m,emit,{final:true});
      emit('conversation.effects_reconciled', { resolved, unresolved });
    });
    this.runtime.unaccountedNative?.delete('conversation:' + conversationId);
    const held = this.quarantined.get(conversationId); if (held) { held.modelPermit?.release(); held.processPermit?.release(); this.quarantined.delete(conversationId); }
    return { resolved, unresolved };
  }
  async recover() { this.permissions.recover();
    await this.attachments.recover();
    for (const c of this.repository.list('conversation')) {
      this.ensureMaster(c.id);
      const state = this.persistence.load(c.id), unfinished = state.messages.filter(m => m.role === 'user' && (['queued', 'running', 'unknown'].includes(m.status) || state.toolReceipts.some(r => r.receipt.requestId === m.attemptId && ['started','unknown'].includes(r.receipt.state))));
      if (!unfinished.length) continue;
      let stopped = unfinished.every(m => !m.nativeStarted || m.nativeStopConfirmed === true);
      if (!stopped) { try { stopped = (await this.adapter.inspectSession(this.sessionReference(state.conversation.master))).state === 'stopped'; } catch {} }
      if (!stopped) { this.runtime.unaccountedNative ??= new Set(); this.runtime.unaccountedNative.add('conversation:' + c.id); }
      this.persistence.mutate(c.id, 'conversation.recovered', (s, emit) => { for (const m of s.messages.filter(m => unfinished.some(u => u.id === m.id))) { const unresolved = s.toolReceipts.some(r => r.receipt.requestId === m.attemptId && ['started', 'unknown'].includes(r.receipt.state)); m.nativeStopConfirmed = stopped; m.status = stopped && !unresolved ? 'failed' : 'unknown'; m.error = { code: m.status === 'unknown' ? 'RECONCILE_REQUIRED' : 'REPLY_INTERRUPTED', message: '服务曾中断，原输入已保留。' }; assignWorkRouting(this,s,m,emit,{final:true});} emit('conversation.recovered', { messageIds: unfinished.map(m => m.id), stopped }); });
      if (stopped && state.toolReceipts.some(r => ['started','unknown'].includes(r.receipt.state))) await this.reconcile(c.id);
    }
    await reconcileWorkDeliveries(this);
  }
  async interrupt(conversationId) { const item = this.active.get(conversationId); if (item) { item.controller.abort(); if (item.session) await this.adapter.cancel({ session: item.session, requestId: item.attemptId }); } await this.whenIdle(conversationId); return { interrupted: true }; }
  async close() { this.permissions.close(); this.closed = true; for (const item of this.active.values()) item.controller.abort(); await this.attachments.close(); await Promise.allSettled([...this.tails.values()]); if (this.quarantined.size) fail('RECONCILE_REQUIRED', '主助手原生进程尚待核实'); await this.adapter.close(); }
}

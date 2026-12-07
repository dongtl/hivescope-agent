import {replyLanguageHint} from '../i18n.mjs';
import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createToolHost } from '../tools/host.mjs';
import { CoreToolReceipts } from '../tools/core-receipts.mjs';
import { resolveScopedPath } from '../tools/scope.mjs';
import { gateToolHost } from '../core/resources.mjs';
import { attachExecutor } from '../core/executor.mjs';
import { attachArtifacts } from '../artifacts/verify.mjs';
import { artifactPath } from '../artifacts/store.mjs';
import { sameRef } from '../core/scopes.mjs';
import { fail, digest } from '../core/contracts.mjs';
import { createDeepSeekAdapter } from './deepseek.mjs';
import {materialReader,fileInstructions} from '../files/sources.mjs';
import {projectContextPath,contextPreview} from '../projects/contexts.mjs';
import {projectChannelPath} from '../projects/channels.mjs';
import {discussionReadTools} from '../core/discussion.mjs';
import {authorizeNativeScope} from '../permissions/native-scope.mjs';
import {recordNativeEffect,recordNativeStop} from '../permissions/effects.mjs';
import {embeddedPermissionHost} from '../permissions/embedded.mjs';
import {harnessBoundary} from './configuration.mjs';
export function createExecutionHarness(runtime, { dataDir, models, gates, verifiers, config, permissions, adapterFactory, pollMs, clock, turnTimeoutMs, capability,blobs } = {}) {
  if (!runtime.artifacts) attachArtifacts(runtime, { dataDir, verifiers,blobs });
  config={...runtime.artifacts.blobs.policy.budgets(),...config,...(turnTimeoutMs!==undefined?{turnTimeoutMs}:{}),fileIOTimeoutMs:runtime.artifacts.blobs.policy.policy.operationTimeoutMs};
  const boundary=harnessBoundary({dataDir,config,permissions,capability});config=boundary.config;
  const grants = new Map();
  const resolve = context => runtime.actorFor(context);
  const scopeRepository = { async get(scopeId, context = {}) {
    const item = grants.get(context.activationId);
    if (!item || item.grant.id !== scopeId) return undefined;
    try {
      resolve({ scopeId, activationId: context.activationId }); runtime.assertFence(runtime.read(item.executionId), item.fence);
      const conversationId=runtime.read(item.executionId).execution.conversationId;
      if(boundary.permissionMode==='conversation'){if(!conversationId||!runtime.permissions)fail('PERMISSIONS_NOT_CONNECTED');const policy=runtime.permissions.assertReady(conversationId);if(item.permissionRevision!==policy.revision)fail('PERMISSION_CHANGED');}
      item.workspace?.assertCurrent();
      if(item.projectContext)runtime.projects.contexts.assertCurrent(item.projectContext.ref);
      const task=runtime.read(item.executionId).tasks.find(t=>t.id===item.fence.taskId);
      if(context.tool&&!['document.read','file.read','file.list'].includes(context.tool)&&task?.reviewedToolCalls?.some(r=>r.taskVersion===task.taskVersion&&r.name===context.tool&&r.digest===digest({tool:context.tool,args:context.args})))fail('OPERATION_ALREADY_REVIEWED','This task operation was already reviewed. Revise the task for an intentional repeat.');
      if (context.tool === 'file.read') await item.ensureSource(context.args?.path);
      runtime.assertFence(runtime.read(item.executionId), item.fence); return item.grant;
    }
    catch(error) { if(error.code==='OPERATION_ALREADY_REVIEWED')throw error; return undefined; }
  } };
  const commands = runtime.toolCommands(resolve);
  commands['hive.submitCandidate'] = async (args, context) => {
    const item = grants.get(context.activationId), actor = resolve(context);
    if(runtime.read(item.executionId).toolReceipts.some(r=>r.native&&r.requestId===item.fence.attemptId&&['started','unknown'].includes(r.state)))fail('NATIVE_OPERATION_PENDING','Wait for native file operations and background jobs to finish; then submit with a new operationId.');
    if (!item || actor.executionId !== item.executionId) fail('SCOPE_DENIED');
    runtime.assertFence(runtime.read(item.executionId), item.fence);
    let paths = args.paths;
    if (!paths) {
      paths = [];
      async function visit(path = '') {
        const dir = path ? join(item.grant.writeRoot, path) : item.grant.writeRoot;
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const relative = path ? path + '/' + entry.name : entry.name;
          if (entry.isSymbolicLink()) fail('SCOPE_DENIED');
          if (entry.isDirectory()) await visit(relative); else if (entry.isFile()) paths.push(relative);
          if (paths.length > 500) fail('ARTIFACT_LIMIT');
        }
      }
      await visit();
    }
    if (!Array.isArray(paths) || paths.length > 500) fail('INVALID_CANDIDATE');
    const files = [];
    for (const path of paths) { artifactPath(path); const resolved = await resolveScopedPath(item.grant, 'candidate/' + path, 'read'); files.push({ path, filePath: resolved }); }
    const changes=item.workspace&&args.workspaceChanges!==false?await runtime.local.activations.changes(item.workspace,{signal:context.signal}):[];
    for(const change of changes)if(change.action!=='delete'){if(files.some(f=>f.path.toLowerCase()===change.path.toLowerCase()))fail('AMBIGUOUS_MATERIAL_PATH','同一路径同时在 candidate 和 workspace 中修改');files.push({path:change.path,filePath:change.filePath});}
    const localChangeSet=item.workspace&&args.workspaceChanges!==false?{connectionId:item.workspace.connectionId,ref:item.workspace.ref,changes}:undefined;
    const candidateRef = await runtime.stageCandidate({ fence: item.fence, baseVersions: item.baseVersions, files,localChangeSet,signal:context.signal });
    const task = runtime.read(item.executionId).tasks.find(t => t.id === item.fence.taskId);
    const verificationRef = await runtime.verifyCandidate({ candidateRef, acceptance: task.acceptance,signal:context.signal });
    return runtime.submitCandidate({ commandId: context.callId, fence: item.fence, candidateRef, verificationRef });
  };
  const rawHost = createToolHost({ scopeRepository, receipts: new CoreToolReceipts(runtime), commands });
  const gated = gateToolHost(rawHost, gates.tools);
  const toolHost = {describe:context=>gated.describe(context),pending:context=>gated.pending(context),invoke(call){
    const item=grants.get(call.activationId);
    if(!item||call.scopeId!==item.grant.id||call.requestId!==item.fence.attemptId)fail('SCOPE_DENIED','Tool input does not own this attempt');
    // Replays may return a committed receipt after completion; new effects still
    // pass the grant repository's current fence check before touching anything.
    const logical=['hive.delegate','hive.request'].includes(call.tool),namespace=logical?[item.fence.executionId,item.fence.taskId,item.fence.taskVersion]:item.fence.attemptId;
    return gated.invoke({...call,callId:'coreop_'+digest([namespace,call.tool,call.callId])});
  }};
  const resolvePermissionOwner=async session=>{
    const item=grants.get(session.activationId);if(!item||item.grant.id!==session.scopeId||session.requestId&&session.requestId!==item.fence.attemptId)fail('APPROVAL_SCOPE_MISMATCH');
    const snapshot=runtime.read(item.executionId),task=snapshot.tasks.find(t=>t.id===item.fence.taskId),agent=snapshot.agents.find(a=>a.id===session.agentId&&a.activationId===session.activationId);
    if(!agent||!task)fail('APPROVAL_SCOPE_MISMATCH');
    const assertPermission=()=>{if(boundary.permissionMode==='conversation'){if(!snapshot.execution.conversationId||!runtime.permissions)fail('PERMISSIONS_NOT_CONNECTED');if(runtime.permissions.assertReady(snapshot.execution.conversationId).revision!==item.permissionRevision)fail('PERMISSION_CHANGED');}};
    const assertCurrent=()=>{assertPermission();runtime.assertFence(runtime.read(item.executionId),item.fence);item.workspace?.assertCurrent();if(item.projectContext)runtime.projects.contexts.assertCurrent(item.projectContext.ref);};
    const assertModelSourceCurrent=()=>{assertPermission();const s=runtime.read(item.executionId),t=s.tasks.find(t=>t.id===item.fence.taskId);if(!t||t.taskVersion!==item.fence.taskVersion||t.attemptId!==item.fence.attemptId||t.held||['cancelled','unknown','paused'].includes(t.status))fail('SCOPE_DENIED');item.workspace?.assertCurrent();if(item.projectContext)runtime.projects.contexts.assertCurrent(item.projectContext.ref);};
    const workingDirectory=item.workspace?.root||dirname(item.grant.writeRoot),readOnly=['team_chat','discussion','discussion_summary','project_coordination'].includes(task.purpose);
    return {conversationId:snapshot.execution.conversationId,executionId:item.executionId,taskId:task.id,agentId:agent.id,activationId:session.activationId,scopeId:session.scopeId,workingDirectory,readOnly,assertCurrent,assertModelSourceCurrent,fence:item.fence,nativeWritableRoots:readOnly?[]:[item.grant.writeRoot,...(item.workspace?[item.workspace.root]:[])],
      authorizeNative:call=>{const t=runtime.read(item.executionId).tasks.find(t=>t.id===task.id);if(t.reviewedNativeCalls?.some(r=>r.name===call.name&&r.argsDigest===digest(call.args)))return {kind:'deny',reason:'This task operation was already reviewed. Start a new task for an intentional repeat.'};return authorizeNativeScope({main:false,readOnly,preset:boundary.permissionMode==='conversation'?runtime.permissions.state(snapshot.execution.conversationId).preset:config.permissionPreset||'workspace-write',workingDirectory,toolIds:item.grant.toolIds,allowCommands:item.workspace?item.workspace.allowCommands:true,readRoots:[workingDirectory,item.grant.writeRoot,...Object.values(item.grant.readRoots)].filter(x=>typeof x==='string'),writeRoots:[item.grant.writeRoot,...(item.workspace?[item.workspace.root]:[])],readOnlyRoots:[item.grant.readRoots.source]},call);}};
  };
  const embedded=embeddedPermissionHost({runtime,resolveOwner:resolvePermissionOwner,provider:boundary.permissionProvider,preset:config.permissionPreset,approvalTimeoutMs:config.approvalTimeoutMs,turnTimeoutMs:config.turnTimeoutMs});
  const permissionHost=Object.fromEntries(['context','catalog','applied','authorize','request','question','delivered','nativeEffect','stopped'].map(method=>[method,async(...args)=>{
    if(method==='stopped')return recordNativeStop({runtime},args[0]);
    // Catalog discovery is metadata, including during an idle official session restore.
    if(method==='catalog'){
      const ref=args[0],executionId=runtime.repository.scopeExecutionId(ref.scopeId);if(!executionId)fail('APPROVAL_SCOPE_MISMATCH');
      const s=runtime.read(executionId);if(!s.agents.some(a=>a.id===ref.agentId&&a.activationId===ref.activationId&&a.scopeId===ref.scopeId))fail('APPROVAL_SCOPE_MISMATCH');
      if(boundary.permissionMode==='conversation'){if(!s.execution.conversationId||!runtime.permissions)fail('PERMISSIONS_NOT_CONNECTED');runtime.permissions.catalog(s.execution.conversationId,args[1]);}else await embedded.catalog(ref,args[1]);return;
    }
    if(method==='nativeEffect'&&args[1].name.startsWith('mcp__hive__'))return;
    const owner=await resolvePermissionOwner(args[0]);
    if(boundary.permissionMode==='embedded'){
      if(method==='nativeEffect')return recordNativeEffect({runtime},args[0],args[1]);
      return embedded[method](...args);
    }
    if(!runtime.permissions)fail('PERMISSIONS_NOT_CONNECTED');
    if(method==='request'||method==='question'){
      const context=args[0];runtime.update(context.executionId,{kind:'approval.lease_extended'},(s,emit)=>{const task=runtime.assertFence(s,context.fence);task.leaseExpiresAt=Math.max(task.leaseExpiresAt,runtime.clock()+runtime.permissions.approvalTimeoutMs+(config.turnTimeoutMs||180000)+60000);emit('approval.lease_extended',{taskId:task.id});});
    }
    return runtime.permissions.host(resolvePermissionOwner)[method](...args);
  }]));
  const modelHost={acquire:({id,signal,context})=>models.acquire(id,{signal,runId:context?.executionId,priority:'background'})};
  const adapter = adapterFactory ? adapterFactory({ toolHost,permissionHost,modelHost,config,profile:boundary.profile,permissionMode:boundary.permissionMode }) : createDeepSeekAdapter({ dataRoot: join(dataDir, 'core/sessions'), config, toolHost,permissionHost:config.permissions?permissionHost:undefined,modelHost });
  async function prepareActivation({ executionId, agent, task, fence,signal }) {
    if(boundary.permissionMode==='conversation'&&!runtime.permissions)fail('PERMISSIONS_NOT_CONNECTED');
    const readiness=boundary.readiness({refresh:true});
    const s = runtime.read(executionId), scope = s.scopes.find(x => x.id === task.scopeId);
    const folder = join(dataDir, 'core/workspaces', fence.attemptId), source = join(folder, 'source'), candidate = join(folder, 'candidate');
    await mkdir(source, { recursive: true }); await mkdir(candidate, { recursive: true });
    const programs = {};
    for (const d of verifiers.definitions.values()) {signal?.throwIfAborted();const command = d.prepareCommand ? await d.prepareCommand({ task, executionId, folder, candidateRoot: candidate,signal }) : d.command; if (command) programs[d.id] = command; }
    if (task.capabilities.includes('test.run') && !Object.keys(programs).length) fail('UNSUPPORTED_CAPABILITY', 'No trusted test program is registered');
    const refs = [...task.inputs];
    const projectContext=runtime.projects?.contexts.pin({conversationId:s.execution.conversationId,messageId:s.execution.triggerMessageId||task.id,executionId,taskId:task.id,teamId:s.teams.find(t=>t.id===task.teamId)?.projectTeamId,refs,revision:task.taskVersion+':'+task.inputDigest,parentContextIds:[...(runtime.projects?.contexts.executionLineage(s)||[]),...(s.execution.discussion?.channelId?runtime.projects.channels.contextLineage(runtime.projects.projectFor('execution',executionId),s.execution.discussion.channelId,s.execution.discussion.questionMessageId):[])]});
    const projectChannel=task.purpose!=='project_coordination'&&s.execution.discussion?.channelId?runtime.projects.channels.reader(runtime.projects.projectFor('execution',executionId),s.execution.discussion.channelId,s.execution.discussion.questionMessageId):null;
    const sources = [];
    for (const ref of refs) {
      if (!scope.readRefs.some(r => sameRef(r, ref))) fail('SCOPE_DENIED');
      const material = runtime.artifacts.describeMaterial(ref, executionId), relative = artifactPath(ref.id + '/v' + ref.version + '/' + material.path);
      sources.push({ ref, path: 'source/' + relative, name: material.path,digest:material.digest,size:material.size,...(material.unverified?{unverified:true,provisionalEligible:material.provisionalEligible,provisionalInput:task.provisionalInputs?.some(r=>sameRef(r,ref))===true}:{}) });
    }
    await writeFile(join(source, 'index.json'), JSON.stringify(sources), { flag: 'wx' });
    const sourceByPath=new Map(sources.map(item=>[item.path,item])),reader=materialReader(runtime.artifacts.blobs,sources);
    const originalRead=reader.readVirtualFile,projectReader=projectContext?runtime.projects.contexts.reader(projectContext):()=>undefined;
    reader.readVirtualFile=args=>args.path===projectContextPath?projectReader(args):args.path===projectChannelPath?projectChannel?.read(args):originalRead(args);
    const projectRefs=refs.filter(ref=>runtime.local?.index.has(ref.id));if(projectRefs.length>1)fail('AMBIGUOUS_LOCAL_WORKSPACE','每项任务请选择一个项目快照');
    const conversationId=s.execution.conversationId,inputTree=projectRefs.length?await runtime.local.inputTree(runtime,{executionId,ref:projectRefs[0],inputs:refs,signal}):null,workspace=projectRefs.length?await runtime.local.activate({conversationId,ref:projectRefs[0],activationId:fence.attemptId,signal,inputTree}):null;
    const localTools=workspace?await runtime.local.tools(workspace,{owner:fence.attemptId,candidateRoot:candidate,assertCurrent:()=>runtime.assertFence(runtime.read(executionId),fence)}):{};
    const ensureSource=async()=>{};
    function listMaterials(path) {
      if (typeof path !== 'string' || path.includes('\\') || path.includes(':') || path.split('/').some(part => ['.', '..'].includes(part))) return undefined;
      const normalized = path.replace(/\/+$/, ''); if (normalized !== 'source' && !normalized.startsWith('source/')) return undefined;
      const prefix = normalized + '/', entries = new Map();
      for (const name of ['source/index.json', ...(projectContext?[projectContextPath]:[]),...(projectChannel?[projectChannelPath]:[]),...sourceByPath.keys()]) if (name.startsWith(prefix)) {
        const rest = name.slice(prefix.length), parts = rest.split('/'); if (parts[0]) entries.set(parts[0], { name: parts[0], kind: parts.length > 1 ? 'directory' : 'file' });
      }
      return entries.size ? [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) : undefined;
    }
    grants.set(agent.activationId, { executionId, fence, readiness, permissionRevision:boundary.permissionMode==='conversation'?runtime.permissions?.assertReady(s.execution.conversationId).revision:undefined, sources,workspace, projectContext, projectChannel, ensureSource, baseVersions: task.publicationBaseVersions || Object.fromEntries(s.artifacts.map(a => [a.path, a.version])), grant: { id: scope.id, activationId: agent.activationId,...localTools, readRoots: { source,...localTools.readRoots }, writeRoot: candidate, candidateRef: fence.attemptId, toolIds: scope.toolIds.filter(tool => (!['team_chat','discussion'].includes(task.purpose) || discussionReadTools.includes(tool)) && (tool !== 'test.run' || Object.keys(programs).length)), verifiers: programs, listMaterials,...reader,readDocument:async args=>(await localTools.readWorkspaceDocument?.(args))??reader.readDocument(args),filePolicy:runtime.artifacts.blobs.policy,fileTransfers:runtime.artifacts.blobs.transfers,assertCurrent:()=>{workspace?.assertCurrent();runtime.assertFence(runtime.read(executionId),fence);} } });
  }
  const instructions = 'Execute the assigned task and deliver its actual output. Use the HiveScope MCP tools for durable organization, messages, sharing and independently verified publication. Native SDK tools, native subagents and jobs remain available under this task role and the current permission preset; a native helper stays within an assigned branch and does not replace registered business dependencies. Work on the authorized project and supplied materials. Task IDs, team IDs, material refs and acceptance contracts are already present in this input or returned receipts; do not inspect the HiveScope installation or its databases to discover API arguments. Use hive.delegate kind=team with parentId=context.team.id,name,goal,inputs,operationId; kind=task with teamId from receipt.result.teamId,title,goal,dependencyIds,inputs,capabilities,writeHints,acceptance,operationId. Choose only useful independent branches; a leaf implements its assigned deliverable and need not create more teams. Delegate the exact localWorkspace.ref to each project branch. Task capabilities must be a subset of the team grant. Pick the matching original tests and verifier for each branch; do not invent verifier IDs. hive.request takes flat commandKind and command fields, not a nested payload. For messages use commandKind=team.message,teamId,text,operationId. Cross-team collaboration requests and versioned responses coordinate real changes; a blocking request yields to the receiving team. file.read/list use logical source, candidate or workspace namespaces; native tools use paths inside the current private project directory. Write output to candidate or the connected private copy. hive.submitCandidate collects actual files and private workspace changes; receipt.result.status=published is the proof of delivery. Read rejected checker evidence and fix files before resubmitting (max 3 failures). Draft acceptance leaves results unverified; provisional drafting requires settled producer refs and an explicit grant and cannot satisfy verified dependencies. Return after registering independent tasks rather than polling them. After dependencies return, integrate their exact artifact refs and submit final output. Never claim completed work without verified publication.';
  const executor = attachExecutor(runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, pollMs, clock, turnTimeoutMs:turnTimeoutMs??config.turnTimeoutMs??180000, prepareActivation,validateSession:({session,agent})=>boundary.validateSession(session,grants.get(agent.activationId)?.readiness), buildInput: ({ agent, task, context }) => {
    const { inputs, ...currentTask } = task, sources = grants.get(agent.activationId)?.sources || [];
    const peerInstructions = ' Peer request payloads: collaboration.request {fromTeamId,toTeamId,requestKind:help|share|replan|split|handoff|clarify,message,evidenceRefs:[],blocking:boolean}; collaboration.respond {requestId,requestVersion,outcome:accepted|counter|rejected|escalated,message,evidenceRefs?}; scope.share {requestId,toScopeId,refs:[]} after receiver acceptance; team.message {teamId,text,replyTo?,recipientIds?:[exact member IDs],materialRefs?:[already-permitted refs]}. Use your own team as the request endpoint. For another execution in this project, use hive.request commandKind=project.request {to:{executionId,runtimeTeamId},requestKind,message,evidenceRefs,blocking}. Resolve an explicit binding from context.projectContext.teams or source/project-context.json; never guess another work endpoint. Respond with project.respond, share with project.share after acceptance, and fulfill only with verified helper output using project.fulfill. A blocking request yields this turn and resumes after an actual response/shared material; it cannot publish while waiting.';
    const coordination = task.purpose === 'coordination' ? ' This is a coordination turn, not a file delivery: respond to task.coordinationRequestId using the current context.requests version. When accepting a share, also explicitly share the accepted evidence to the peer scopeId listed in context.teams. A committed response/share receipt completes this coordination turn. Do not submit a candidate for it.' : task.purpose === 'team_chat' ? ' This is ordinary scoped team chat. Answer the user message in task.goal naturally using committed context and read-only sources. Your final text is recorded as this team reply. Business work may be paused or completed; do not claim to resume or complete it by chatting. No file writes or candidate submission are available for this chat turn.' : '';
    const coordinatorRole=!task.parentTaskId&&!context.tasks.some(t=>t.id!==task.id)?'You are the coordinator for the complete user goal. First register the useful independent teams and tasks, then return so the scheduler can execute them. Do not implement every branch in this turn. ':'';
    const taskInstructions=task.purpose==='team_chat'?'Use only granted file.read/list to inspect authorized sources. This turn has no organization, sharing, control, write or publication tools.':coordinatorRole+instructions+peerInstructions;
    const workspace=grants.get(agent.activationId)?.workspace;
    const projectContext=grants.get(agent.activationId)?.projectContext;
    if(projectContext)context.projectContext=contextPreview(projectContext);
    const projectChannel=grants.get(agent.activationId)?.projectChannel;
    if(projectChannel)context.projectChannelRecord=projectChannel.record;
    if(task.purpose==='project_coordination'){const request=runtime.projects.requests.get(runtime.projects.projectFor('execution',context.execution.id),task.projectRequestId);return JSON.stringify({instructions:'Respond only to this typed project request through hive.request. project.respond {requestId,requestVersion,outcome:accepted|counter|rejected|escalated,message,taskSpec?}; project.share {requestId,requestVersion,refs} only after acceptance; project.fulfill {requestId,requestVersion} only after a verified helper task. Business goals, private channel histories and native sessions are isolated. A chat reply cannot complete business work. If work cannot be completed in the granted scope, counter or escalate. Your side: '+task.projectRequestSide,projectRequest:request,task:{...currentTask,inputRefsPreview:[],inputCount:0},context:{execution:{id:context.execution.id,locale:context.execution.locale},team:context.team,agent:context.agent,messages:[],projectContext:context.projectContext},sources:[],sourceIndex:'source/index.json'});}
    if(['discussion','discussion_summary'].includes(task.purpose))return JSON.stringify({instructions:'This is a read-only discussion. Read only granted sources; your final response is recorded as a discussion reply, never a verified file delivery. Do not write files, run commands, submit candidates, control business work or claim to change it. '+(task.purpose==='discussion_summary'?'Synthesize the committed participant replies. Reuse a projectTeamId from context.projectContext.teams when appropriate. If a useful independent perspective is missing, use hive.delegate to register a team and a task with acceptance:{kind:"conversation"}, read-only capabilities and no write hints. Return rather than polling children. Respect the recorded round and turn budgets. ':'Contribute your assigned perspective and return a clear reply. Do not delegate or change other scopes. ')+replyLanguageHint(task.locale??context.execution?.locale)+fileInstructions,task:{...currentTask,inputRefsPreview:inputs.slice(0,40),inputCount:inputs.length},context,sources:sources.slice(0,40),sourceIndex:'source/index.json',sourceCount:sources.length});
    return JSON.stringify({ instructions: 'Native SDK tools remain available under this task role and current permissions. Native file and shell paths are relative to the current directory; a connected project makes that directory the private project copy itself. MCP source/, candidate/ and workspace/ remain logical namespaces. Use candidate/ for native output when no project is connected; edits to a connected copy are collected by hive.submitCandidate. Only the existing candidate and independent verification flow publishes delivery. '+taskInstructions + ' Coordinator extensions use the existing extensible hive tools: hive.delegate accepts explicit provisionalInputs (a subset of fixed candidate refs in inputs), only for settled unverified drafting; it never grants verified trust. hive.request with flat commandKind:team.message supports teamId,text,replyTo,recipientIds (exact member IDs) and materialRefs (already permitted versions). An @name in text alone does not route a reply.' + fileInstructions + coordination + replyLanguageHint(task.locale??context.execution?.locale) + ' source/index.json contains the complete authorized material catalog; sources is a preview. Read material paths on demand with file.read. Verifier contracts below describe the actual registered checks. If localWorkspace is present, workspace/ is YOUR independent copy of the pinned project. Edit it using file.write or authorized terminal.run; hive.submitCandidate includes all workspace changes, including deletions, as well as candidate files. Do not duplicate the same output path in both. Delegate the exact workspaceRef only to tasks that need project access. Terminal command success is a log, not independent verification. Original directories change only through a reviewed or verified writeback receipt.' + (task.purpose==='team_chat'?'':' When delegating independent work, pin only the matching original sources/tests in each task and use its applicable registered verification contract.'),localWorkspace:workspace?{path:'workspace',ref:workspace.ref,connectionId:workspace.connectionId,allowCommands:workspace.allowCommands,autoApply:workspace.autoApply}:null, task: { ...currentTask, inputRefsPreview: inputs.slice(0, 40), inputCount: inputs.length }, candidateRef: task.attemptId, context, sources: sources.slice(0, 40), sourceIndex: 'source/index.json', sourceCount: sources.length, verifiers: [...verifiers.definitions.values()].map(d => ({ id: d.id, version: d.version,contract:d.contract||'Use the registered server-side output contract.' })) });
  } });
  return { adapter, executor, toolHost, grants, start: () => executor.start(), close: () => executor.close() };
}

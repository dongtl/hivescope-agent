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
export function createExecutionHarness(runtime, { dataDir, models, gates, verifiers, config, adapterFactory, pollMs, clock, turnTimeoutMs, capability,blobs } = {}) {
  if (!runtime.artifacts) attachArtifacts(runtime, { dataDir, verifiers,blobs });
  config={...runtime.artifacts.blobs.policy.budgets(),...config,fileIOTimeoutMs:runtime.artifacts.blobs.policy.policy.operationTimeoutMs};
  const grants = new Map();
  const resolve = context => runtime.actorFor(context);
  const scopeRepository = { async get(scopeId, context = {}) {
    const item = grants.get(context.activationId);
    if (!item || item.grant.id !== scopeId) return undefined;
    try {
      resolve({ scopeId, activationId: context.activationId }); runtime.assertFence(runtime.read(item.executionId), item.fence);
      item.workspace?.assertCurrent();
      if (context.tool === 'file.read') await item.ensureSource(context.args?.path);
      runtime.assertFence(runtime.read(item.executionId), item.fence); return item.grant;
    }
    catch { return undefined; }
  } };
  const commands = runtime.toolCommands(resolve);
  commands['hive.submitCandidate'] = async (args, context) => {
    const item = grants.get(context.activationId), actor = resolve(context);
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
  const adapter = adapterFactory ? adapterFactory({ toolHost }) : createDeepSeekAdapter({ dataRoot: join(dataDir, 'core/sessions'), config, toolHost });
  async function prepareActivation({ executionId, agent, task, fence,signal }) {
    if (capability) { const result = capability({ refresh: true }); if (!result.ready) fail(result.code || 'CAPABILITY_NOT_READY', result.issue); }
    const s = runtime.read(executionId), scope = s.scopes.find(x => x.id === task.scopeId);
    const folder = join(dataDir, 'core/workspaces', fence.attemptId), source = join(folder, 'source'), candidate = join(folder, 'candidate');
    await mkdir(source, { recursive: true }); await mkdir(candidate, { recursive: true });
    const programs = {};
    for (const d of verifiers.definitions.values()) {signal?.throwIfAborted();const command = d.prepareCommand ? await d.prepareCommand({ task, executionId, folder, candidateRoot: candidate,signal }) : d.command; if (command) programs[d.id] = command; }
    if (task.capabilities.includes('test.run') && !Object.keys(programs).length) fail('UNSUPPORTED_CAPABILITY', 'No trusted test program is registered');
    const refs = [...task.inputs];
    const sources = [];
    for (const ref of refs) {
      if (!scope.readRefs.some(r => sameRef(r, ref))) fail('SCOPE_DENIED');
      const material = runtime.artifacts.describeMaterial(ref, executionId), relative = artifactPath(ref.id + '/v' + ref.version + '/' + material.path);
      sources.push({ ref, path: 'source/' + relative, name: material.path,digest:material.digest,size:material.size });
    }
    await writeFile(join(source, 'index.json'), JSON.stringify(sources), { flag: 'wx' });
    const sourceByPath=new Map(sources.map(item=>[item.path,item])),reader=materialReader(runtime.artifacts.blobs,sources);
    const projectRefs=refs.filter(ref=>runtime.local?.index.has(ref.id));if(projectRefs.length>1)fail('AMBIGUOUS_LOCAL_WORKSPACE','每项任务请选择一个项目快照');
    const conversationId=s.execution.conversationId,inputTree=projectRefs.length?await runtime.local.inputTree(runtime,{executionId,ref:projectRefs[0],inputs:refs,signal}):null,workspace=projectRefs.length?await runtime.local.activate({conversationId,ref:projectRefs[0],activationId:fence.attemptId,signal,inputTree}):null;
    const localTools=workspace?await runtime.local.tools(workspace,{owner:fence.attemptId,candidateRoot:candidate,assertCurrent:()=>runtime.assertFence(runtime.read(executionId),fence)}):{};
    const ensureSource=async()=>{};
    function listMaterials(path) {
      if (typeof path !== 'string' || path.includes('\\') || path.includes(':') || path.split('/').some(part => ['.', '..'].includes(part))) return undefined;
      const normalized = path.replace(/\/+$/, ''); if (normalized !== 'source' && !normalized.startsWith('source/')) return undefined;
      const prefix = normalized + '/', entries = new Map();
      for (const name of ['source/index.json', ...sourceByPath.keys()]) if (name.startsWith(prefix)) {
        const rest = name.slice(prefix.length), parts = rest.split('/'); if (parts[0]) entries.set(parts[0], { name: parts[0], kind: parts.length > 1 ? 'directory' : 'file' });
      }
      return entries.size ? [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) : undefined;
    }
    grants.set(agent.activationId, { executionId, fence, sources,workspace, ensureSource, baseVersions: task.publicationBaseVersions || Object.fromEntries(s.artifacts.map(a => [a.path, a.version])), grant: { id: scope.id, activationId: agent.activationId,...localTools, readRoots: { source,...localTools.readRoots }, writeRoot: candidate, candidateRef: fence.attemptId, toolIds: scope.toolIds.filter(tool => (task.purpose !== 'team_chat' || ['document.read','file.read','file.list'].includes(tool)) && (tool !== 'test.run' || Object.keys(programs).length)), verifiers: programs, listMaterials,...reader,readDocument:async args=>(await localTools.readWorkspaceDocument?.(args))??reader.readDocument(args),filePolicy:runtime.artifacts.blobs.policy,fileTransfers:runtime.artifacts.blobs.transfers,assertCurrent:()=>{workspace?.assertCurrent();runtime.assertFence(runtime.read(executionId),fence);} } });
  }
  const instructions = 'Use only granted hive tools. file.read/list use source/ or candidate/. file.write writes candidate/. To deliver, write actual files then call hive.submitCandidate with paths (relative to candidate) and a fresh operationId for each changed submission. Independent checks decide publication; read rejected verification evidence and fix your files (max 3 failures). Delegate independent work with hive.delegate: kind="team",parentId,name,inputs[] to register a team; or kind="task",teamId,title,goal,dependencyIds[],inputs[],acceptance{},capabilities[],writeHints[] to register work. IDs and MaterialRefs come from receipts/context. hive.request commandKind can be collaboration.request, collaboration.respond, scope.share or team.message, with the documented corresponding payload. Do not invent receipt IDs. Delegation returns immediately; return from this turn instead of polling children. Do not claim completion unless publication receipt says published.';
  const executor = attachExecutor(runtime, { adapter, models, processGate: gates.processes, toolGate: gates.tools, pollMs, clock, turnTimeoutMs:turnTimeoutMs??config.turnTimeoutMs??runtime.artifacts.blobs.policy.budgets().nativeTurnTimeoutMs, prepareActivation, buildInput: ({ agent, task, context }) => {
    const { inputs, ...currentTask } = task, sources = grants.get(agent.activationId)?.sources || [];
    const peerInstructions = ' Peer request payloads: collaboration.request {fromTeamId,toTeamId,requestKind:help|share|replan|split|handoff|clarify,message,evidenceRefs:[],blocking:boolean}; collaboration.respond {requestId,requestVersion,outcome:accepted|counter|rejected|escalated,message,evidenceRefs?}; scope.share {requestId,toScopeId,refs:[]} after receiver acceptance; team.message {teamId,text}. Use your own team as the request endpoint. A blocking request yields this turn and resumes after an actual response/shared material; it cannot publish while waiting.';
    const coordination = task.purpose === 'coordination' ? ' This is a coordination turn, not a file delivery: respond to task.coordinationRequestId using the current context.requests version. When accepting a share, also explicitly share the accepted evidence to the peer scopeId listed in context.teams. A committed response/share receipt completes this coordination turn. Do not submit a candidate for it.' : task.purpose === 'team_chat' ? ' This is ordinary scoped team chat. Answer the user message in task.goal naturally using committed context and read-only sources. Your final text is recorded as this team reply. Business work may be paused or completed; do not claim to resume or complete it by chatting. No file writes or candidate submission are available for this chat turn.' : '';
    const taskInstructions=task.purpose==='team_chat'?'Use only granted file.read/list to inspect authorized sources. This turn has no organization, sharing, control, write or publication tools.':instructions+peerInstructions;
    const workspace=grants.get(agent.activationId)?.workspace;
    return JSON.stringify({ instructions: taskInstructions + fileInstructions + coordination + replyLanguageHint(task.locale??context.execution?.locale) + ' source/index.json contains the complete authorized material catalog; sources is a preview. Read material paths on demand with file.read. Verifier contracts below describe the actual registered checks. If localWorkspace is present, workspace/ is YOUR independent copy of the pinned project. Edit it using file.write or authorized terminal.run; hive.submitCandidate includes all workspace changes, including deletions, as well as candidate files. Do not duplicate the same output path in both. Delegate the exact workspaceRef only to tasks that need project access. Terminal command success is a log, not independent verification. Original directories change only through a reviewed or verified writeback receipt.' + (task.purpose==='team_chat'?'':' When delegating independent work, pin only the matching original sources/tests in each task and use its applicable registered verification contract.'),localWorkspace:workspace?{path:'workspace',ref:workspace.ref,connectionId:workspace.connectionId,allowCommands:workspace.allowCommands,autoApply:workspace.autoApply}:null, task: { ...currentTask, inputRefsPreview: inputs.slice(0, 40), inputCount: inputs.length }, candidateRef: task.attemptId, context, sources: sources.slice(0, 40), sourceIndex: 'source/index.json', sourceCount: sources.length, verifiers: [...verifiers.definitions.values()].map(d => ({ id: d.id, version: d.version,contract:d.contract||'Use the registered server-side output contract.' })) });
  } });
  return { adapter, executor, toolHost, grants, start: () => executor.start(), close: () => executor.close() };
}

import { readFile, writeFile, mkdir, mkdtemp, rm, readdir, lstat, open } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {Readable} from 'node:stream';
import {createHash,randomUUID} from 'node:crypto';
import {fingerprint} from '../artifacts/store.mjs';
import {FilePolicy} from '../files/policy.mjs';
import {FileTransfers} from '../files/transfers.mjs';
import { artifactPath, bytesDigest } from '../artifacts/store.mjs';
import { sameRef } from '../core/scopes.mjs';
import { fail } from '../core/contracts.mjs';

const program = fileURLToPath(import.meta.url);
const cleanEnv = () => Object.fromEntries(['SystemRoot','WINDIR','PATH','PATHEXT','TEMP','TMP','LANG','LC_ALL'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
async function candidateFiles(root, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    if(entry.name==='.git'||entry.name.startsWith('.hivescope-'))continue;
    const path = artifactPath(prefix + entry.name);
    if (entry.isSymbolicLink()) fail('SCOPE_DENIED');
    if (entry.isDirectory()) files.push(...await candidateFiles(root, path + '/'));
    else if (entry.isFile()) files.push({ path, filePath: join(root, path) });
    if (files.length > 500) fail('ARTIFACT_LIMIT');
  }
  return files;
}
export async function checkWorkspace({ baselines, tests, protectedPaths=[], candidate, scratchRoot,blobs,signal,runCheck }) {
  await mkdir(scratchRoot, { recursive: true });
  const root = await mkdtemp(join(scratchRoot, 'check-'));
  try {
    const policy=blobs?.policy||new FilePolicy(scratchRoot),transfers=blobs?.transfers||new FileTransfers({dataDir:scratchRoot,policy});
    const baselineMap=new Map();
    for(const f of baselines){const path=artifactPath(f.path),key=path.toLowerCase();if(baselineMap.has(key)&&baselineMap.get(key).digest!==f.digest)fail('AMBIGUOUS_MATERIAL_PATH');baselineMap.set(key,{...f,path});}
    const testKeys=new Set([...tests,...protectedPaths].map(p=>artifactPath(p).toLowerCase()));
    if(!tests.length||tests.some(p=>!baselineMap.has(p.toLowerCase())))fail('CHECKER_NOT_FOUND');
    for(const f of baselineMap.values()){const result=await copyDescriptor(f,join(root,f.path),{transfers,signal});if(result.digest!==f.digest)fail('BLOB_INTEGRITY');}
    const output=candidate.files||await candidateFiles(candidate.root),seen=new Set();let size=0;
    for(const file of output){if(file.workspaceDelta)continue;const path=artifactPath(file.path),key=path.toLowerCase();if(seen.has(key))fail('INVALID_CANDIDATE');seen.add(key);
      const result=await copyDescriptor(file,join(root,path),{transfers,signal});size+=result.size;
      if(!Number.isSafeInteger(size)||policy.policy.maxArtifactFileBytes!==null&&result.size>policy.policy.maxArtifactFileBytes||policy.policy.maxCandidateBytes!==null&&size>policy.policy.maxCandidateBytes)fail('ARTIFACT_LIMIT');
      if(file.digest&&result.digest!==file.digest)fail('BLOB_INTEGRITY');
      if(testKeys.has(key)&&result.digest!==baselineMap.get(key).digest)return {passed:false,error:'CHECKER_TAMPERED'};
    }
    const deletions=candidate.deletions||(candidate.fullWorkspace?[...baselineMap.values()].filter(f=>!seen.has(f.path.toLowerCase())).map(f=>f.path):[]);
    for(const deleted of deletions){const path=artifactPath(deleted);if(testKeys.has(path.toLowerCase()))return {passed:false,error:'CHECKER_TAMPERED'};await (await import('node:fs/promises')).unlink(join(root,path)).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    signal?.throwIfAborted();
    if(runCheck)return await runCheck({root,tests,signal});
    return await new Promise(resolveResult => {
      const proc = spawn(process.execPath, ['--test', '--test-isolation=none', ...tests.map(path=>'./'+path)], { cwd: root, env: cleanEnv(), shell: false, windowsHide: true,signal, stdio: ['ignore','pipe','pipe'] });
      let output = '', error, timedOut = false, limited = false;
      const timeout = setTimeout(() => { timedOut = true; proc.kill(); }, 20000);
      const collect = chunk => { output += chunk.toString(); if (Buffer.byteLength(output) > 65536) { limited = true; proc.kill(); output = output.slice(0, 16000); } };
      proc.stdout.on('data', collect); proc.stderr.on('data', collect); proc.on('error', e => { error = e; });
      proc.on('close', exitCode => { clearTimeout(timeout); resolveResult({ passed: exitCode === 0 && !error && !timedOut && !limited, exitCode, output, ...(error || timedOut || limited ? { error: timedOut ? 'CHECK_TIMEOUT' : limited ? 'OUTPUT_LIMIT' : 'CHECK_PROCESS_FAILED' } : {}) }); });
    });
  } finally { if (dirname(root) === resolve(scratchRoot) && root.startsWith(join(resolve(scratchRoot), 'check-'))) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}
async function copyDescriptor(file,target,{transfers,signal}){
 const source=file.filePath||file.blobPath,content=file.content;let input,before,sourceHandle;
 if(content!==undefined)input=Readable.from([Buffer.isBuffer(content)?content:Buffer.from(content)]);
 else{before=await lstat(source);if(!before.isFile()||before.isSymbolicLink())fail('SCOPE_DENIED');sourceHandle=await open(source,'r');if(fingerprint(await sourceHandle.stat())!==fingerprint(before)){await sourceHandle.close();fail('FILE_CHANGED');}input=sourceHandle.createReadStream({autoClose:false});}
 const size=before?.size??Buffer.byteLength(content);let lease,handle;const abort=()=>input.destroy?.(lease.signal.reason);const hash=createHash('sha256');
 try{lease=await transfers.begin({bytes:size,signal});lease.signal.addEventListener('abort',abort,{once:true});await mkdir(dirname(target),{recursive:true});handle=await open(target,'w');for await(const chunk of input){lease.signal.throwIfAborted();await handle.writeFile(chunk);hash.update(chunk);lease.progress(chunk.length);}await handle.sync();if(before&&(fingerprint(await sourceHandle.stat())!==fingerprint(before)||fingerprint(await lstat(source))!==fingerprint(before)))fail('FILE_CHANGED');return {size,digest:hash.digest('hex')};}
 finally{lease?.signal.removeEventListener('abort',abort);input.destroy?.();await handle?.close();await sourceHandle?.close();lease?.release();}
}
export function createWorkspaceVerifier({ runtime, dataDir }) {
  const scratchRoot = resolve(dataDir, 'core/checks/runs');
  function connectedRef(task){
    if(task.acceptance.workspaceRef)return task.acceptance.workspaceRef;
    const refs=task.inputs.filter(ref=>runtime.local?.index.has(ref.id));
    if(refs.length>1)fail('AMBIGUOUS_WORKSPACE_INPUT','Choose an explicit project snapshot for uploaded acceptance checks');
    return refs[0];
  }
  async function configuration(task, executionId) {
    const tests = task.acceptance.testRefs || [],support=task.acceptance.supportRefs||[];
    const sources=new Map(),rank={attachment:0,candidate:1,artifact:2};
    const projectRef=connectedRef(task);let projectTests=[];
    if(projectRef){runtime.local.commandPermission(runtime.read(executionId).execution.conversationId,runtime.local.index.get(projectRef.id).connectionId);if(task.acceptance.testPaths?.length)runtime.local.projectTests(runtime.read(executionId).execution.conversationId,projectRef,task.acceptance.testPaths);if(!task.inputs.some(r=>sameRef(r,projectRef)))fail('SCOPE_DENIED');const manifest=await runtime.local.manifest(projectRef),tree=await runtime.local.inputTree(runtime,{executionId,ref:projectRef,inputs:task.inputs});for(const f of tree.files)sources.set(f.path.toLowerCase(),{...f,blobPath:runtime.artifacts.blobs.path(f.digest),priority:-1});projectTests=(task.acceptance.testPaths||[]).map(artifactPath).map(path=>{const f=manifest.files.find(f=>f.path===path);if(!f)fail('CHECKER_NOT_FOUND');return {...f,blobPath:runtime.artifacts.blobs.path(f.digest)};});}
    for(const ref of task.inputs){
      if(runtime.local?.index.has(ref.id)||projectRef&&ref.kind==='artifact'||runtime.artifacts.describeMaterial(ref,executionId).workspaceDelta)continue;
      const material=runtime.artifacts.describeMaterial(ref,executionId),path=artifactPath(material.path),key=path.toLowerCase(),previous=sources.get(key),priority=rank[ref.kind]??-1;
      const entry={path,digest:material.digest,blobPath:runtime.artifacts.blobs.path(material.digest),ref,priority};
      if(projectRef&&previous&&previous.digest!==entry.digest)fail('AMBIGUOUS_MATERIAL_PATH','Uploaded source differs from the effective native project file: '+path);
      if(!previous||priority>previous.priority||priority===previous.priority&&ref.id===previous.ref.id&&ref.version>previous.ref.version)sources.set(key,entry);
      else if(priority===previous.priority&&ref.id!==previous.ref.id&&ref.digest!==previous.ref.digest)fail('AMBIGUOUS_MATERIAL_PATH');
    }
    const testPaths=tests.map(ref=>{
      if(!task.inputs.some(r=>sameRef(r,ref)))fail('SCOPE_DENIED');
      const material=runtime.artifacts.describeMaterial(ref,executionId),path=artifactPath(material.path);
      sources.set(path.toLowerCase(),{path,digest:material.digest,blobPath:runtime.artifacts.blobs.path(material.digest)});return path;
    });
    const protectedPaths=support.map(ref=>{if(!task.inputs.some(r=>sameRef(r,ref)))fail('SCOPE_DENIED');const m=runtime.artifacts.describeMaterial(ref,executionId),path=artifactPath(m.path);sources.set(path.toLowerCase(),{path,digest:m.digest,blobPath:runtime.artifacts.blobs.path(m.digest)});return path;});
    for(const f of projectTests)sources.set(f.path.toLowerCase(),f);
    const runCheck=projectRef?async({root,tests,signal})=>{const conversationId=runtime.read(executionId).execution.conversationId,c=runtime.local.projectTests(conversationId,projectRef,tests),quote=arg=>process.platform==='win32'?"'"+arg.replaceAll("'","''")+"'":"'"+arg.replaceAll("'","'\\''")+"'",command=(process.platform==='win32'?'& ':'')+[process.execPath,'--test','--test-isolation=none',...tests.map(p=>'./'+p)].map(quote).join(' '),workspace={root,conversationId,connectionId:c.id,allowCommands:true,assertCurrent:()=>runtime.local.commandPermission(conversationId,c.id)},result=await runtime.local.terminal.run({workspace,owner:'verify_'+task.attemptId,operationId:randomUUID(),command,timeoutMs:20000,signal});return {passed:result.exitCode===0&&!result.cancelled&&!result.timedOut&&!result.errorCode,exitCode:result.exitCode,output:result.stdout+result.stderr,logPath:result.logPath,...(result.errorCode||result.timedOut?{error:result.errorCode||'CHECK_TIMEOUT'}:{})};}:undefined;
    return { baselines:[...sources.values()].map(({path,digest,blobPath})=>({path,digest,blobPath})), tests:[...testPaths,...projectTests.map(f=>f.path)], protectedPaths,scratchRoot,runCheck };
  }
  return { id: 'workspace-tests', version: '2',
    conversationSpec: { kind:'node-tests',description:'Run immutable uploaded Node.js tests against delivered source files. Choose the uploaded .test/.spec JS files; optionally freeze helper/config inputs through supportAttachmentIds.',example:{kind:'node-tests',testAttachmentIds:['uploaded-test-id'],description:'通过上传时的原始测试'} },
    contract: 'acceptance={verifierId:"workspace-tests",testRefs:[exact original test MaterialRefs],supportRefs:[immutable helper/config MaterialRefs]}. Tests must be declared inputs. A delegated task can select only its matching original testRefs and source inputs. Write fixed modules under their original portable filenames in candidate/. Do not alter original test files. Other declared source inputs form the test workspace baseline. test.run accepts verifierId workspace-tests and current candidateRef. Independent publication re-runs the pinned original tests.',
    materialRefs: acceptance => [...(acceptance.testRefs||[]),...(acceptance.supportRefs||[]),...(acceptance.workspaceRef?[acceptance.workspaceRef]:[])],
    supports: (_candidate, acceptance) => Array.isArray(acceptance.testRefs) && acceptance.testRefs.length > 0||!!acceptance.workspaceRef&&acceptance.testPaths?.length>0,
    fingerprint: async () => bytesDigest(await readFile(program)),
    async prepareCommand({ task, executionId, folder, candidateRoot,signal }) {
      if (task.acceptance.verifierId !== 'workspace-tests') return null;
      const projectRef=connectedRef(task),workspace=projectRef?await runtime.local.activate({conversationId:runtime.read(executionId).execution.conversationId,ref:projectRef,activationId:task.attemptId,signal,inputTree:await runtime.local.inputTree(runtime,{executionId,ref:projectRef,inputs:task.inputs,signal})}):null;
      const config = { ...await configuration(task, executionId), candidate: { root: workspace?.root||candidateRoot,fullWorkspace:!!workspace } }, configPath = join(folder, 'checker.json');
      await writeFile(configPath, JSON.stringify(config), { flag: 'wx' });
      return { executable: process.execPath, args: [program, configPath],run:async({signal})=>{let candidate=config.candidate;if(workspace){const changes=await runtime.local.activations.changes(workspace,{signal}),files=[...changes.filter(c=>c.digest).map(c=>({path:c.path,filePath:c.filePath})),...await candidateFiles(candidateRoot)],seen=new Set();for(const f of files){const key=f.path.toLowerCase();if(seen.has(key))fail('AMBIGUOUS_MATERIAL_PATH');seen.add(key);}candidate={files,deletions:changes.filter(c=>c.action==='delete').map(c=>c.path)};}const result=await checkWorkspace({...config,candidate,blobs:runtime.artifacts.blobs,signal});return {exitCode:result.passed?0:1,stdout:JSON.stringify(result),stderr:''};} };
    },
    async verify({ candidate, task,signal }) {
      return checkWorkspace({ ...await configuration(task, candidate.executionId),blobs:runtime.artifacts.blobs,signal, candidate: { files: candidate.files.map(f => ({ ...f, blobPath: runtime.artifacts.blobs.path(f.digest) })),deletions:candidate.localChangeSet?.changes.filter(c=>c.action==='delete').map(c=>c.path)||[] } });
    },
  };
}
if (process.argv[1] && resolve(process.argv[1]) === program) {
  try { const result = await checkWorkspace(JSON.parse(await readFile(process.argv[2], 'utf8'))); process.stdout.write(JSON.stringify(result)); process.exitCode = result.passed ? 0 : 1; }
  catch (error) { process.stdout.write(JSON.stringify({ passed: false, error: error.code || 'VERIFIER_FAILED' })); process.exitCode = 1; }
}

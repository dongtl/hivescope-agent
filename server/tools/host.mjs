import { open, mkdir, writeFile, rename, readdir, unlink, stat, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolveScopedPath, scopeError } from './scope.mjs';
import {writeCandidateFile} from '../files/write.mjs';

const canonical = (value) => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const digestOf = (value) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const publicReceipt = ({ callId, state, outputRef = null, resultSummary, startedAt, finishedAt = null }) => ({ callId, state, outputRef, resultSummary, startedAt, finishedAt });
const bad = (message) => scopeError('INVALID_TOOL_INPUT', message);
const keysOnly = (args, keys) => {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some((key) => !keys.includes(key))) throw bad('Unsupported tool arguments');
};

function runVerifier(definition, cwd, signal) {
  if(definition.run)return definition.run({cwd,signal});
  return new Promise((resolve, reject) => {
    const env = {};
    for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) if (process.env[name]) env[name] = process.env[name];
    env.PYTHONUTF8 = '1';
    env.CANDIDATE_ROOT = cwd;
    const proc = spawn(definition.executable, definition.args ?? [], {
      cwd, env, shell: false, windowsHide: true,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', tooLarge = false, processError;
    const collect = (key) => (chunk) => {
      if (key === 'stdout') stdout += chunk; else stderr += chunk;
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 65536) { tooLarge = true; proc.kill(); }
    };
    proc.stdout.setEncoding('utf8').on('data', collect('stdout'));
    proc.stderr.setEncoding('utf8').on('data', collect('stderr'));
    proc.once('error', (error) => { processError = error; });
    proc.once('close', (exitCode, stoppedBy) => {
      if (processError) return reject(processError);
      if (tooLarge) return reject(scopeError('OUTPUT_LIMIT', 'Verifier output exceeded its limit'));
      resolve({ exitCode, stoppedBy, stdout, stderr });
    });
  });
}

/** A trusted repository resolves grants; model inputs never select host roots or commands. */
export function createToolHost({ scopeRepository, receipts, commands }) {
  const inFlight = new Map();
  async function execute(call) {
    const { callId, activationId, scopeId, requestId, tool, args, signal } = call;
    const key = JSON.stringify([scopeId, activationId, callId]);
    const digest = digestOf({ tool, args });
    const previous = await receipts.get(key);
    if (previous) {
      if (previous.digest !== digest) return publicReceipt({ callId, state: 'failed', startedAt: previous.startedAt, finishedAt: Date.now(), resultSummary: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Call ID was reused with different arguments' } } });
      return publicReceipt(previous.state === 'started' ? { ...previous, state: 'unknown', resultSummary: { error: { code: 'EFFECT_UNKNOWN', message: 'Previous tool started without a terminal receipt; reconcile before retrying' } } } : previous);
    }
    const entry = { callId, activationId, scopeId, requestId, tool, digest, operationIdentity:{tool,...(typeof args?.path==='string'?{path:args.path}:{}),...(typeof args?.cwd==='string'?{cwd:args.cwd}:{})}, state: 'started', startedAt: Date.now(), resultSummary: null };
    await receipts.set(key, entry);
    try {
      const grant = await scopeRepository.get(scopeId, { activationId, requestId, tool, args });
      if (!grant || grant.activationId !== activationId || !grant.toolIds?.includes(tool)) throw scopeError('SCOPE_DENIED', 'Tool or activation is outside its grant');
      if (signal?.aborted) throw scopeError('CANCELLED', 'Tool was cancelled before admission');
      let result;
      if(tool==='document.read'){keysOnly(args,['path','view','page','offset','length','limit']);result=await grant.readDocument?.({...args,signal});if(result===undefined)throw scopeError('SCOPE_DENIED','Document is outside the current grant');}
      else if (tool === 'file.read') {
        keysOnly(args, ['path', 'offset', 'length','view','cursor','limit']);
        if(args.view!==undefined&&args.view!=='partitions'||args.view==='partitions'&&(args.offset!==undefined||args.length!==undefined)||args.view!=='partitions'&&(args.cursor!==undefined||args.limit!==undefined))throw bad('Invalid read view');
        const cursor=args.cursor??0,limit=args.limit??32;if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1||limit>32)throw bad('Invalid partition page');
        const offset = args.offset ?? 0, length = args.length ?? 65536;
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 4 || length > 65536) throw bad('Invalid read range');
        // A trusted grant may own a virtual file; tool permission and byte limits still apply.
        const virtual=await grant.readVirtualFile?.({path:args.path,offset,length,view:args.view,cursor,limit,signal});
        if(virtual!==undefined)result=virtual;
        else {
        if(args.view==='partitions')throw bad('Record metadata is only available for registered source material');
        const path = await resolveScopedPath(grant, args.path, 'read');
        const file = await open(path, 'r');
        try {
          const { size } = await file.stat();
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await file.read(buffer, 0, length, offset);
          const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytesRead), { stream: offset + bytesRead < size });
          const nextOffset = offset + Buffer.byteLength(content, 'utf8');
          result = { content, nextOffset, eof: nextOffset >= size, size };
        } finally { await file.close(); }
        }
      } else if (tool === 'file.list') {
        keysOnly(args, ['path']);
        const directoryPath=typeof args.path==='string'&&/[\\/]$/.test(args.path)?args.path.slice(0,-1):args.path;
        const virtual = grant.listMaterials?.(directoryPath);
        if (virtual) result = { entries: virtual.slice(0, 500), hasMore: virtual.length > 500 };
        else {
          const path = await resolveScopedPath(grant, directoryPath, 'read');
          result = { entries: (await readdir(path, { withFileTypes: true })).slice(0, 500).map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'link' : 'file' })) };
        }
      } else if (tool === 'file.write') {
        keysOnly(args, ['path', 'content','sourceParts']);
        result = await writeCandidateFile(grant,args,{signal});
      } else if (tool === 'terminal.run') {
        keysOnly(args,['command','cwd','timeoutMs']);
        if(!grant.runTerminal)throw scopeError('WORKSPACE_REQUIRED','请先连接本地项目并授权命令');
        result=await grant.runTerminal({...args,signal,operationId:callId});
        if(result.cancelled||result.timedOut||result.errorCode||result.exitCode!==0)entry.state='failed';
      } else if (tool === 'test.run') {
        keysOnly(args, ['verifierId', 'candidateRef']);
        const definition = grant.verifiers?.[args.verifierId];
        if (!definition || args.candidateRef !== grant.candidateRef) throw scopeError('SCOPE_DENIED', 'Verifier or candidate is not registered');
        const cwd = await resolveScopedPath(grant, 'candidate', 'read');
        result = await runVerifier(definition, cwd, signal);
        if (result.exitCode !== 0) entry.state = 'failed';
      } else if (typeof commands?.[tool] === 'function') {
        result = await commands[tool](args, { activationId, scopeId, requestId, callId, signal });
      } else { throw scopeError('UNKNOWN_TOOL', 'Tool is not implemented'); }
      entry.resultSummary = result;
      if (entry.state === 'started') entry.state = 'succeeded';
    } catch (error) {
      entry.state = error.name === 'AbortError' || ['OUTPUT_LIMIT','RECONCILE_REQUIRED','EFFECT_UNKNOWN'].includes(error.code) ? 'unknown' : 'failed';
      entry.resultSummary = { error: { code: error.code ?? 'TOOL_FAILED', message: error.code ? error.message : 'Tool operation failed' } };
    }
    entry.finishedAt = Date.now();
    await receipts.set(key, { ...entry });
    return publicReceipt(entry);
  }
  return {
    async describe({ scopeId, activationId }) {
      const grant = await scopeRepository.get(scopeId, { activationId });
      return grant?.activationId === activationId ? [...grant.toolIds] : [];
    },
    invoke(call) {
      if (!call || ['callId', 'activationId', 'scopeId', 'requestId', 'tool'].some((key) => typeof call[key] !== 'string' || !call[key] || call[key].length > 128)) return Promise.reject(bad('Invalid tool identity'));
      const key = JSON.stringify([call.scopeId, call.activationId, call.callId]);
      // Check the digest even for concurrent duplicates with a reused ID.
      const active = inFlight.get(key);
      if (active) return active.promise.then(() => execute(call));
      const promise = Promise.resolve().then(() => execute(call));
      inFlight.set(key, { promise, activationId: call.activationId, requestId: call.requestId });
      return promise.finally(() => { inFlight.delete(key); });
    },
    pending({ activationId, requestId }) {
      return [...inFlight.entries()].filter(([, item]) => item.activationId === activationId && item.requestId === requestId).map(([key]) => key);
    },
  };
}

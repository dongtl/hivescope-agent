import { readFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { bytesDigest, artifactPath } from '../artifacts/store.mjs';
export function createNodeVerifier({ id = 'node-tests', version = '1', script, tempRoot = resolve('data/core/verifiers') }) {
  const trustedScript = resolve(script);
  return { id, version, command: { executable: process.execPath, args: [trustedScript] }, supports: candidate => candidate.files.some(f => /\.(js|cjs|mjs|json)$/.test(f.path)), fingerprint: async () => bytesDigest(await readFile(trustedScript)),
    async verify({ candidate, readFile: readCandidate }) {
      await mkdir(tempRoot, { recursive: true }); const folder = await mkdtemp(join(tempRoot, 'candidate-'));
      try {
        for (const f of candidate.files) { const path = join(folder, artifactPath(f.path)); await mkdir(dirname(path), { recursive: true }); await writeFile(path, await readCandidate(f.path), { flag: 'wx' }); }
        const env = { CANDIDATE_ROOT: folder };
        for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[key]) env[key] = process.env[key];
        return await new Promise(resolveResult => {
          const proc = spawn(process.execPath, [trustedScript], { cwd: folder, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(30000) });
          let stdout = '', stderr = '', failure, overflow = false;
          const collect = kind => chunk => {
            if (kind === 'out') stdout += chunk; else stderr += chunk;
            if (stdout.length + stderr.length > 65536) { overflow = true; proc.kill(); }
          };
          proc.stdout.on('data', collect('out')); proc.stderr.on('data', collect('err')); proc.on('error', e => { failure = e.code || e.name; });
          proc.on('close', exitCode => resolveResult({ passed: !failure && !overflow && exitCode === 0, exitCode, stdout: stdout.slice(0, 32768), stderr: stderr.slice(0, 32768), error: failure || (overflow ? 'OUTPUT_LIMIT' : null) }));
        });
      } finally { if (dirname(folder) === resolve(tempRoot) && folder.startsWith(join(resolve(tempRoot), 'candidate-'))) await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    },
  };
}

import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { Runtime, CoreStore, VerifierRegistry, createResourceGates, createExecutionHarness } from '../server/core/index.mjs';
import { Store } from '../server/store.mjs';
import { ModelGate } from '../server/model-gate.mjs';
import {harnessBoundary} from '../server/harness/configuration.mjs';

/** Embedders register trusted checkers; the runtime has no web or business template dependency. */
export async function createEmbeddedHive({ dataDir, definitions = [], modelSlots = 2,config={},permissions={mode:'embedded'},capability,adapterFactory }={}) {
  dataDir = resolve(dataDir); await mkdir(dataDir, { recursive: true });
  const boundary=harnessBoundary({dataDir,config,permissions,capability});boundary.readiness({refresh:true});
  const store = new Store(join(dataDir, 'hive.sqlite')), repository = new CoreStore(store), runtime = new Runtime({ repository });
  const models = new ModelGate(modelSlots), gates = createResourceGates({ models, processLimit: modelSlots, toolLimit: 4 });
  const verifiers = new VerifierRegistry();let closed=false,closing;
  const close=()=>{if(closed)return Promise.resolve();if(closing)return closing;closing=(async()=>{await runtime.close();const blobs=runtime.artifacts?.blobs;if(blobs){await Promise.all([blobs.documents.close(),blobs.transfers.close()]);await blobs.policy.close();}gates.close();models.close();store.close();closed=true;})();void closing.catch(()=>{closing=null;});return closing;};
  try { definitions.forEach(d => verifiers.register(d)); createExecutionHarness(runtime, { dataDir, models, gates, verifiers,config:boundary.config,permissions,capability:boundary.capability,adapterFactory });for (const execution of repository.list('execution')) await runtime.reconcileExecution(execution.id); await runtime.executor.start(); }
  catch (error) { await close(); throw error; }
  const command = (kind, payload) => runtime.command({ commandId: randomUUID(), actor: { kind: 'human', id: 'embedder', scopeId: 'embedded-owner' }, kind, payload });
  return { runtime, repository, command, close };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv.includes('--run')) console.log('Import createEmbeddedHive({dataDir,definitions}) or pass --run <goal> to use the configured real model.');
  else {
    try { loadEnvFile(process.env.HIVE_ENV_FILE || '.env'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const hive = await createEmbeddedHive({ dataDir: process.env.HIVE_DATA_DIR || 'data/embedded', definitions: [{
      id: 'json-fields', version: '1', supports: (_candidate, acceptance) => typeof acceptance.outputPath === 'string' && Array.isArray(acceptance.requiredFields),
      contract: 'Write result.json containing the required answer field, then submit it. This checks JSON structure only, not factual correctness.',
      async verify({ acceptance, readFile }) { try { const value = JSON.parse((await readFile(acceptance.outputPath)).toString()); return { passed: acceptance.requiredFields.every(key => typeof value[key] === 'string' && value[key].trim().length > 0) }; } catch { return { passed: false, error: 'INVALID_JSON_OUTPUT' }; } },
    }] });
    try {
      const conversationId = (await hive.command('conversation.create', { title: '嵌入示例' })).result.conversationId;
      const goal = process.argv.slice(process.argv.indexOf('--run') + 1).join(' ') || '给出三条清晰的工作建议，写入 result.json 的 answer 字符串。';
      const receipt = await hive.command('execution.start', { conversationId, goal, inputs: [], acceptance: { verifierId: 'json-fields', outputPath: 'result.json', requiredFields: ['answer'] } });
      console.log(JSON.stringify(receipt));
      const executionId = receipt.result.executionId, deadline = Date.now() + 180000;
      while (Date.now() < deadline) { const snapshot = hive.runtime.read(executionId); if (snapshot.execution.status === 'completed' || snapshot.tasks.every(t => ['blocked', 'unknown', 'unverified', 'awaiting_submission'].includes(t.status))) { console.log(JSON.stringify({ status: snapshot.execution.status, tasks: snapshot.tasks.map(({ title, status }) => ({ title, status })), artifacts: snapshot.artifacts.map(({ path, digest }) => ({ path, digest })) })); break; } await new Promise(r => setTimeout(r, 100)); }
    } finally { await hive.close(); }
  }
}

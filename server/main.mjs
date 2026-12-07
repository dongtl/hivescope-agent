import {localizedErrorResponse} from './i18n.mjs';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from 'node:process';
import { harnessConfiguration } from './harness.mjs';
import { Swarm, maximumTasks, maximumCapacity } from './swarm.mjs';
import { once } from 'node:events';
import { maximumModules, scenarioGoal } from './scenario.mjs';
import { createCoordinator } from './coordinator.mjs';
import { Runtime } from './core/runtime.mjs';
import { createExecutionHarness } from './harness/execution.mjs';
import { ConversationService } from './conversations/service.mjs';
import { VerifierRegistry } from './verifiers/registry.mjs';
import { createCsvVerifier } from './verifiers/csv.mjs';
import { createWorkspaceVerifier } from './verifiers/workspace-tests.mjs';
import {harnessBoundary} from './harness/configuration.mjs';
import { ArtifactStore } from './artifacts/store.mjs';
import { handleCoreRequest } from './http/core.mjs';
import { handleWorkspaceRequest } from './http/workspace.mjs';
import { WorkspaceRecords } from './workspace/records.mjs';
import { ProjectService } from './projects/service.mjs';
import { handleProjectRequest } from './http/projects.mjs';
import {FilePolicy} from './files/policy.mjs';
import {FileTransfers} from './files/transfers.mjs';
import {handleFileRequest} from './http/files.mjs';
import {recoverFileStaging} from './files/write.mjs';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(project, 'dist');
const json = (res, status, data) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(localizedErrorResponse(res.req,status,data)));
};
const listItem = ({ id, name, status, mode, createdAt, updatedAt }) => ({
  id,
  name,
  status,
  mode,
  createdAt,
  updatedAt,
});
async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    throw Error('请求应使用 JSON');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1048576) throw Error('请求过大');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value;
  } catch {}
  throw Error('请求正文无效');
}
const safeLocal = (authority) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(
      new URL('http://' + authority).hostname,
    );
  } catch {
    return false;
  }
};
export function createApp(options = {}) {
  const modelConfig = harnessConfiguration();
  const { conversationOptions = {}, coreOptions = {}, ...legacyOptions } = options;
  const dataDir = options.dataDir || process.env.HIVE_DATA_DIR || join(project, 'data');
  const filePolicy=new FilePolicy(dataDir,{...options.fileOptions,overrides:{...options.fileOptions?.overrides,...conversationOptions.attachmentOptions}});
  const fileTransfers=new FileTransfers({dataDir,policy:filePolicy,diskProbe:options.fileOptions?.diskProbe});
  const baseConfig={model:modelConfig.model,...(process.env.DEEPSEEK_BASE_URL?{baseUrl:process.env.DEEPSEEK_BASE_URL}:{})},conversationConfig={...baseConfig,...conversationOptions.config},coreConfig={...baseConfig,...coreOptions.config};
  const capability = harnessBoundary({dataDir,config:conversationConfig,permissions:{mode:'conversation'},capability:conversationOptions.capability}).capability;
  const coreCapability=coreOptions.capability||conversationOptions.capability||harnessBoundary({dataDir,config:coreConfig,permissions:coreOptions.permissions||{mode:'conversation'}}).capability;
  const blobs = new ArtifactStore(dataDir,{policy:filePolicy,transfers:fileTransfers}), verifiers = new VerifierRegistry().register(createCsvVerifier({ openSource: (ref,options) => blobs.openStream(ref.digest,options) }));
  const coordinator = createCoordinator({ dataDir, legacyOptions: {
    harness: modelConfig.ready,
    workerLimit: Number(process.env.HIVE_MAX_WORKERS || 16),
    modelConcurrency: Number(process.env.HIVE_MODEL_CONCURRENCY || 8),
    model: modelConfig.model,
    ...legacyOptions,
  }, coreFactory: ({ repository, models, gates }) => {
    const runtime = new Runtime({ repository });
    verifiers.register(createWorkspaceVerifier({ runtime, dataDir }));
    createExecutionHarness(runtime, { dataDir, models, gates, verifiers,blobs, permissions:{mode:'conversation'},...coreOptions,config:coreConfig,capability:coreCapability });
    return runtime;
  } });
  const swarm = coordinator.legacy;
  coordinator.filePolicy=filePolicy;coordinator.fileTransfers=fileTransfers;coordinator.addService({async close(){await coordinator.conversations?.local.close();await Promise.all([blobs.documents.close(),fileTransfers.close()]);await filePolicy.close();}});
  coordinator.conversations = new ConversationService({ runtime: coordinator.core, models: coordinator.models, gates: coordinator.gates, dataDir, verifiers, capability,blobs,filePolicy,fileTransfers,...conversationOptions,config:conversationConfig });
  coordinator.addService(coordinator.conversations);coordinator.core.local=coordinator.conversations.local;coordinator.addService(coordinator.conversations.local);
  coordinator.workspace=new WorkspaceRecords(coordinator);
  coordinator.conversations.workspace=coordinator.workspace;
  coordinator.core.workspace=coordinator.workspace;
  swarm.workspace=coordinator.workspace;
  coordinator.projects=new ProjectService({coordinator});
  coordinator.conversations.projects=coordinator.projects;
  coordinator.ready = (async () => { for (const execution of coordinator.core.repository.list('execution')) await coordinator.core.reconcileExecution(execution.id); await recoverFileStaging(dataDir);await coordinator.conversations.local.recover();await coordinator.conversations.recover(); await coordinator.core.executor.start(); })();
  void coordinator.ready.catch(error => { coordinator.startIssue = error.code || 'RECOVERY_REQUIRED'; });
  const streams = new Set();
  const server = http.createServer(async (req, res) => {
    try {
      if (!safeLocal(req.headers.host))
        return json(res, 403, { error: '服务只接受本机访问' });
      if (req.method === 'POST' && req.headers.origin) {
        const origin = new URL(req.headers.origin);
        if (!safeLocal(origin.host) || origin.protocol !== 'http:'||origin.host!==req.headers.host)
          return json(res, 403, { error: '来源不受支持' });
      }
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      if(await handleProjectRequest({req,res,url,coordinator,streams}))return;
      if(await handleFileRequest({req,res,url,coordinator}))return;
      if (await handleWorkspaceRequest({ req, res, url, coordinator })) return;
      if (await handleCoreRequest({ req, res, url, coordinator, streams })) return;
      if (parts[0] !== 'api') {
        if (req.method !== 'GET')
          return json(res, 405, { error: '方法不受支持' });
        const path = resolve(
          dist,
          '.' +
            decodeURIComponent(
              url.pathname === '/' ? '/index.html' : url.pathname,
            ),
        );
        if (
          !path.startsWith(dist + sep) ||
          !existsSync(path) ||
          !statSync(path).isFile()
        )
          return json(res, 404, { error: '页面不存在，请先构建前端' });
        const types = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.svg': 'image/svg+xml',
        };
        res.writeHead(200, {
          'Content-Type': types[extname(path)] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(readFileSync(path));
        return;
      }
      if (url.pathname === '/api/config' && req.method === 'GET')
        return json(res, 200, {
          harness: swarm.harness,
          model: swarm.model,
          modelIssue: swarm.harness
            ? null
            : modelConfig.issue || '模型执行尚未配置',
          workflows: ['brief', 'migration'],
          chat: true,
          maximumModules,
          maximumTasks,
          maximumCapacity,
          workerLimit: swarm.workerLimit,
          modelConcurrency: swarm.models.limit,
          goal: scenarioGoal,
          v2: coordinator.conversations.capability(),
          files:filePolicy.snapshot(),
        });
      if (parts[1] !== 'runs') return json(res, 404, { error: '接口不存在' });
      if (parts.length === 2) {
        if (req.method === 'GET')
          return json(
            res,
            200,
            [...swarm.runs.values()]
              .filter(r=>!coordinator.workspace.isDeleted('run',r.id))
              .sort((a, b) => b.createdAt - a.createdAt)
              .map(listItem),
          );
        if (req.method === 'POST')
          return json(res, 201, listItem(swarm.create(await body(req))));
      }
      const r = swarm.runs.get(parts[2]);
      if (!r || coordinator.workspace.isDeleted('run',r.id)) return json(res, 404, { error: '记录不存在或已移到回收站' });
      const readRunBody=async()=>{const input=await body(req);coordinator.workspace.assertVisible('run',r.id);return input;};
      if (parts.length === 3 && req.method === 'GET')
        return json(res, 200, { ...r, telemetry: swarm.metrics(r) });
      if (
        parts.length === 4 &&
        parts[3] === 'messages' &&
        req.method === 'POST'
      ) {
        const message = swarm.chat.send(r, await readRunBody());
        return json(res, 200, { seq: message.seq });
      }
      if (parts[3] === 'requests' && req.method === 'POST') {
        const input = await readRunBody();
        if (
          !parts[4] &&
          (typeof input.clientId !== 'string' ||
            !/^[\w-]{8,90}$/.test(input.clientId))
        )
          throw Error('请提供有效操作编号');
        const q = swarm.atomic(() =>
          parts[4]
            ? swarm.coordination.respond(r, parts[4], input)
            : swarm.coordination.create(r, input, input.sourceTaskId, 'human'),
        );
        return json(res, 200, { request: q, seq: r.seq });
      }
      if (parts[3] === 'goal' && req.method === 'POST') {
        const input = await readRunBody();
        const q = swarm.atomic(() => swarm.coordination.changeGoal(r, input));
        return json(res, 200, { request: q, seq: r.seq });
      }
      if (parts[3] === 'control' && req.method === 'POST') {
        const { op, id } = await readRunBody();
        swarm.control(r, op, id);
        return json(res, 200, { seq: r.seq });
      }
      if (req.method !== 'GET')
        return json(res, 405, { error: '方法不受支持' });
      if (parts[3] === 'artifacts') {
        const t = r.tasks.find((t) => t.id === parts[4]);
        if (!t || t.status !== 'done')
          return json(res, 404, { error: '此任务还没有验收过的交付物' });
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="' + t.id + '.json"',
        );
        return json(res, 200, t.result);
      }
      const after = Number(
        req.headers['last-event-id'] || url.searchParams.get('after') || 0,
      );
      if (!Number.isSafeInteger(after) || after < 0)
        return json(res, 400, { error: '无效的事件序号' });
      if (parts[3] === 'events') {
        const limit = Number(url.searchParams.get('limit') || 500);
        if (!Number.isInteger(limit) || limit < 1 || limit > 2000)
          throw Error('读取事件数应为 1 至 2000');
        return json(res, 200, swarm.store.events(r.id, after, limit));
      }
      if (parts[3] === 'stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 1200\n\n');
        streams.add(res);
        let cursor = after,
          pumping = false;
        const streamAbort = new AbortController();
        const pump = async () => {
          if (pumping || streamAbort.signal.aborted) return;
          pumping = true;
          try {
            while (!streamAbort.signal.aborted && cursor < r.seq) {
              const page = swarm.store.events(r.id, cursor, 250);
              if (!page.length) break;
              for (const e of page) {
                const writable = res.write(
                  'id: ' + e.seq + '\ndata: ' + JSON.stringify(e) + '\n\n',
                );
                cursor = e.seq;
                if (!writable)
                  await once(res, 'drain', { signal: streamAbort.signal });
              }
            }
          } catch {
            if (!streamAbort.signal.aborted) res.destroy();
          } finally {
            pumping = false;
          }
        };
        swarm.on(r.id, pump);
        void pump();
        const heartbeat = setInterval(() => {
          if (!pumping && !res.destroyed) res.write(': keep-alive\n\n');
        }, 10000);
        res.on('close', () => {
          streamAbort.abort();
          clearInterval(heartbeat);
          swarm.off(r.id, pump);
          streams.delete(res);
        });
        return;
      }
      return json(res, 404, { error: '接口不存在' });
    } catch (err) {
      if (!res.headersSent) json(res, /NOT_FOUND$/.test(err.code)?404:400, { error: err.message, ...(err.code?{code:err.code}:{}) });
      else res.end();
    }
  });
  const close = () => {
    for (const stream of streams) stream.end();
    const stopped = coordinator.close();
    return new Promise((resolve, reject) => {
      server.close(resolve);
      server.closeIdleConnections();
    }).then(() => stopped);
  };
  // FileTransfers bounds queue + active IO; HTTP must not impose the older 5-minute upload cutoff.
  server.requestTimeout=Math.max(300000,filePolicy.budgets().mcpTimeoutMs);
  return { server, swarm, coordinator, ready: coordinator.ready, close };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const envFile = process.env.HIVE_ENV_FILE || join(project, '.env');
  if (existsSync(envFile)) loadEnvFile(envFile);
  const app = createApp();
  const port = Number(process.env.HIVE_PORT || 4367);
  app.server.listen(port, '127.0.0.1', () =>
    console.log('HiveScope Agent http://127.0.0.1:' + port),
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, async () => {
      await app.close();
    });
}

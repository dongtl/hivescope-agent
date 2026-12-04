import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Swarm } from '../server/swarm.mjs';
import { brief } from '../server/brief.mjs';
import { localResult } from '../server/scenario.mjs';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const python =
  process.env.HIVE_HARNESS_PYTHON ||
  join(
    project,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
const available =
  spawnSync(python, ['-B', '-c', 'import deepseek_harness'], {
    timeout: 10000,
    stdio: 'ignore',
    windowsHide: true,
  }).status === 0;

function fixtureAnswer(request, observed) {
  const texts = request.messages.flatMap((m) =>
    typeof m.content === 'string'
      ? [m.content]
      : m.content.filter((b) => b.type === 'text').map((b) => b.text),
  );
  const marker = '\n输入\n';
  const prompt = texts.find((s) => s.includes(marker));
  if (!prompt) throw Error('没有收到任务输入');
  const json = prompt.slice(prompt.indexOf(marker) + marker.length);
  const input = JSON.parse(json.slice(0, json.lastIndexOf('}') + 1));
  if (input.question && input.state) {
    observed.push('conversation');
    return JSON.stringify({ text: '来自模型的频道回答：' + input.question });
  }
  if (input.outline || input.prerequisites || input.deliveries) {
    const kind = input.outline
      ? 'brief-plan'
      : input.prerequisites
        ? 'brief-work'
        : 'brief-report';
    observed.push(kind);
    return JSON.stringify(
      kind === 'brief-plan' && input.outline.length
        ? { approved: true, summary: '按操作者指定分工执行，完成后统一汇总' }
        : brief.local(kind, input),
    );
  }
  let kind;
  if (input.deliverables) kind = 'plan';
  else if (input.modules) kind = 'split';
  else if (input.secondsToMilliseconds) kind = 'contract';
  else if (input.file) kind = 'module';
  else if (input.exampleSeconds) kind = 'docs';
  else if (input.outputs) kind = 'verify';
  else throw Error('没有识别出所请求的用例');
  observed.push(kind);
  return JSON.stringify(localResult(kind, input));
}

function sendMessage(res, request, content) {
  const message = {
    id: 'msg-hivescope',
    type: 'message',
    role: 'assistant',
    model: request.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 8, output_tokens: 0 },
  };
  if (!request.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ...message,
        content: [{ type: 'text', text: content }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 8, output_tokens: 8 },
      }),
    );
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
  });
  const event = (type, payload = {}) =>
    res.write(
      'event: ' +
        type +
        '\ndata: ' +
        JSON.stringify({ type, ...payload }) +
        '\n\n',
    );
  event('message_start', { message });
  event('content_block_start', {
    index: 0,
    content_block: { type: 'text', text: '' },
  });
  event('content_block_delta', {
    index: 0,
    delta: { type: 'text_delta', text: content },
  });
  event('content_block_stop', { index: 0 });
  event('message_delta', {
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 8 },
  });
  event('message_stop');
  res.end();
}

test(
  'Harness SDK 协议联调，使用本机固定回复验证模型路径与交付',
  { skip: available ? false : '未安装可选的官方 Python SDK' },
  async () => {
    const observed = [],
      protocolErrors = [];
    const server = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || !req.url.endsWith('/messages')) {
        res.writeHead(404);
        res.end();
        return;
      }
      try {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const request = JSON.parse(raw);
        assert.equal(request.model, 'deepseek-v4-flash');
        sendMessage(res, request, fixtureAnswer(request, observed));
      } catch (error) {
        protocolErrors.push(error.message);
        res.writeHead(400);
        res.end('invalid fixture input');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = join(project, 'data');
    mkdirSync(root, { recursive: true });
    const folder = mkdtempSync(join(root, 'test-sdk-'));
    const env = {
      HIVE_HARNESS_PYTHON: python,
      PYTHONUTF8: '1',
      DEEPSEEK_API_KEY: 'hivescope-local-fixture',
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
      HIVE_MODEL: 'deepseek-v4-flash',
    };
    const previous = Object.fromEntries(
      Object.keys(env).map((k) => [k, process.env[k]]),
    );
    Object.assign(process.env, env);
    let swarm;
    try {
      swarm = new Swarm({
        dataDir: folder,
        harness: true,
        pace: 15,
        tickMs: 35,
        recoverMs: 100,
        timeout: 30000,
      });
      const run = swarm.create({ count: 4, capacity: 4 });
      assert.equal(run.mode, 'harness');
      assert.equal(run.model, 'deepseek-v4-flash');
      const end = Date.now() + 60000;
      while (run.status === 'running' && Date.now() < end) await delay(40);
      assert.deepEqual(protocolErrors, []);
      assert.equal(
        run.status,
        'completed',
        JSON.stringify({tasks:run.tasks.map((t) => [t.kind, t.status, t.reason]),failures:swarm.store.events(run.id).filter(e=>e.kind==='run.failed'||e.kind==='task.failed').map(e=>({kind:e.kind,message:e.message}))}),
      );
      assert.deepEqual(run.tasks.find((t) => t.id === 'verify').result, {
        checked: 4,
        passed: true,
      });
      assert.deepEqual([...new Set(observed)].sort(), [
        'contract',
        'docs',
        'module',
        'plan',
        'split',
        'verify',
      ]);
      assert.equal(observed.filter((kind) => kind === 'module').length, 4);
      assert.ok(run.teams.some((t) => t.parentId === 'code'));
      assert.ok(run.peakOnline <= 4);
      const custom = swarm.create({
        mode: 'harness',
        goal: '整理图书交流会记录',
        autonomy: false,
        steps: [{ team: ['策展组'], title: '整理活动摘要' }],
      });
      const sent = swarm.chat.send(custom, {
        clientId: 'sdk-chat-test',
        channel: 'all',
        action: 'say',
        text: '怎样安排？',
      });
      const deadline = Date.now() + 45000;
      let answer;
      while (Date.now() < deadline) {
        answer = swarm.store
          .chatContext(custom.id, 'all')
          .find((e) => e.data.replyTo === sent.seq);
        if (custom.status === 'completed' && answer) break;
        await delay(45);
      }
      assert.equal(answer?.data.source, 'harness');
      assert.match(answer?.message || '', /模型的频道回答/);
      assert.equal(custom.status, 'completed');
      assert.equal(custom.tasks[0].result.approved, true);
      assert.deepEqual(custom.tasks[0].result.steps, custom.input.steps);
      assert.deepEqual(protocolErrors, []);
      assert.ok(observed.includes('brief-report'));
    } finally {
      swarm?.close();
      for (const [k, v] of Object.entries(previous)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      if (
        dirname(folder) === root &&
        folder.startsWith(join(root, 'test-sdk-'))
      )
        rmSync(folder, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
    }
  },
);

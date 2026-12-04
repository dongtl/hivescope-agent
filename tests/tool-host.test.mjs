import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { toolWorkspace } from './helpers/tool-workspace.mjs';

const tools = await import('../server/tools/host.mjs').catch(() => null);
const invoke = (host, tool, args, callId) => host.invoke({ callId, activationId: 'activation-1', scopeId: 'scope-1', requestId: 'request-1', tool, args });

test('real_file_operations_preserve_source_and_enforce_scope', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  assert.equal((await invoke(host, 'file.write', { path: 'source/input.txt', content: 'bad' }, 'write-source')).state, 'failed');
  const written = await invoke(host, 'file.write', { path: 'candidate/nested/answer.txt', content: '42' }, 'write-candidate');
  assert.equal(written.state, 'succeeded');
  assert.equal(await readFile(join(grant.writeRoot, 'nested', 'answer.txt'), 'utf8'), '42');
  assert.equal(await readFile(join(grant.readRoots.source, 'input.txt'), 'utf8'), 'source material 蜂群');
  const wrongAgent = await host.invoke({ callId: 'other', activationId: 'other-agent', scopeId: 'scope-1', requestId: 'r', tool: 'file.read', args: { path: 'source/input.txt' } });
  assert.equal(wrongAgent.state, 'failed');
  assert.equal(wrongAgent.resultSummary.error.code, 'SCOPE_DENIED');
});

test('test_process_has_no_model_secret', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  await writeFile(join(grant.writeRoot, 'answer.txt'), '42');
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const names = ['DEEPSEEK_API_KEY', 'HIVE_ENV_FILE', 'AWS_SECRET_ACCESS_KEY'];
  const before = names.map((name) => process.env[name]);
  for (const name of names) process.env[name] = 'test-secret-not-for-verifier';
  try {
    const receipt = await invoke(host, 'test.run', { verifierId: 'check', candidateRef: 'candidate-1' }, 'test-1');
    assert.equal(receipt.state, 'succeeded');
    assert.equal(receipt.resultSummary.exitCode, 0);
    assert.deepEqual(JSON.parse(receipt.resultSummary.stdout), { passed: true, secretPresent: false });
    assert.equal((await invoke(host, 'test.run', { verifierId: 'check', candidateRef: 'candidate-1', command: 'arbitrary' }, 'bad-command')).state, 'failed');
  } finally { names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }); }
});

test('duplicate_call_returns_same_receipt_and_started_receipt_is_not_replayed', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  const created = [];
  const receipts = new Map();
  const options = { scopeRepository: new Map([['scope-1', grant]]), receipts, commands: { 'hive.delegate': async (args) => { created.push(args.goal); return { taskId: 'child-1' }; } } };
  const host = tools.createToolHost(options);
  const [first, repeated] = await Promise.all([invoke(host, 'hive.delegate', { goal: 'check' }, 'delegate-1'), invoke(host, 'hive.delegate', { goal: 'check' }, 'delegate-1')]);
  assert.deepEqual(created, ['check']);
  assert.deepEqual(first, repeated);
  const conflict = await invoke(host, 'hive.delegate', { goal: 'different' }, 'delegate-1');
  assert.equal(conflict.resultSummary.error.code, 'IDEMPOTENCY_CONFLICT');
  const entry = [...receipts.entries()][0];
  receipts.set(entry[0], { ...entry[1], state: 'started' });
  const restarted = tools.createToolHost(options);
  assert.equal((await invoke(restarted, 'hive.delegate', { goal: 'check' }, 'delegate-1')).state, 'unknown');
  assert.deepEqual(created, ['check']);
});

test('read_chunks_keep_utf8_boundaries', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  await writeFile(join(grant.readRoots.source, 'unicode.txt'), 'ab蜂群cd');
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const a = await invoke(host, 'file.read', { path: 'source/unicode.txt', offset: 0, length: 4 }, 'read-1');
  const b = await invoke(host, 'file.read', { path: 'source/unicode.txt', offset: a.resultSummary.nextOffset, length: 4 }, 'read-2');
  assert.equal(a.resultSummary.content, 'ab');
  assert.equal(b.resultSummary.content, '蜂');
  assert.equal(b.resultSummary.nextOffset, 5);
});

test('cancelled_verifier_is_stopped_before_receipt_settles', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  grant.verifiers.block = { executable: process.execPath, args: [resolve('tests/fixtures/tool-workspace/block.cjs')] };
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const controller = new AbortController();
  const pending = host.invoke({ callId: 'block-1', activationId: 'activation-1', scopeId: 'scope-1', requestId: 'blocked', tool: 'test.run', args: { verifierId: 'block', candidateRef: 'candidate-1' }, signal: controller.signal });
  let started;
  for (let n = 0; n < 200 && !started; n++) {
    started = await readFile(join(grant.writeRoot, 'started.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (!started) await new Promise((done) => setTimeout(done, 10));
  }
  assert.ok(started, 'real verifier must start before cancellation');
  controller.abort();
  assert.equal((await pending).state, 'unknown');
  assert.throws(() => process.kill(started.pid, 0), { code: 'ESRCH' });
});

test('file_write_rejects_directory_targets_before_creating_temporary_files', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  const receipt = await invoke(host, 'file.write', { path: 'candidate', content: 'must not leave grant' }, 'write-root');
  assert.equal(receipt.state, 'failed');
  assert.equal(receipt.resultSummary.error.code, 'INVALID_FILE_TARGET');
});

test('bom_and_multibyte_chunks_preserve_original_byte_cursor', async (t) => {
  assert.ok(tools, 'tool host must exist');
  const { grant } = await toolWorkspace(t);
  const original = '\uFEFFab蜂群cd';
  await writeFile(join(grant.readRoots.source, 'bom.csv'), original, 'utf8');
  const host = tools.createToolHost({ scopeRepository: new Map([['scope-1', grant]]), receipts: new Map(), commands: {} });
  let offset = 0, result = '';
  for (let i = 0; i < 10; i++) {
    const receipt = await invoke(host, 'file.read', { path: 'source/bom.csv', offset, length: 4 }, 'bom-' + i);
    assert.equal(receipt.state, 'succeeded');
    result += receipt.resultSummary.content;
    assert.ok(receipt.resultSummary.nextOffset > offset);
    offset = receipt.resultSummary.nextOffset;
    if (receipt.resultSummary.eof) break;
  }
  assert.equal(result, original);
  assert.equal(offset, Buffer.byteLength(original));
});

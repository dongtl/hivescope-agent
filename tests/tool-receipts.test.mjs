import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { toolWorkspace } from './helpers/tool-workspace.mjs';
import { createToolHost } from '../server/tools/host.mjs';
import { readFile } from 'node:fs/promises';
const receipts = await import('../server/tools/receipts.mjs').catch(() => null);

test('started_receipt_survives_reopen_and_corruption_fails_closed', async (t) => {
  assert.ok(receipts, 'durable tool receipts must exist');
  const { root } = await toolWorkspace(t);
  const path = join(root, 'receipts.json');
  const first = new receipts.FileReceipts(path);
  first.set('key', { state: 'started', digest: 'input', callId: 'call-1' });
  assert.equal(new receipts.FileReceipts(path).get('key').state, 'started');
  const copy = first.get('key'); copy.state = 'succeeded';
  assert.equal(first.get('key').state, 'started');
  await writeFile(path, '{broken');
  assert.throws(() => new receipts.FileReceipts(path), { code: 'RECEIPT_STORE_CORRUPT' });
  for (const malformed of ['null', '[[]]', '[["key",null]]', '[["key",{"state":"completed"}]]']) {
    await writeFile(path, malformed);
    assert.throws(() => new receipts.FileReceipts(path), { code: 'RECEIPT_STORE_CORRUPT' });
  }
});

test('file_written_without_terminal_receipt_is_not_replayed_after_reopen', async (t) => {
  assert.ok(receipts, 'durable tool receipts must exist');
  const { root, grant } = await toolWorkspace(t);
  const path = join(root, 'effect-window.json');
  const durable = new receipts.FileReceipts(path);
  const failing = { get: (key) => durable.get(key), set(key, value) { if (value.state !== 'started') throw Error('Injected terminal write failure'); return durable.set(key, value); } };
  const scopeRepository = new Map([['scope-1', grant]]);
  const call = { callId: 'file-window', activationId: 'activation-1', scopeId: 'scope-1', requestId: 'r', tool: 'file.write', args: { path: 'candidate/result.txt', content: 'first effect' } };
  const host = createToolHost({ scopeRepository, receipts: failing, commands: {} });
  await assert.rejects(host.invoke(call), /Injected terminal write failure/);
  assert.equal(await readFile(join(grant.writeRoot, 'result.txt'), 'utf8'), 'first effect');
  await writeFile(join(grant.writeRoot, 'result.txt'), 'inspected after failure');
  const recovered = createToolHost({ scopeRepository, receipts: new receipts.FileReceipts(path), commands: {} });
  assert.equal((await recovered.invoke(call)).state, 'unknown');
  assert.equal(await readFile(join(grant.writeRoot, 'result.txt'), 'utf8'), 'inspected after failure');
});

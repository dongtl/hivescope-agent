import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { coreWorkspace } from './helpers/core-workspace.mjs';
import { createNodeVerifier } from '../server/verifiers/node-tests.mjs';
import { createCsvVerifier } from '../server/verifiers/csv.mjs';
test('registered external code tests distinguish correct implementation from plausible output', async t => {
  const root = coreWorkspace(t);
  const checker = createNodeVerifier({ id: 'arithmetic', script: resolve('tests/fixtures/core/check-math.cjs') });
  const verify = content => checker.verify({ candidate: { files: [{ path: 'math.cjs' }] }, readFile: async () => Buffer.from(content) });
  assert.equal((await verify('exports.add=(a,b)=>a+b')).passed, true);
  assert.equal((await verify('exports.add=(a,b)=>42')).passed, false);
  assert.match(await checker.fingerprint(), /^[a-f0-9]{64}$/);
});
test('CSV independent computation handles quoted cells and rejects model arithmetic mistakes', async () => {
  const csv = Buffer.from('name,amount\n"a,b",10\nc,12\nd,20\n');
  const checker = createCsvVerifier({ readSource: async ref => { assert.equal(ref.id, 'csv-input'); return csv; } });
  const acceptance = { sourceRef: { id: 'csv-input' }, column: 'amount', outputPath: 'summary.json' };
  assert.equal((await checker.verify({ acceptance, readFile: async () => Buffer.from('{"sum":42,"count":3}') })).passed, true);
  assert.equal((await checker.verify({ acceptance, readFile: async () => Buffer.from('{"sum":43,"count":3}') })).passed, false);
});

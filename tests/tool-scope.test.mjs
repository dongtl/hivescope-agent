import { test } from 'node:test';
import assert from 'node:assert/strict';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toolWorkspace } from './helpers/tool-workspace.mjs';

const scope = await import('../server/tools/scope.mjs').catch(() => null);

test('source_is_read_only', async (t) => {
  assert.ok(scope, 'scoped path resolver must exist');
  const { grant } = await toolWorkspace(t);
  assert.equal(await scope.resolveScopedPath(grant, 'source/input.txt', 'read'), join(grant.readRoots.source, 'input.txt'));
  await assert.rejects(scope.resolveScopedPath(grant, 'source/input.txt', 'write'), { code: 'READ_ONLY' });
  assert.equal(await scope.resolveScopedPath(grant, 'candidate/new/note.txt', 'write'), join(grant.writeRoot, 'new', 'note.txt'));
});

test('cannot_escape_via_link_or_case', async (t) => {
  assert.ok(scope, 'scoped path resolver must exist');
  const { grant } = await toolWorkspace(t);
  for (const name of ['source/../outside/private.txt', 'candidate/../../outside/private.txt', 'C:\\Windows\\win.ini', '\\\\server\\share\\private', '/etc/passwd', 'source/input.txt:secret']) {
    await assert.rejects(scope.resolveScopedPath(grant, name, 'read'), { code: 'OUT_OF_SCOPE' });
  }
  if (process.platform === 'win32') {
    await writeFile(join(grant.readRoots.source, 'MixedCase.txt'), 'case');
    assert.ok((await scope.resolveScopedPath(grant, 'source/mixedcase.txt', 'read')).toLowerCase().endsWith('mixedcase.txt'));
  }
});

test('junction_inside_candidate_cannot_read_or_write_outside', async (t) => {
  assert.ok(scope, 'scoped path resolver must exist');
  const { root, grant } = await toolWorkspace(t);
  try { await symlink(join(root, 'outside'), join(grant.writeRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Host cannot create test link; native scope gate still requires this check'); throw error; }
  await assert.rejects(scope.resolveScopedPath(grant, 'candidate/linked/private.txt', 'read'), { code: 'OUT_OF_SCOPE' });
  await assert.rejects(scope.resolveScopedPath(grant, 'candidate/linked/new.txt', 'write'), { code: 'OUT_OF_SCOPE' });
});

test('dangling_junction_cannot_create_outside_root', async (t) => {
  assert.ok(scope, 'scoped path resolver must exist');
  const { root, grant } = await toolWorkspace(t);
  try { await symlink(join(root, 'outside', 'not-created'), join(grant.writeRoot, 'dangling'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Host cannot create test link'); throw error; }
  await assert.rejects(scope.resolveScopedPath(grant, 'candidate/dangling/new.txt', 'write'), { code: 'OUT_OF_SCOPE' });
});

test('physical_ancestor_check_distinguishes_case_sensitive_ntfs_roots', async () => {
  assert.ok(scope?.hasRootAncestor, 'physical ancestor validator must exist');
  if (process.platform !== 'win32') return;
  const entries = new Map([
    ['C:\\work\\Root', { dev: 1n, ino: 10n }],
    ['C:\\work\\root', { dev: 1n, ino: 20n }],
    ['C:\\work\\root\\private.txt', { dev: 1n, ino: 30n }],
    ['C:\\work', { dev: 1n, ino: 40n }],
    ['C:\\', { dev: 1n, ino: 50n }],
  ]);
  const stat = async (path) => { if (!entries.has(path)) throw Error('missing'); return entries.get(path); };
  assert.equal(await scope.hasRootAncestor('C:\\work\\Root', 'C:\\work\\root\\private.txt', stat), false);
  entries.set('C:\\work\\root', { dev: 1n, ino: 10n });
  assert.equal(await scope.hasRootAncestor('C:\\work\\Root', 'C:\\work\\root\\private.txt', stat), true);
});

import { mkdir, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';

export async function toolWorkspace(t) {
  const parent = resolve('data/qa/tool-tests');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'case-'));
  for (const name of ['source', 'candidate', 'outside']) await mkdir(join(root, name));
  await writeFile(join(root, 'source', 'input.txt'), 'source material 蜂群');
  await writeFile(join(root, 'outside', 'private.txt'), 'outside scope');
  t.after(async () => {
    const actual = await realpath(root);
    if (relative(await realpath(parent), actual).startsWith('..')) throw Error('Unsafe test cleanup');
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  return { root, grant: {
    id: 'scope-1', activationId: 'activation-1', readRoots: { source: join(root, 'source') },
    writeRoot: join(root, 'candidate'), candidateRef: 'candidate-1',
    toolIds: ['file.read', 'file.list', 'file.write', 'test.run', 'hive.delegate', 'hive.request', 'hive.submitCandidate'],
    verifiers: { check: { executable: process.execPath, args: [resolve('tests/fixtures/tool-workspace/check.cjs')] } },
  } };
}

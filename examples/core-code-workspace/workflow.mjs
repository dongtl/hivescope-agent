// Deliberately controlled developer workflow. Organization is not claimed to be model-discovered.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createNodeVerifier } from '../../server/verifiers/node-tests.mjs';
import { createCsvVerifier } from '../../server/verifiers/csv.mjs';
import { bytesDigest } from '../../server/artifacts/store.mjs';
export async function definition(caseName, { blobs, sourceRef, dataDir }) {
  if (caseName === 'code') {
    const script = fileURLToPath(new URL('./check.cjs', import.meta.url));
    const make = (id, kind) => {
      const entry = kind === 'final' ? script : fileURLToPath(new URL('./check-' + kind + '.cjs', import.meta.url));
      const d = createNodeVerifier({ id, script: entry, tempRoot: dataDir + '/verifier-work' });
      return { ...d, fingerprint: async () => bytesDigest(Buffer.concat([await readFile(script), await readFile(entry), Buffer.from(kind)])) };
    };
    return { verifiers: [make('code-a', 'a'), make('code-b', 'b'), make('code-final', 'final')],
      contracts: {
        a: { verifierId: 'code-a' }, b: { verifierId: 'code-b' }, lead: { verifierId: 'code-a' }, final: { verifierId: 'code-final' },
      },
      goals: {
        baseline: 'Complete this work directly with one worker; do not delegate. Read both original source modules and contract. Deliver corrected CommonJS math-a.cjs exporting add(a,b), math-b.cjs exporting double(n), and README.md documenting both exports. First submit a complete candidate with the original addition bug once, then correct it using independent verification evidence and resubmit all three files.',
        a: 'Read source module-a.cjs and the contract. Write fixed CommonJS math-a.cjs. First reproduce the original bug in candidate and submit once to observe an independent rejection; then correct it and resubmit. You may read explicitly shared peer material. Do not delegate in this controlled fixture.',
        b: 'Read source module-b.cjs and contract. Write fixed CommonJS math-b.cjs exporting double(n). Submit actual candidate with hive.submitCandidate; do not delegate in this controlled fixture.',
        lead: 'Read the contracted child math-a.cjs output. Copy its verified content into candidate/math-a.cjs and add team-a.json explaining the checked module. Submit both. Do not delegate.',
        final: 'Read the verified child outputs from source paths. Copy the corrected math-a.cjs and math-b.cjs into candidate. Write README.md documenting add and double. Submit all three files together. Do not copy the original buggy source. Do not delegate.',
      },
      simulateFiles: (role, rejected = false) => role === 'b' ? [{ path: 'math-b.cjs', content: 'exports.double=n=>n*2;\n' }] : ['final', 'baseline'].includes(role) ? [{ path: 'math-a.cjs', content: rejected ? 'exports.add=(a,b)=>a-b;\n' : 'exports.add=(a,b)=>a+b;\n' }, { path: 'math-b.cjs', content: 'exports.double=n=>n*2;\n' }, { path: 'README.md', content: 'add(a,b) adds numbers. double(n) doubles a number.\n' }] : [{ path: 'math-a.cjs', content: rejected ? 'exports.add=(a,b)=>a-b;\n' : 'exports.add=(a,b)=>a+b;\n' }, ...(role === 'lead' ? [{ path: 'team-a.json', content: '{"module":"math-a.cjs","checked":true}\n' }] : [])],
    };
  }
  const csv = createCsvVerifier({ readSource: ref => blobs.read(ref.digest) });
  const report = { id: 'data-report', version: '1', supports: () => true, async verify({ readFile }) { const text = (await readFile('report.md')).toString(); return { passed: /42/.test(text) && /3/.test(text) && /csv/i.test(text) }; } };
  const combined = { id: 'data-final', version: '1', supports: () => true, async verify(args) { const a = await csv.verify(args), b = await report.verify(args); return { passed: a.passed && b.passed, summary: a, report: b }; } };
  const acceptance = { verifierId: 'csv-summary', sourceRef, column: 'amount', outputPath: 'summary.json' };
  return { verifiers: [csv, report, combined], contracts: { a: acceptance, b: { verifierId: 'data-report' }, lead: acceptance, final: { ...acceptance, verifierId: 'data-final' } },
    goals: { baseline: 'Complete the whole work with one worker and do not delegate. Read the original CSV and requirements. Compute numeric count and sum of amount, write summary.json and report.md naming the CSV source and results. First submit a complete candidate with a deliberately incorrect sum once, then correct it using independent verification and resubmit both files.', a: 'Read the actual CSV source with file.read. Compute numeric count and sum of amount, write summary.json. First submit a deliberately incorrect sum to confirm independent rejection, then fix and submit. Do not delegate.', b: 'Read actual CSV and requirements. Write report.md naming CSV source, count and sum with an explanation. Submit actual candidate. Do not delegate.', lead: 'Read the contracted child summary.json; copy it unchanged to candidate/summary.json and add team-a.json explaining provenance. Submit both; do not delegate.', final: 'Read verified child summary.json and report.md from the supplied source paths. Write both files to candidate without losing count, sum or provenance. Submit both; do not delegate.' },
    simulateFiles: (role, rejected = false) => role === 'b' ? [{ path: 'report.md', content: 'CSV input.csv contains 3 rows. Sum of amount is 42.\n' }] : [{ path: 'summary.json', content: JSON.stringify({ count: 3, sum: rejected ? 43 : 42 }) }, ...(['final', 'baseline'].includes(role) ? [{ path: 'report.md', content: 'CSV input.csv contains 3 rows. Sum of amount is 42.\n' }] : role === 'lead' ? [{ path: 'team-a.json', content: '{"source":"summary.json"}' }] : [])],
  };
}
export async function sourceFiles(caseName) {
  const files = caseName === 'code' ? ['module-a.cjs', 'module-b.cjs', 'contract.md'] : ['../core-data-workspace/input.csv', '../core-data-workspace/requirements.md'];
  return Promise.all(files.map(async path => ({ name: path.split('/').at(-1), content: await readFile(new URL(path, import.meta.url)) })));
}

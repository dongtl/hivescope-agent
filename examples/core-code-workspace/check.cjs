const assert = require('node:assert/strict');
const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const root = process.env.CANDIDATE_ROOT, kind = process.argv[2] || 'final';
if (kind !== 'b') {
  const { add } = require(join(root, 'math-a.cjs'));
  assert.equal(add(2, 3), 5); assert.equal(add(-4, 4), 0); assert.equal(add(0, -8), -8);
}
if (kind !== 'a') {
  const { double } = require(join(root, 'math-b.cjs'));
  assert.equal(double(3), 6); assert.equal(double(-5), -10); assert.equal(double(0), 0);
}
if (kind === 'final') {
  assert.equal(require(join(root, 'math-a.cjs')).add(require(join(root, 'math-b.cjs')).double(2), 3), 7);
  const readme = readFileSync(join(root, 'README.md'), 'utf8'); assert.match(readme, /add/); assert.match(readme, /double/);
}
console.log('independent module contract passed: ' + kind);

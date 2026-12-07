const { join } = require('node:path');
const assert = require('node:assert/strict');
const math = require(join(process.env.CANDIDATE_ROOT, 'math.cjs'));
assert.equal(math.add(2, 3), 5);
assert.equal(math.add(-4, 4), 0);
console.log('two independent arithmetic checks passed');

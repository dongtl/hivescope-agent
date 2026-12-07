const fs = require('node:fs');
const values = fs.readFileSync(process.argv[2], 'utf8').trim().split(/\r?\n/).slice(1).map(Number);
const actual = JSON.parse(fs.readFileSync('summary.json', 'utf8'));
const total = values.reduce((sum, value) => sum + value, 0);
const passed = values.every(Number.isFinite) && actual.total === total && actual.count === values.length;
console.log(JSON.stringify({ passed, total, count: values.length }));
process.exitCode = passed ? 0 : 1;

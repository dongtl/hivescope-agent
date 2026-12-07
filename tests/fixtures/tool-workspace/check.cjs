const { readFileSync } = require('node:fs');
const passed = readFileSync('answer.txt', 'utf8') === '42';
const secretPresent = Boolean(process.env.DEEPSEEK_API_KEY || process.env.HIVE_ENV_FILE || process.env.AWS_SECRET_ACCESS_KEY);
console.log(JSON.stringify({ passed, secretPresent }));
process.exitCode = passed && !secretPresent ? 0 : 1;

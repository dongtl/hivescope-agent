const fs = require('node:fs');
fs.writeFileSync('started.json', JSON.stringify({ pid: process.pid }));
setTimeout(() => { fs.writeFileSync('late.txt', 'tool was not interrupted'); }, 10000);

// Runs the original user workflows against an isolated instance of the unified product.
import { createApp } from '../server/main.mjs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join, resolve } from 'node:path';
const folder=resolve('data/qa/unified-legacy/'+new Date().toISOString().replaceAll(':','-'));await mkdir(folder,{recursive:true});
const app=createApp({dataDir:join(folder,'app'),harness:false,tickMs:20,conversationOptions:{capability:()=>({ready:false,model:'local-regression',issue:'No model in this regression'})}});
const results=[];
try{
  await app.ready;app.server.listen(0,'127.0.0.1');await once(app.server,'listening');const base='http://127.0.0.1:'+app.server.address().port;
  for(const script of ['browser-smoke.mjs','collaboration-browser.mjs']){
    const output=createWriteStream(join(folder,script+'.log'));const child=spawn(process.execPath,['tests/'+script],{env:{...process.env,HIVE_URL:base,HIVE_CAPTURE_DIR:join(folder,script)},windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout.pipe(output,{end:false});child.stderr.pipe(output,{end:false});const [code]=await once(child,'close');await new Promise(r=>output.end(r));results.push({script,passed:code===0,exitCode:code});if(code!==0){process.exitCode=1;break;}
  }
}finally{await app.close();const report={mode:'isolated local execution; no real model',passed:results.length===2&&results.every(r=>r.passed),folder,results};await writeFile(join(folder,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}

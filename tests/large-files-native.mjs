import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {createHash} from 'node:crypto';
import {open,mkdir,writeFile,access,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {modelResponse} from './helpers/model-response.mjs';
import {ArtifactStore} from '../server/artifacts/store.mjs';
import {FilePolicy} from '../server/files/policy.mjs';
import {FileTransfers} from '../server/files/transfers.mjs';
import {materialReader} from '../server/files/sources.mjs';
import {createToolHost} from '../server/tools/host.mjs';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
const cleanup=[],f=await toolWorkspace({after:fn=>cleanup.push(fn)}),policy=new FilePolicy(f.root,{overrides:{stallTimeoutMs:1500}}),transfers=new FileTransfers({dataDir:f.root,policy}),blobs=new ArtifactStore(f.root,{policy,transfers}),receipts=new Map();let requests=0,adapter,session;
const chunk=Buffer.from(('row,1,'+'x'.repeat(121)+'\n').repeat(512));async function* data(){yield Buffer.from('id,amount,note\n');for(let n=0;n<192;n++)yield chunk;}
const blob=await blobs.putStream(Readable.from(data())),reader=materialReader(blobs,[{path:'source/dataset.csv',name:'dataset.csv',...blob}]);Object.assign(f.grant,reader,{filePolicy:policy,fileTransfers:transfers,openVirtualFile:async(path,options)=>{
 if(path==='source/stall')return {size:2,open:()=>new Readable({read(){}})};
 const descriptor=await reader.openVirtualFile(path,options);if(!descriptor)return undefined;
 return {...descriptor,open:async options=>{const stream=await descriptor.open(options);return Readable.from((async function*(){try{for await(const chunk of stream){await delay(250,undefined,{signal:options.signal});yield chunk;}}finally{stream.destroy();}})());}};
}});
const host=createToolHost({scopeRepository:new Map([[f.grant.id,f.grant]]),receipts}),server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const request=JSON.parse(body);requests++;const call=(id,name,input)=>[{type:'tool_use',id,name:'mcp__hive__'+name,input}];modelResponse(res,request,requests===1?call('partitions','file_read',{path:'source/dataset.csv',view:'partitions',limit:1}):requests===2?call('copy','file_write',{path:'candidate/copied.csv',sourceParts:[{path:'source/dataset.csv'}],operationId:'native-copy'}):requests===3?call('stall','file_write',{path:'candidate/stalled.txt',sourceParts:[{path:'source/stall'}],operationId:'native-stall'}):[{type:'text',text:'fixed local response completed'}]);});server.listen(0,'127.0.0.1');await once(server,'listening');
try{
 adapter=createDeepSeekAdapter({dataRoot:join(f.root,'native-sessions'),toolHost:host,config:{apiKey:'local-large-file-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',fileIOTimeoutMs:600000,turnTimeoutMs:90000}});session=await adapter.openSession({agentId:'file-bee',activationId:f.grant.activationId,scopeId:f.grant.id});
 const started=Date.now(),events=[];for await(const event of adapter.sendInput({session,requestId:'native-files',input:'Read the record index, copy source/dataset.csv and try the stalled source using the provided scoped tools.'}))events.push(event);const elapsedMs=Date.now()-started;
 await adapter.checkpoint(session);const all=[...receipts.values()];assert.equal(requests,4);assert.ok(all.some(r=>r.tool==='file.read'&&r.state==='succeeded'&&r.resultSummary.safe));const copied=all.find(r=>r.callId==='native-copy');assert.equal(copied.state,'succeeded',JSON.stringify(copied));assert.equal(copied.resultSummary.sha256,blob.digest);assert.ok(elapsedMs>45000);const stalled=all.find(r=>r.callId==='native-stall');assert.equal(stalled.state,'failed');assert.equal(stalled.resultSummary.error.code,'FILE_IO_STALLED');await assert.rejects(access(join(f.grant.writeRoot,'stalled.txt')));
 const handle=await open(join(f.grant.writeRoot,'copied.csv'),'r'),sha=createHash('sha256');try{for await(const chunk of handle.createReadStream({autoClose:false}))sha.update(chunk);}finally{await handle.close();}assert.equal(sha.digest('hex'),blob.digest);const patch=JSON.parse(await readFile(join(f.root,'native-sessions',session.activationId,'scoped.patch.json'),'utf8'));assert.equal(patch.at(-1).insert[0].config.toolCallTimeoutMs,650000);assert.equal((await transfers.stats()).reservedBytes,0);
 const report={passed:true,mode:'installed real DeepSeek SDK/runtime; local fixed responses; no real model inference',modelRequests:requests,fileBytes:blob.size,elapsedMs,mcpTimeoutMs:650000,progressExceededOld45Seconds:true,copiedDigest:blob.digest,stalledCode:stalled.resultSummary.error.code,partialStalledOutput:false,session:{sdkVersion:session.sdkVersion,runtimeVersion:session.runtimeVersion,profile:session.profile}};await mkdir('data/qa/large-files',{recursive:true});await writeFile('data/qa/large-files/native-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await adapter?.close();server.closeAllConnections();await new Promise(done=>server.close(done));await transfers.close();for(const fn of cleanup.reverse())await fn();}

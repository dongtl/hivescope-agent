import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,access,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {createToolHost} from '../server/tools/host.mjs';
import {ArtifactStore,bytesDigest} from '../server/artifacts/store.mjs';
import {materialReader} from '../server/files/sources.mjs';
import {FilePolicy} from '../server/files/policy.mjs';
import {FileTransfers} from '../server/files/transfers.mjs';
const setup=async t=>{const {root,grant}=await toolWorkspace(t),blobs=new ArtifactStore(root),blob=await blobs.put('name,amount\na,1\nb,2\n');Object.assign(grant,materialReader(blobs,[{path:'source/shared.csv',name:'data.csv',...blob}]),{filePolicy:blobs.policy,fileTransfers:blobs.transfers});const host=createToolHost({scopeRepository:new Map([['scope-1',grant]]),receipts:new Map()});return {root,grant,blobs,blob,invoke:(args,id='copy',signal)=>host.invoke({tool:'file.write',callId:id,activationId:'activation-1',scopeId:'scope-1',requestId:'request-1',args,signal})};};
test('sourceParts copies scoped byte ranges atomically with stable receipts and immutable source',async t=>{
 const f=await setup(t),args={path:'candidate/subset.csv',sourceParts:[{path:'source/shared.csv',offset:0,length:12},{path:'source/shared.csv',offset:16,length:4}]};const result=await f.invoke(args);assert.equal(result.state,'succeeded',JSON.stringify(result));const bytes=await readFile(join(f.grant.writeRoot,'subset.csv'));assert.equal(bytes.toString(),'name,amount\nb,2\n');assert.equal(result.resultSummary.sha256,bytesDigest(bytes));
 await writeFile(join(f.grant.writeRoot,'subset.csv'),'changed locally');assert.deepEqual(await f.invoke(args),result);assert.equal(await readFile(join(f.grant.writeRoot,'subset.csv'),'utf8'),'changed locally');assert.equal((await f.blobs.read(f.blob.digest)).toString(),'name,amount\na,1\nb,2\n');
 for(const [n,bad] of [{path:'candidate/x',content:'both',sourceParts:args.sourceParts},{path:'candidate/x',sourceParts:[{path:'source/../outside/private.txt'}]},{path:'candidate/x',sourceParts:[{path:'source/foreign.csv'}]},{path:'candidate/x',sourceParts:[{path:'source/shared.csv',offset:99}]},{path:'source/input.txt',sourceParts:args.sourceParts}].entries())assert.equal((await f.invoke(bad,'invalid-'+n)).state,'failed');
 assert.equal((await f.blobs.transfers.stats()).reservedBytes,0);
});
test('stalled copy cancels its active reader and settles before releasing admission',async t=>{
 const f=await setup(t),input=new Readable({read(){}}),policy=new FilePolicy(f.root,{overrides:{stallTimeoutMs:40}}),transfers=new FileTransfers({dataDir:f.root,policy});Object.assign(f.grant,{filePolicy:policy,fileTransfers:transfers,openVirtualFile:async()=>({size:2,open:()=>input})});
 const pending=f.invoke({path:'candidate/stall.txt',sourceParts:[{path:'source/stall'}]},'stall-copy');
 try{const result=await Promise.race([pending,new Promise(r=>setTimeout(()=>r('stuck'),250))]);assert.notEqual(result,'stuck');assert.notEqual(result.state,'succeeded');assert.equal((await transfers.stats()).reservedBytes,0);}
 finally{input.destroy();await pending;await transfers.close();}
});
test('sourceParts cancellation and changed source leave previous output and no partial temp files',async t=>{
 const f=await setup(t),controller=new AbortController();await writeFile(join(f.grant.writeRoot,'out.txt'),'old');let start,release;const entered=new Promise(r=>start=r),wait=new Promise(r=>release=r);
 f.grant.openVirtualFile=async path=>path==='source/slow'?{size:6,open:()=>Readable.from((async function*(){yield Buffer.from('abc');start();await wait;yield Buffer.from('def');})())}:undefined;
 const pending=f.invoke({path:'candidate/out.txt',sourceParts:[{path:'source/slow'}]},'cancel-copy',controller.signal);await entered;controller.abort();assert.ok((await f.blobs.transfers.stats()).activeWrites>0);release();assert.notEqual((await pending).state,'succeeded');assert.equal(await readFile(join(f.grant.writeRoot,'out.txt'),'utf8'),'old');assert.deepEqual((await readdir(f.grant.writeRoot)).filter(n=>n.endsWith('.tmp')),[]);assert.equal((await f.blobs.transfers.stats()).reservedBytes,0);
 Object.assign(f.grant,materialReader(f.blobs,[{path:'source/shared.csv',name:'data.csv',...f.blob}]));await writeFile(f.blobs.path(f.blob.digest),'changed');assert.equal((await f.invoke({path:'candidate/out.txt',sourceParts:[{path:'source/shared.csv'}]},'tampered-copy')).state,'failed');assert.equal(await readFile(join(f.grant.writeRoot,'out.txt'),'utf8'),'old');
});

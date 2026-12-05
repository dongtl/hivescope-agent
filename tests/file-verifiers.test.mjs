import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {open,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {numericJsonValues} from '../server/files/json-values.mjs';
import {createCsvVerifier} from '../server/verifiers/csv.mjs';
import {attachArtifacts} from '../server/artifacts/verify.mjs';
import {VerifierRegistry} from '../server/verifiers/registry.mjs';
import {startFixture} from './helpers/core-runtime.mjs';
import {checkWorkspace} from '../server/verifiers/workspace-tests.mjs';
import {ArtifactStore} from '../server/artifacts/store.mjs';
import {buildScopedPatch,scopedToolDefinitions} from '../server/harness/mcp.mjs';
import {scopedPolicyDigest} from '../server/harness/capability.mjs';
import {createHash} from 'node:crypto';

test('streaming JSON skips huge extra fields, nested keys and honors last duplicate numeric fields',async()=>{
 async function* source(){yield Buffer.from('{"count":0,"extra":"');for(let i=0;i<320;i++)yield Buffer.alloc(65536,120);yield Buffer.from('","nested":{"count":999},"co\\u0075nt":2,"sum":3}');}
 assert.deepEqual(await numericJsonValues(Readable.from(source())),{count:2,sum:3});
 for(const value of ['{"count":1,"count":"1","sum":3}','{"count":{},"sum":3}','{"nested":{"count":2},"sum":3}'])assert.equal((await numericJsonValues(Readable.from([Buffer.from(value)]))).count,undefined);
 await assert.rejects(numericJsonValues(Readable.from([Buffer.from('{"count":2,"sum":3}oops')])));
 await assert.rejects(numericJsonValues(Readable.from([Buffer.from('['.repeat(140)+'0'+']'.repeat(140))])));
});
test('CSV summary streams source and large generated JSON, retaining only compared values in receipt',async()=>{
 const verifier=createCsvVerifier({openSource:()=>Readable.from([Buffer.from('\uFEFFname,amount\r\n"a\r\nb",1\r\n"q""z",2\r\n')])});
 async function* summary(){yield Buffer.from('{"count":2,"sum":3,"notes":"');for(let i=0;i<180;i++)yield Buffer.alloc(65536,65);yield Buffer.from('"}');}
 const result=await verifier.verify({acceptance:{sourceRef:{},column:'amount',outputPath:'summary.json'},openFile:()=>Readable.from(summary())});assert.equal(result.passed,true,JSON.stringify(result));assert.deepEqual(result.actual,{count:2,sum:3});
});
test('candidate staging imports a host-validated file above 10MiB and still rejects an obsolete task fence',async t=>{
 const f=await startFixture(t),verifiers=new VerifierRegistry();attachArtifacts(f.runtime,{dataDir:f.dataDir,verifiers});const fence=f.runtime.leaseTask({executionId:f.executionId,taskId:f.runtime.snapshot(f.executionId).tasks[0].id,agentId:f.queen.id});
 const file=join(f.dataDir,'large-candidate.txt'),handle=await open(file,'wx');try{for(let i=0;i<176;i++)await handle.writeFile(Buffer.alloc(65536,65));}finally{await handle.close();}
 const ref=await f.runtime.stageCandidate({fence,files:[{path:'large.txt',filePath:file}]});assert.equal(f.runtime.snapshot(f.executionId).candidates.find(c=>c.id===ref.id).files[0].size,11*1024**2);
 f.runtime.update(f.executionId,{kind:'test.revision'},s=>{s.tasks[0].taskVersion++;});await assert.rejects(f.runtime.stageCandidate({fence,files:[{path:'large.txt',filePath:file}]}),{code:'STALE_COMMIT'});
});
test('workspace preparation streams more than the previous 100MiB ceiling while keeping original tests pinned',async t=>{
 const f=await startFixture(t),blobs=new ArtifactStore(f.dataDir),test=await blobs.put("const assert=require('node:assert/strict');const fs=require('node:fs');assert.equal(fs.statSync('large.bin').size,101*1024**2);");
 const file=join(f.dataDir,'large.bin'),handle=await open(file,'wx');await handle.truncate(101*1024**2);await handle.close();const result=await checkWorkspace({baselines:[{path:'original.test.cjs',digest:test.digest,blobPath:blobs.path(test.digest)}],tests:['original.test.cjs'],candidate:{files:[{path:'large.bin',filePath:file}]},scratchRoot:join(f.dataDir,'checks'),blobs});assert.equal(result.passed,true,JSON.stringify(result));
});
test('runtime IO deadline changes only transport timing and preserves the cached permission template digest',()=>{
 const args={url:'activation-bound',token:'activation-bound'},before=buildScopedPatch(args),runtime=buildScopedPatch({...args,toolCallTimeoutMs:650000});assert.equal(runtime.at(-1).insert[0].config.toolCallTimeoutMs,650000);runtime.at(-1).insert[0].config.toolCallTimeoutMs=45000;assert.deepEqual(runtime,before);assert.equal(createHash('sha256').update(JSON.stringify({patch:before,toolDefinitions:scopedToolDefinitions()})).digest('hex'),scopedPolicyDigest());
});
test('CSV verifier bounds empty header columns and raw escaped header bytes before allocation',async()=>{
 for(const source of ['name,'+','.repeat(70000)+'amount\n','"'+'""'.repeat(600000)+'",amount\n']){
  const checker=createCsvVerifier({openSource:()=>Readable.from((async function*(){const buffer=Buffer.from(source);for(let offset=0;offset<buffer.length;offset+=65536)yield buffer.subarray(offset,offset+65536);})())});const result=await checker.verify({acceptance:{sourceRef:{},column:'amount',outputPath:'summary.json'},openFile:()=>Readable.from([Buffer.from('{"count":0,"sum":0}')])});assert.equal(result.passed,false);assert.equal(result.error,'INVALID_CSV');
 }
});

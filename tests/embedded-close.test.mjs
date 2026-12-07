import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createEmbeddedHive} from '../examples/embedded-core.mjs';
import {Store} from '../server/store.mjs';
test('embedded_close_keeps_data_ownership_until_owned_file_operations_have_settled',async t=>{await mkdir('data/qa/embedded-close',{recursive:true});const dataDir=resolve(await mkdtemp('data/qa/embedded-close/case-'));const hive=await createEmbeddedHive({dataDir,capability:()=>({ready:true,profile:'fixture'}),adapterFactory:()=>({async close(){}})}),lease=await hive.runtime.artifacts.blobs.transfers.begin({mode:'read'});let closed=false,closing;try{closing=hive.close().then(()=>{closed=true;});await new Promise(r=>setTimeout(r,30));assert.equal(lease.signal.aborted,true,'Close must cancel owned file operations');assert.equal(closed,false,'The owner lock must outlive unfinished I/O');assert.throws(()=>new Store(join(dataDir,'hive.sqlite')),{code:'DATA_DIRECTORY_BUSY'});}finally{lease.release();await closing;await hive.close();await rm(dataDir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {scopedPolicyDigest} from '../server/harness/capability.mjs';
import {requiredGateIds,makeCapabilityReport} from '../server/harness/gates.mjs';
for(const matching of [true,false])test('web_and_worker_use_effective_configuration_instead_of_environment_'+matching,{timeout:15000},async t=>{
 await mkdir('data/qa/app-config',{recursive:true});const dataDir=resolve(await mkdtemp('data/qa/app-config/case-'));t.after(()=>rm(dataDir,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
 // Synthetic capability metadata tests matching only; this is never live-model evidence.
 const report=makeCapabilityReport({configuration:{mode:'live',testFixture:true,model:matching?'configured-model':'environment-model',profile:'sdk',sdkVersion:'0.2.2rc2',runtimeVersion:'0.2.2rc2',policyDigest:scopedPolicyDigest({permissions:true})},gates:requiredGateIds.map(id=>({id,status:'pass',evidenceRefs:['synthetic-metadata-only']}))}),reportPath=join(dataDir,'fixture-capabilities.json');await writeFile(reportPath,JSON.stringify(report));
 const env={...process.env,DEEPSEEK_API_KEY:'',HIVE_MODEL:'environment-model',HIVE_CAPABILITY_REPORT:reportPath};const {stdout}=await promisify(execFile)(process.execPath,['tests/fixtures/app-config-parity.mjs',dataDir],{env,windowsHide:true,timeout:10000});const result=JSON.parse(stdout);assert.equal(result.ready,matching);assert.equal(result.model,'configured-model');assert.equal(result.configuration.model,'configured-model');assert.equal(result.configuration.profile,'sdk');assert.equal(result.configuration.permissions,true);assert.equal(result.configuration.turnTimeoutMs,1000);assert.equal(result.inputs,matching?1:0);assert.equal(result.status,matching?'awaiting_submission':'blocked');if(!matching)assert.equal(result.reason,'CAPABILITY_NOT_READY');
});

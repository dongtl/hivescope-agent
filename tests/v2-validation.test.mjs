import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { coreWorkspace } from './helpers/core-workspace.mjs';
import { runWorkbenchValidation } from './workbench-live.mjs';
import { summarizeValidation } from '../scripts/verify-v2.mjs';
test('dry run never calls a model or claims a real flow passed', async t => {
 const root=coreWorkspace(t), report=await runWorkbenchValidation({live:false,dataDir:root});
 assert.equal(report.mode,'not_run');assert.equal(report.passed,false);assert.equal(report.usage.providerRequests,0);assert.ok(Object.values(report.checks).every(check=>check.status==='not_run'));await assert.rejects(access(join(report.runDir,'app/hive.sqlite')));
 assert.ok(typeof report.configuration.appDataDir==='string');assert.ok(report.configuration.appDataDir.length<join(report.runDir,'app').length);await assert.rejects(access(join(report.configuration.appDataDir,'hive.sqlite')));
});
test('summary cannot turn skipped or simulated live validation into a passing release',()=>{
 const passed={status:'passed',passed:true},base={unit:passed,build:passed,ui:passed,legacy:passed,live:{...passed,mode:'live'}};
 assert.equal(summarizeValidation(base).passed,true);
 assert.equal(summarizeValidation({...base,live:{...passed,mode:'not_run'}}).passed,false);
 assert.equal(summarizeValidation({...base,live:{...passed,mode:'simulation'}}).passed,false);
 assert.equal(summarizeValidation({...base,ui:{status:'not_run',passed:false}}).passed,false);
});

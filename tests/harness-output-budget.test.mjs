import test from 'node:test';
import assert from 'node:assert/strict';
import * as adapter from '../server/harness/deepseek.mjs';

test('native output allowance is configurable without a hidden 4096-token limit',()=>{
 assert.equal(typeof adapter.nativeMaxTokens,'function');
 assert.equal(adapter.nativeMaxTokens({},{}),undefined,'Unset output allowance must retain the official Harness/provider default');
 assert.equal(adapter.nativeMaxTokens({maxTokens:32768},{HIVE_MODEL_MAX_TOKENS:'8192'}),32768);
 assert.equal(adapter.nativeMaxTokens({},{HIVE_MODEL_MAX_TOKENS:'8192'}),8192);
 for(const value of ['0','-1','NaN','1.5','9007199254740992'])assert.throws(()=>adapter.nativeMaxTokens({},{HIVE_MODEL_MAX_TOKENS:value}),{code:'INVALID_OUTPUT_BUDGET'});
});

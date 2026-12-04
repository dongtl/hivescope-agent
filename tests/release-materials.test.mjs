import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';

test('source-available grant keeps internal use free and external commercial grants separate',async()=>{
 const license=await readFile('LICENSE','utf8'),notice=await readFile('NOTICE','utf8'),internal=await readFile('COMMUNITY_PERMISSION.md','utf8'),commercial=await readFile('COMMERCIAL-LICENSE.md','utf8');
 assert.match(license,/PolyForm Noncommercial License 1\.0\.0/);assert.match(notice,/Copyright.*2026 dongtl/);assert.match(internal,/internal business/i);assert.match(internal,/external commercial/i);assert.match(commercial,/separate written/i);assert.match(commercial,/third.party/i);
});
test('both READMEs link complete language variants and a tracked secret-free setup template',async()=>{
 const en=await readFile('README.md','utf8'),zh=await readFile('README.zh-CN.md','utf8'),env=await readFile('config/env.example','utf8');
 assert.match(en,/README\.zh-CN\.md/);assert.match(zh,/README\.md/);assert.match(en,/source.available/i);assert.match(zh,/源码可用/);assert.match(en,/config\/env\.example/);assert.match(zh,/config\/env\.example/);
 assert.match(env,/^DEEPSEEK_API_KEY=\s*$/m);assert.doesNotMatch(env,/sk-[A-Za-z0-9_-]{20,}/);
 const index=JSON.parse(await readFile('docs/languages.json','utf8'));assert.ok(index.guides.length>=16);
 for(const guide of index.guides){await access(guide.en);await access(guide.zh);}
});
test('dependency inventory preserves actual license documents and unresolved runtime payload terms',async()=>{
 const inventory=JSON.parse(await readFile('third_party/dependencies.json','utf8'));assert.equal(inventory.schema,1);assert.ok(inventory.npm.length>=119);assert.ok(inventory.python.some(p=>p.name==='pypdf'));assert.ok(inventory.unresolved.some(x=>x.id==='harness-native-payload-terms'));
 for(const item of [...inventory.npm,...inventory.python]){assert.ok(item.name&&item.version&&item.declaredLicense);}
 for(const item of inventory.documents){const bytes=await readFile(item.path);assert.equal(createHash('sha256').update(bytes).digest('hex'),item.sha256,item.path);}
 assert.ok(inventory.documents.some(d=>/lucide/i.test(d.component)));assert.ok(inventory.documents.some(d=>/runtime.*notices/i.test(d.id)));assert.ok(inventory.documents.some(d=>/typescript.*third.party/i.test(d.id)));
});

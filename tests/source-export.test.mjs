import test from 'node:test';
import assert from 'node:assert/strict';
import {publishablePath} from '../scripts/release/policy.mjs';
import {readSourceTar} from '../scripts/release/tar.mjs';
import {sourcePaths,readSourceFile} from '../scripts/release-check.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,relative} from 'node:path';
import {pathToFileURL} from 'node:url';

test('Windows path aliases still exclude files outside the Git index',{skip:process.platform!=='win32'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'hive-source-case-'));
 const git=args=>execFileSync('git',['-c','core.bare=false',...args],{cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 try{
  git(['init','-q']);await writeFile(join(root,'README.md'),'tracked');git(['add','README.md']);await mkdir(join(root,'server'));await writeFile(join(root,'server/untracked.mjs'),'private untracked fixture');
  const aliases=[root.toLowerCase(),root.replace(/hive-source-case-/i,'HIVE-SOURCE-CASE-')];
  for(const alias of aliases)assert.deepEqual(await sourcePaths(alias),['README.md'],'Different Windows spellings of one checkout must use its Git index');
 }finally{const safe=relative(resolve(tmpdir()),resolve(root));assert.ok(safe.startsWith('hive-source-case-')&&!safe.includes('..')&&!safe.includes('/')&&!safe.includes('\\'));await rm(root,{recursive:true,force:true});}
});

test('a Git checkout cannot fall back to untracked file enumeration when Git is unavailable',async()=>{
 const root=await mkdtemp(join(tmpdir(),'hive-source-git-error-'));
 const git=args=>execFileSync('git',['-c','core.bare=false',...args],{cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 try{
  git(['init','-q']);await writeFile(join(root,'README.md'),'tracked');git(['add','README.md']);await mkdir(join(root,'server'));await writeFile(join(root,'server/untracked.mjs'),'private untracked fixture');await mkdir(join(root,'empty-path'));
  const moduleURL=pathToFileURL(resolve('scripts/release-check.mjs')).href,script=`import assert from 'node:assert/strict';import {sourcePaths} from ${JSON.stringify(moduleURL)};await assert.rejects(sourcePaths(${JSON.stringify(root)}),/Cannot inspect tracked source files/);`;
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));env.PATH=join(root,'empty-path');
  execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 }finally{const safe=relative(resolve(tmpdir()),resolve(root));assert.ok(safe.startsWith('hive-source-git-error-')&&!safe.includes('..')&&!safe.includes('/')&&!safe.includes('\\'));await rm(root,{recursive:true,force:true});}
});

test('clean source export rejects private paths, binaries and historical assets without reading their content',()=>{
 for(const path of ['hivescope-backups/manifest.json','docs/hivescope-backups/bundle/manifest.json','examples/hivescope-backups/bundle/settings/files.json','.env','.env.example','.envrc','client-notes.pdf','notes/unpublished.txt','server/private.pdf','config/.env.local','data/hive.sqlite','.git/config','.worktrees/a/server.mjs','.venv/Lib/a.py','node_modules/react/index.js','docs/superpowers/spec.md','docs/model-chat.png','design/hivescope.pen','runtime/dsh.exe','keys/private.pem','../outside.txt','C:/Users/private.txt','/etc/passwd'])assert.equal(publishablePath(path),false,path);
 for(const path of ['README.md','README.zh-CN.md','LICENSE','NOTICE','config/env.example','examples/core-code-workspace/contract.md','server/main.mjs','shared/messages.mjs','shared/i18n.d.mts','shared/legacy-event-text.d.mts','tests/i18n.test.mjs','third_party/licenses/npm/react-19.3.1/LICENSE','docs/images/workspace-en.png'])assert.equal(publishablePath(path),true,path);
});

test('actual Git archive omits secrets, private history, old assets and compiled output',async()=>{
 const root=await mkdtemp(join(tmpdir(),'hive-source-export-'));
 const git=args=>execFileSync('git',['-c','core.bare=false',...args],{cwd:root,windowsHide:true});
 try{
  git(['init','-q']);
  const {readFile}=await import('node:fs/promises');await writeFile(join(root,'.gitattributes'),await readFile('.gitattributes'));
  for(const [name,body] of Object.entries({'hivescope-backups/bundle/manifest.json':'private fixture','docs/hivescope-backups/bundle/session.json':'private fixture','examples/hivescope-backups/bundle/settings/files.json':'private fixture','README.md':'public','.env':'private fixture','data/session.txt':'private fixture','docs/superpowers/spec.md':'internal','docs/old.png':'unverified','design/a.pen':'unverified','dist/index.html':'compiled','docs/images/workspace-en.png':'known fixture','config/env.example':'DEEPSEEK_API_KEY='})){
   await mkdir(join(root,name,'..'),{recursive:true});await writeFile(join(root,name),body);
  }
  git(['add','-f','.']);git(['-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','fixture']);
  await mkdir(join(root,'server'));await writeFile(join(root,'server','untracked.mjs'),'private untracked fixture');assert.ok(!(await sourcePaths(root)).includes('server/untracked.mjs'));
  const privateRoot=join(root,'outside');await mkdir(privateRoot);await writeFile(join(privateRoot,'example.mjs'),'private linked fixture');await (await import('node:fs/promises')).symlink(privateRoot,join(root,'web'),process.platform==='win32'?'junction':'dir');await assert.rejects(readSourceFile(root,'web/example.mjs'),/link|scope/i);
  const tar=git(['archive','--format=tar','HEAD']),files=readSourceTar(tar);
  assert.deepEqual(files.map(x=>x.path).sort(),['.gitattributes','README.md','config/env.example','docs/images/workspace-en.png'].sort());
  assert.equal(files.find(x=>x.path==='README.md').bytes.toString(),'public');
 }finally{const safe=relative(resolve(tmpdir()),resolve(root));assert.ok(safe.startsWith('hive-source-export-')&&!safe.includes('..')&&!safe.includes('/')&&!safe.includes('\\'));await rm(root,{recursive:true,force:true});}
});
test('source tar validation rejects unsafe archive paths and links',()=>{
 const archive=(path,type='0')=>{const head=Buffer.alloc(512);head.write(path);head.write('0000644\0',100);head.write('0000000\0',108);head.write('0000000\0',116);head.write('00000000000\0',124);head.fill(32,148,156);head.write(type,156);const sum=head.reduce((n,b)=>n+b,0);head.write(sum.toString(8).padStart(6,'0')+'\0 ',148);return Buffer.concat([head,Buffer.alloc(1024)]);};
 assert.throws(()=>readSourceTar(archive('../secret')),/unsafe/i);assert.throws(()=>readSourceTar(archive('.env')),/private|excluded/i);assert.throws(()=>readSourceTar(archive('readme','2')),/link|type/i);
});

test('default_backup_directories_are_git_ignored_at_any_data_root_depth',async()=>{const root=await mkdtemp(join(tmpdir(),'hive-backup-ignore-'));const git=args=>execFileSync('git',['-c','core.bare=false',...args],{cwd:root,windowsHide:true,encoding:'utf8'});try{git(['init','-q']);const {readFile}=await import('node:fs/promises');await writeFile(join(root,'.gitignore'),await readFile('.gitignore'));for(const path of ['hivescope-backups/bundle/manifest.json','docs/hivescope-backups/bundle/session.json','examples/hivescope-backups/bundle/settings/files.json']){await mkdir(join(root,path,'..'),{recursive:true});await writeFile(join(root,path),'private synthetic placeholder');assert.match(git(['check-ignore',path]),/hivescope-backups/);}}finally{const safe=relative(resolve(tmpdir()),resolve(root));assert.ok(safe.startsWith('hive-backup-ignore-')&&!safe.includes('..')&&!safe.includes('/')&&!safe.includes('\\'));await rm(root,{recursive:true,force:true});}});

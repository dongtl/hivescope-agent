import {readFile,readdir,lstat,realpath} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,dirname,posix} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {publishablePath} from './release/policy.mjs';

export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function sourcePaths(root){
 let checkout=false;
 try{await lstat(resolve(root,'.git'));checkout=true;}catch(error){if(error.code!=='ENOENT')throw error;}
 try{
  const top=execFileSync('git',['-c','core.bare=false','rev-parse','--show-toplevel'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore'],windowsHide:true}).trim();
  const [actual,requested]=await Promise.all([realpath(top),realpath(root)]),identity=path=>process.platform==='win32'?path.toLowerCase():path;
  if(identity(actual)===identity(requested))return [...new Set(execFileSync('git',['-c','core.bare=false','ls-files','-z','--cached'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']}).toString().split('\0').filter(Boolean))].filter(path=>publishablePath(path));
 }catch{if(checkout)throw Error('Cannot inspect tracked source files in this Git checkout');}
 if(checkout)throw Error('Cannot inspect tracked source files in this Git checkout');
 const paths=[];
 const walk=async folder=>{for(const item of await readdir(resolve(root,folder),{withFileTypes:true})){const name=folder?folder+'/'+item.name:item.name;if(!publishablePath(name,{directory:item.isDirectory()}))continue;if(item.isSymbolicLink())throw Error('Source links are forbidden: '+name);if(item.isDirectory())await walk(name);else paths.push(name);}};
 await walk('');return paths;
}
export async function readSourceFile(root,path){
 if(!publishablePath(path))throw Error('Outside public source scope: '+path);
 let current=resolve(root);const rootInfo=await lstat(current);if(rootInfo.isSymbolicLink()||!rootInfo.isDirectory())throw Error('Source root link/non-directory forbidden');
 const parts=path.split('/');for(let i=0;i<parts.length;i++){current=resolve(current,parts[i]);const info=await lstat(current);if(info.isSymbolicLink()||(i<parts.length-1?!info.isDirectory():!info.isFile()))throw Error('Source ancestor link/non-file forbidden: '+path);}
 return readFile(current);
}
export async function checkRelease({root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),entries}={}){
 const paths=entries?entries.map(x=>x.path):await sourcePaths(root),set=new Set(paths),lookup=entries&&new Map(entries.map(x=>[x.path,x.bytes])),issues=[],checks=[];
 const bytes=async name=>{if(!set.has(name))throw Error('Required source file missing: '+name);if(lookup)return lookup.get(name);return readSourceFile(root,name);};
 const json=async name=>JSON.parse((await bytes(name)).toString());
 const requireCheck=(ok,message)=>{if(!ok)issues.push(message);};
 const standard=await json('third_party/project-license.json');requireCheck(hash(await bytes('LICENSE'))===standard.sha256,'Standard license differs from upstream digest');
 for(const name of ['NOTICE','COMMUNITY_PERMISSION.md','COMMUNITY_PERMISSION.zh-CN.md','COMMERCIAL-LICENSE.md','COMMERCIAL-LICENSE.zh-CN.md','CLA.md','CLA.zh-CN.md','CONTRIBUTING.md','CONTRIBUTING.zh-CN.md','SECURITY.md','SECURITY.zh-CN.md','THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.zh-CN.md','README.md','README.zh-CN.md'])await bytes(name);
 requireCheck(/2026 dongtl/.test((await bytes('NOTICE')).toString()),'Owner notice is missing');checks.push('standard license, explicit owner and paired grant/contribution/security documents');
 const env=(await bytes('config/env.example')).toString();requireCheck(/^DEEPSEEK_API_KEY=\s*$/m.test(env),'Template must have a blank model credential');
 const languages=await json('docs/languages.json');requireCheck(languages.guides.length>=16,'Public documentation pairs are incomplete');for(const item of languages.guides){await bytes(item.en);await bytes(item.zh);}checks.push('tracked setup template and paired public guides');
 const lock=await json('package-lock.json'),inventory=await json('third_party/dependencies.json'),records=Object.entries(lock.packages).filter(([key])=>key),indexed=new Map(inventory.npm.map(x=>[x.lockPath,x]));
 requireCheck(records.length===inventory.npm.length,'Lockfile/inventory package count mismatch');
 for(const [path,item] of records){const recorded=indexed.get(path);requireCheck(recorded?.version===item.version&&recorded?.declaredLicense===(item.license||'UNKNOWN'),'Dependency inventory differs: '+path);}
 for(const item of inventory.documents)requireCheck(hash(await bytes(item.path))===item.sha256,'Notice checksum mismatch: '+item.path);
 requireCheck(inventory.unresolved.some(x=>x.id==='harness-native-payload-terms'&&!x.sourceOnlyBlocker),'Unresolved upstream runtime disclosure is missing');checks.push('locked dependencies and original notice checksums');
 const assets=await json('third_party/assets.json'),knownAssets=new Map(assets.assets.map(x=>[x.path,x]));
 const noticePaths=new Set(inventory.documents.map(x=>x.path));
 for(const [path,asset] of knownAssets){requireCheck(asset.generator&&asset.provenance&&asset.sha256,'Asset provenance missing: '+path);requireCheck(hash(await bytes(path))===asset.sha256,'Asset checksum mismatch: '+path);}
 for(const path of paths){
  requireCheck(publishablePath(path),'Excluded source path: '+path);
  if(path.startsWith('third_party/licenses/'))requireCheck(noticePaths.has(path),'Unreviewed notice file: '+path);
  if(/\.(?:png|jpe?g|gif|webp|svg)$/i.test(path)){requireCheck(knownAssets.has(path),'Unreviewed image: '+path);continue;}
  const content=(await bytes(path)).toString('utf8');
  // Only public source text is scanned. Never read .env, data, homes or runtime profiles.
  const rules=[['private-key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],['provider-key',/\bsk-[a-zA-Z0-9_-]{32,}\b/],['github-token',/\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{30,}\b/],['private-user-path',/[CD]:[\\/]Users[\\/]81458[\\/]/i]];
  for(const [id,pattern] of rules)requireCheck(!pattern.test(content),'Sensitive source pattern '+id+' in '+path+' (value redacted)');
  // Verbatim upstream notices refer to their own source trees. Their byte hashes,
  // rather than this repository's link graph, are the integrity contract.
  if(path.endsWith('.md')&&!path.startsWith('third_party/licenses/')){
   for(const match of content.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g)){
    let target=match[1].replace(/^<|>$/g,'');if(/^(?:https?:|mailto:|#)/i.test(target))continue;target=target.split(/[?#]/)[0];
    try{target=decodeURIComponent(target);}catch{issues.push('Malformed documentation target in '+path);continue;}
    const linked=posix.normalize(posix.join(posix.dirname(path),target));requireCheck(set.has(linked)||paths.some(p=>p.startsWith(linked.replace(/\/$/,'')+'/')),'Broken public link in '+path+': '+target);
   }
  }
 }
 checks.push('public links, asset provenance and source-only sensitive-pattern scan');
 if(issues.length)throw Error('Release checks failed:\n'+issues.join('\n'));
 return {passed:true,scope:'source-only',files:paths.length,checks,unresolved:inventory.unresolved.map(x=>({id:x.id,blocks:x.blocks,sourceOnlyBlocker:x.sourceOnlyBlocker})),limitations:['Pattern scans are not a full secret-history audit.','No binary closure or external commercial service is cleared by this source-only check.','No publication or remote CI is performed.']};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{console.log(JSON.stringify(await checkRelease(),null,2));}catch(error){console.error(error.message);process.exitCode=1;}}

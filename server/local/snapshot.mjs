import {readdir,lstat,realpath} from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {artifactPath,fingerprint} from '../artifacts/store.mjs';
import {digest,fail} from '../core/contracts.mjs';
export const defaultExcludes=['.git','node_modules','.venv','__pycache__','.env','.env.*','.npmrc','.pypirc','.netrc'];
export const ignored=(path,rules)=>{const fold=s=>process.platform==='win32'?s.toLowerCase():s;path=fold(path);return path.split('/').some(part=>part.startsWith('.hivescope-')||part==='.git')||rules.map(fold).some(rule=>path===rule||path.startsWith(rule+'/')||!rule.includes('/')&&path.split('/').some(part=>rule.endsWith('*')?part.startsWith(rule.slice(0,-1)):part===rule));};
export async function captureProject(blobs,root,{signal,excludes=defaultExcludes,managedRoot}={}){
 if(!Array.isArray(excludes)||excludes.some(value=>typeof value!=='string'||!value||value.includes('..')||value.includes('\\')))fail('INVALID_COMMAND','目录排除规则无效');
 const canonical=await realpath(root),files=[],excluded=[];excludes=[...excludes];if(managedRoot){const managed=await realpath(managedRoot),within=relative(canonical,managed);if(!within)fail('LOCAL_INTERNAL_DIRECTORY','不能把 HiveScope 自身的数据目录作为项目连接');if(!isAbsolute(within)&&within!=='..'&&!within.startsWith('..\\')&&!within.startsWith('../'))excludes.push(within.replaceAll('\\','/'));}excludes=[...new Set(excludes)];let excludedCount=0;const maxFiles=Number(process.env.HIVE_WORKSPACE_FILE_COUNT||100000);if(!Number.isSafeInteger(maxFiles)||maxFiles<1)fail('INVALID_COMMAND','项目文件预算无效');
 async function scan(prefix='',rows=[]){for(const entry of await readdir(join(canonical,prefix),{withFileTypes:true})){signal?.throwIfAborted();const path=prefix?prefix+'/'+entry.name:entry.name;
  if(entry.name==='.git'||ignored(path,excludes)||entry.isSymbolicLink()){excludedCount++;if(excluded.length<100)excluded.push({path,reason:entry.isSymbolicLink()?'link':'excluded'});continue;}
  artifactPath(path);if(entry.isDirectory())await scan(path,rows);else if(entry.isFile()){const info=await lstat(join(canonical,path));rows.push({path,identity:fingerprint(info),size:info.size});if(rows.length>maxFiles)fail('WORKSPACE_FILE_LIMIT','项目文件数量超过配置的扫描预算');}
 }return rows;}
 const before=(await scan()).sort((a,b)=>a.path.localeCompare(b.path));
 for(const file of before){signal?.throwIfAborted();const blob=await blobs.importFile(join(canonical,file.path),{signal,maxBytes:blobs.policy.policy.maxFileBytes});files.push({path:file.path,...blob});}
 const count=excludedCount,preview=[...excluded];excludedCount=0;excluded.length=0;const after=(await scan()).sort((a,b)=>a.path.localeCompare(b.path));if(JSON.stringify(before)!==JSON.stringify(after))fail('WORKSPACE_SOURCE_CHANGED','扫描期间项目文件发生变化，请重试');
 const body={schema:1,files};return {...body,digest:digest(body),fileCount:files.length,totalBytes:files.reduce((n,f)=>n+f.size,0),excluded:preview,excludedCount:count,excludes:[...excludes]};
}

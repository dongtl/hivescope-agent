import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {checkRelease,hash} from './release-check.mjs';
import {readSourceTar} from './release/tar.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const git=args=>execFileSync('git',['-c','core.bare=false',...args],{cwd:root,windowsHide:true,maxBuffer:80*1024*1024});
try{
 const status=git(['status','--porcelain','--untracked-files=no']).toString();if(status.trim())throw Error('Commit tracked/index changes before exporting. User-owned untracked files are not staged or read.');
 const commit=git(['rev-parse','HEAD']).toString().trim(),archive=git(['archive','--format=tar','HEAD']),entries=readSourceTar(archive);
 const check=await checkRelease({root,entries});
 const output=resolve(root,'data/releases');await mkdir(output,{recursive:true});
 const basename='HiveScope-source-'+commit.slice(0,12)+'-'+new Date().toISOString().replace(/[:.]/g,'-'),file=resolve(output,basename+'.tar.gz'),compressed=gzipSync(archive);
 const manifest={schema:1,scope:'source-only',commit,archive:basename+'.tar.gz',sha256:hash(compressed),bytes:compressed.length,files:entries.map(x=>({path:x.path,bytes:x.bytes.length,sha256:hash(x.bytes)})),check};
 await writeFile(file,compressed,{flag:'wx'});await writeFile(resolve(output,basename+'.manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
 console.log(JSON.stringify({passed:true,archive:file,manifest:resolve(output,basename+'.manifest.json'),sha256:manifest.sha256,files:entries.length,scope:check.scope},null,2));
}catch(error){console.error(error.message);process.exitCode=1;}

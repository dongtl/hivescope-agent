import {readFile,writeFile,readdir,mkdir,copyFile,access} from 'node:fs/promises';
import {resolve,dirname,join,relative,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {harnessPython} from '../server/harness.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const target=join(root,'third_party'),documents=[];
await mkdir(join(target,'licenses'),{recursive:true});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const safe=value=>value.replace(/[^A-Za-z0-9._-]/g,'_');
async function archive(source,parts,meta){
 const bytes=await readFile(source),path=join(target,'licenses',...parts);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
 documents.push({...meta,path:relative(root,path).replaceAll('\\','/'),sha256:sha(bytes)});return relative(root,path).replaceAll('\\','/');
}
const lock=JSON.parse(await readFile(join(root,'package-lock.json'),'utf8')),npm=[];
for(const [path,item] of Object.entries(lock.packages||{})){
 if(!path)continue;const name=item.name||path.replace(/^.*node_modules\//,''),record={name,version:item.version,declaredLicense:item.license||'UNKNOWN',lockPath:path,development:item.dev===true,optional:item.optional===true,documents:[]};
 const installed=join(root,path);let names;try{names=await readdir(installed,{withFileTypes:true});}catch(error){if(error.code!=='ENOENT')throw error;}
 if(names){
  const actual=JSON.parse(await readFile(join(installed,'package.json'),'utf8'));if(actual.version!==item.version)throw Error('Installed version differs from lock: '+path);
  for(const entry of names){if(!entry.isFile()||!/(?:^licen[cs]e(?:\..*)?$|notice|third.?party)/i.test(entry.name))continue;
   const id='npm:'+name+':'+entry.name.toLowerCase().replaceAll('thirdparty','third-party');record.documents.push(await archive(join(installed,entry.name),['npm',safe(name+'-'+item.version),entry.name],{id,component:name,version:item.version,source:path+'/'+entry.name}));
  }
  record.textAvailability=record.documents.length?'archived':'no-top-level-document-found';
 }else record.textAvailability='not-installed-optional-or-platform-package';
 npm.push(record);
}

const pythonScript=String.raw`
import json,re,sys
from importlib.metadata import distribution,PackageNotFoundError
todo=['deepseek-harness-sdk','deepseek-harness-runtime-bin','pypdf'];seen=set();rows=[]
while todo:
 name=todo.pop(0).lower().replace('_','-')
 if name in seen:continue
 seen.add(name);d=distribution(name);m=d.metadata;license=m.get('License-Expression') or m.get('License')
 if not license:
  known=[s for s in m.get_all('Classifier',[]) if s.startswith('License ::')]
  license='; '.join(known) or 'UNKNOWN'
 files=[]
 for entry in d.files or []:
  text=str(entry).replace('\\','/');leaf=text.rsplit('/',1)[-1]
  if '.dist-info/' not in text or not re.search(r'(^licen[cs]e(?:\..*)?$|notice|third.?party)',leaf,re.I):continue
  path=d.locate_file(entry).resolve();base=d.locate_file('').resolve()
  if not path.is_relative_to(base):raise RuntimeError('License path outside installed distribution')
  if path.is_file():files.append({'path':str(path),'relative':text,'name':leaf})
 requires=[]
 for raw in d.requires or []:
  if re.search(r'\bextra\s*[=!]',raw):continue
  dep=re.split(r'[;\[ (<>=!~]',raw.strip())[0]
  try:distribution(dep)
  except PackageNotFoundError:continue
  requires.append(dep);todo.append(dep)
 rows.append({'name':m['Name'],'version':d.version,'declaredLicense':license,'requires':requires,'files':files})
print(json.dumps(rows))
`;
const raw=execFileSync(harnessPython(),['-B','-c',pythonScript],{encoding:'utf8',windowsHide:true,timeout:20000,maxBuffer:4*1024**2}),python=[];
for(const item of JSON.parse(raw)){
 const record={name:item.name,version:item.version,declaredLicense:item.declaredLicense,requires:item.requires,documents:[]};
 for(const file of item.files){
  const special=/runtime-bin/.test(item.name)&&/third.?party/i.test(file.name),id=special?'python:harness-runtime-third-party-notices':'python:'+item.name+':'+file.name;
  record.documents.push(await archive(file.path,['python',safe(item.name+'-'+item.version),file.name],{id,component:item.name,version:item.version,source:file.relative}));
 }
 python.push(record);
}
const inventory={schema:1,scope:'Source-only project release; dependencies are installed separately. Declarations are not a full binary-closure clearance.',npm:npm.sort((a,b)=>a.lockPath.localeCompare(b.lockPath)),python:python.sort((a,b)=>a.name.localeCompare(b.name)),documents,unresolved:[
 {id:'harness-native-payload-terms',blocks:['bundled-runtime','hosted-commercial-runtime-review'],sourceOnlyBlocker:false,details:'The runtime upstream notice references Claude SDK/platform payload special terms that are not separately available in the installed text. The notice is not the full native closure and does not prove every disclosed optional component is embedded. Review actual payloads and provider terms before bundling or hosted commercial use.',evidence:'third_party/licenses/python/deepseek-harness-runtime-bin-0.2.2rc2/THIRD_PARTY_NOTICES.md'},
 {id:'historical-asset-provenance',blocks:['export-of-unverified-historical-assets'],sourceOnlyBlocker:false,details:'Historical PNG/design copies lack complete authorship/material provenance. They remain private and are excluded from the clean source export. New public screenshots are generated from synthetic fixtures.',evidence:'third_party/assets.json'}
]};
if(npm.some(item=>item.declaredLicense==='UNKNOWN')||python.some(item=>item.declaredLicense==='UNKNOWN'))throw Error('A dependency has no license declaration');
await writeFile(join(target,'dependencies.json'),JSON.stringify(inventory,null,2)+'\n');
console.log(JSON.stringify({npm:npm.length,python:python.length,documents:documents.length,unresolved:inventory.unresolved.map(item=>item.id)}));

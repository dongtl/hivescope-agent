import {DatabaseSync} from 'node:sqlite';
import {mkdir,open,readFile,readdir,lstat,realpath,writeFile,unlink,chmod,rename} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve,dirname,relative,isAbsolute,sep,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {acquireDataOwnership,restoreMarker} from './ownership.mjs';
import {harnessPython} from '../harness.mjs';
import {commandEnv} from '../tools/terminal.mjs';
const projectRoot=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const fail=(code,detail='')=>{throw Object.assign(Error(code+(detail?': '+detail:'')),{code});};
const missing=e=>{if(e.code==='ENOENT')return null;throw e;};
const sha=x=>createHash('sha256').update(x).digest('hex');
const fold=x=>x.toLowerCase();
const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.mode].map(String).join(':');
const validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export const resolveBackupDataDir=({dataDir,env=process.env,projectRoot:root=projectRoot}={})=>resolve(dataDir||env.HIVE_DATA_DIR||join(root,'data'));
function portable(path){if(typeof path!=='string'||!path||path.length>4096||path.includes('\\')||path.includes(':')||path.startsWith('/')||path.split('/').some(x=>!x||['.','..'].includes(x)||/[<>|?*\u0000-\u001f]/.test(x)||/[. ]$/.test(x)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x)))fail('BACKUP_PATH_INVALID');return path;}
const child=(root,path)=>join(root,...portable(path).split('/'));
async function noLinks(path){const absolute=resolve(path),parts=[];let current=absolute;while(true){parts.push(current);const parent=dirname(current);if(parent===current)break;current=parent;}for(const p of parts.reverse()){const s=await lstat(p).catch(missing);if(s&&(s.isSymbolicLink()||p!==absolute&&!s.isDirectory()))fail('BACKUP_PATH_INVALID');}return absolute;}
async function canonicalFuture(path){await noLinks(path);let p=resolve(path),tail=[];while(!existsSync(p)){const parent=dirname(p);if(parent===p)fail('BACKUP_PATH_INVALID','No existing root for this path');tail.unshift(basename(p));p=parent;}return resolve(await realpath(p),...tail);}
function disjoint(a,b){const x=fold(resolve(a)),y=fold(resolve(b));if(x===y||x.startsWith(y+sep)||y.startsWith(x+sep))fail('BACKUP_PATH_OVERLAP');}
const excluded=path=>['qa','backups'].includes(path.split('/')[0])||['hive.sqlite','hive.sqlite-wal','hive.sqlite-shm','hive.sqlite-journal','coordinator.sqlite','coordinator.sqlite-wal','coordinator.sqlite-shm','coordinator.sqlite-journal'].includes(path);
async function inventory(root,{exclude=()=>false,signal}={}){
 const rows=[];async function walk(path=''){signal?.throwIfAborted();for(const name of (await readdir(path?child(root,path):root)).sort()){const p=path?path+'/'+name:name;if(exclude(p))continue;portable(p);const s=await lstat(child(root,p),{bigint:true});if(s.isSymbolicLink()||!s.isFile()&&!s.isDirectory())fail('BACKUP_PATH_INVALID',p);rows.push({path:p,kind:s.isDirectory()?'directory':'file',fingerprint:identity(s),mode:Number(s.mode)&0o777,...(s.isFile()?{size:Number(s.size)}:{})});if(s.isDirectory())await walk(p);}}await walk();return rows;
}
async function hashFile(file,signal){const before=await lstat(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink())fail('BACKUP_PATH_INVALID');const h=await open(file,'r'),hash=createHash('sha256');try{if(identity(await h.stat({bigint:true}))!==identity(before))fail('BACKUP_SOURCE_CHANGED');for await(const c of h.createReadStream({autoClose:false})){signal?.throwIfAborted();hash.update(c);}if(identity(await h.stat({bigint:true}))!==identity(before)||identity(await lstat(file,{bigint:true}))!==identity(before))fail('BACKUP_SOURCE_CHANGED');return hash.digest('hex');}finally{await h.close();}}
async function copyFile(source,dest,{signal,expected}={}){
 await noLinks(source);await noLinks(dest);const before=await lstat(source,{bigint:true});if(!before.isFile()||before.isSymbolicLink())fail('BACKUP_PATH_INVALID');await mkdir(dirname(dest),{recursive:true});const input=await open(source,'r');let output;const hash=createHash('sha256');
 try{if(identity(await input.stat({bigint:true}))!==identity(before))fail('BACKUP_SOURCE_CHANGED');output=await open(dest,'wx',Number(before.mode)&0o777);for await(const c of input.createReadStream({autoClose:false})){signal?.throwIfAborted();hash.update(c);await output.writeFile(c);}await output.sync();const digest=hash.digest('hex');if(expected&&digest!==expected)fail('BACKUP_INTEGRITY');if(identity(await input.stat({bigint:true}))!==identity(before)||identity(await lstat(source,{bigint:true}))!==identity(before))fail('BACKUP_SOURCE_CHANGED');return {kind:'file',size:Number(before.size),digest,mode:Number(before.mode)&0o777};}finally{await output?.close();await input.close();}
}
const absent=pid=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}};
async function json(file){await noLinks(file);try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code==='ENOENT')fail('BACKUP_REFERENCE_MISSING');fail('BACKUP_RECORD_INVALID');}}
function dbEntities(db){if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='core_entities'").get())return [];return db.prepare('SELECT streamId,kind,body FROM core_entities WHERE body IS NOT NULL').all().map(r=>({...r,body:JSON.parse(r.body)}));}
async function terminalStopped(m){
 // Existing positive completion proof is sufficient. Ambiguous records never trigger stop/recovery here.
 if(m.result?.stopConfirmed===true)return true;
 if(m.version!==2||!absent(m.pid)||typeof m.jobName!=='string'||!/^Local\\HiveScope-[a-f0-9]{64}$/.test(m.jobName)||!Number.isSafeInteger(m.pid)||m.pid<=0)return false;
 return new Promise(resolve=>{const p=spawn(harnessPython(),['-B',fileURLToPath(new URL('../tools/terminal_worker.py',import.meta.url))],{env:commandEnv(),windowsHide:true,stdio:['pipe','pipe','pipe']});let output='',failed=false;const timer=setTimeout(()=>{failed=true;p.kill();},10000);p.stdout.setEncoding('utf8').on('data',c=>{if(output.length<4096)output+=c;else failed=true;});p.stderr.on('data',()=>{});p.on('error',()=>{failed=true;});p.on('close',()=>{clearTimeout(timer);try{resolve(!failed&&JSON.parse(output).stopConfirmed===true);}catch{resolve(false);}});p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify({inspect:true,jobName:m.jobName,pid:m.pid,processStart:m.processStart})+'\n');});
}
function legacyQuiescence(db){
 const has=table=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),proofs=[];
 if(has('legacy_pending_stops'))for(const row of db.prepare('SELECT * FROM legacy_pending_stops').all()){
  if(!Number.isSafeInteger(row.pid)||row.pid<=0||!absent(row.pid)||row.helperPid!==null&&(!Number.isSafeInteger(row.helperPid)||row.helperPid<=0||!absent(row.helperPid)))fail('BACKUP_WRITER_UNCONFIRMED','Legacy native stop remains unconfirmed');
  proofs.push({legacyWorkerId:row.workerId,proof:'recorded_legacy_processes_absent'});
 }
 if(has('runs'))for(const row of db.prepare('SELECT body FROM runs').all()){const stored=JSON.parse(row.body);if((stored.tasks||[]).some(t=>t.status==='running'))fail('BACKUP_WRITER_UNCONFIRMED','Settle legacy running tasks before backup');}
 if(has('run_entities'))for(const row of db.prepare("SELECT body FROM run_entities WHERE kind='tasks'").all())if(JSON.parse(row.body).status==='running')fail('BACKUP_WRITER_UNCONFIRMED','Settle legacy running tasks before backup');
 return proofs;
}
async function quiescence(root,rows,entities=[]){
 const proofs=[];for(const row of rows.filter(r=>r.kind==='file')){
  if(/^(core|conversations)\/sessions\/[^/]+\/session-ref\.json$/.test(row.path)){
   const ref=await json(child(root,row.path)),folder=dirname(child(root,row.path)),m=await json(join(folder,'bridge-recovery.json'));
   if(ref.nativeSessionId!==m.nativeSessionId||!(m.state==='stopped'&&m.confirmedNativeStop===true)&&!(Number.isSafeInteger(m.bridgePid)&&m.bridgePid>0&&Number.isSafeInteger(m.nativePid)&&m.nativePid>0&&absent(m.bridgePid)&&absent(m.nativePid)))fail('BACKUP_WRITER_UNCONFIRMED',row.path);proofs.push({path:row.path,identity:{agentId:ref.agentId,activationId:ref.activationId,scopeId:ref.scopeId,nativeSessionId:ref.nativeSessionId},proof:m.state==='stopped'&&m.confirmedNativeStop?'confirmed_stop':'recorded_processes_absent'});
  }
  if(/^local\/terminal\/[^/]+\/[a-f0-9]{64}\.json$/.test(row.path)){const m=await json(child(root,row.path));if(!await terminalStopped(m))fail('BACKUP_WRITER_UNCONFIRMED',row.path);proofs.push({path:row.path,proof:'terminal_stopped'});}
 }
 // A native ownership marker without its session identity is not safe to ignore.
 for(const row of rows.filter(r=>/^(core|conversations)\/sessions\/[^/]+\/bridge-recovery\.json$/.test(r.path)))if(!rows.some(r=>r.path===row.path.replace('bridge-recovery.json','session-ref.json')))fail('BACKUP_WRITER_UNCONFIRMED',row.path);
 const proven=new Map(proofs.map(p=>[p.path,p.identity])),conversations=new Map(entities.filter(e=>e.kind==='conversation').map(e=>[e.body.id,e.body]));
 const requireActivation=(prefix,ref)=>{const activation=ref?.activationId,identity=proven.get(prefix+'/sessions/'+activation+'/session-ref.json');if(typeof activation!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(activation)||!identity||['agentId','activationId','scopeId','nativeSessionId'].some(key=>ref[key]!==undefined&&ref[key]!==identity[key]))fail('BACKUP_WRITER_UNCONFIRMED','Database activation has no matching positive stop evidence');};
 for(const {kind,body,streamId} of entities){
  if(kind==='message'&&streamId.startsWith('conversation:')&&body.role==='user'&&body.nativeStarted===true&&body.nativeStopConfirmed!==true){const master=conversations.get(streamId.slice('conversation:'.length))?.master;requireActivation('conversations',master?.sessionRef||{...master,nativeSessionId:'hive-'+master?.activationId});}
  if(kind==='task'&&body.nativeStopConfirmed!==true&&(['running','quiescing','unknown'].includes(body.status)||body.status==='done'&&body.nativeStopConfirmed===false||body.cleanupState==='unknown'||body.status==='blocked'&&body.attemptId)){
   const agent=entities.find(e=>e.kind==='agent'&&e.streamId===streamId&&e.body.id===body.ownerId)?.body;requireActivation('core',agent?.sessionRef||{agentId:agent?.id,activationId:agent?.activationId,scopeId:agent?.scopeId,nativeSessionId:'hive-'+agent?.activationId});
  }
 }
 return proofs;
}
async function references(root,entries){
 for(const e of entries.filter(e=>e.kind==='file'&&/^core\/blobs\/[a-f0-9]{64}$/.test(e.path)))if(e.digest!==e.path.slice('core/blobs/'.length))fail('BACKUP_INTEGRITY','CAS address');
 const present=new Map(entries.map(r=>[r.path,r])),needed=new Set(),manifests=new Set(),sessions=[];const requireBlob=(hash,manifest=false)=>{if(!validHash(hash))fail('BACKUP_RECORD_INVALID');needed.add(hash);if(manifest)manifests.add(hash);};
 function walk(value){if(!value||typeof value!=='object')return;if(Array.isArray(value)){for(const v of value)walk(v);return;}if(['attachment','artifact'].includes(value.kind)&&value.digest)requireBlob(value.digest);if(value.kind==='candidate'&&/-file-\d+$/.test(value.id||'')&&value.digest)requireBlob(value.digest);for(const [key,v] of Object.entries(value)){if(key==='sessionRef'&&v?.adapter==='deepseek')sessions.push(v);walk(v);}}
 const db=new DatabaseSync(join(root,'hive.sqlite'),{readOnly:true});let entities;try{if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')fail('BACKUP_DATABASE_INVALID');entities=dbEntities(db);for(const {kind,body} of entities){walk(body);if(['attachment','artifact','artifactVersion'].includes(kind)&&body.digest)requireBlob(body.digest);if(kind==='candidate')for(const f of body.files||[])requireBlob(f.digest);if(kind==='connection')for(const ref of [...(body.snapshots||[]).map(s=>s.manifestRef),body.manifestRef].filter(Boolean))requireBlob(ref.digest,true);}}finally{db.close();}
 for(const e of entries.filter(r=>r.kind==='file'&&/^local\/(applies|diffs)\/[a-f0-9]{64}\.json$/.test(r.path))){const j=await json(child(root,e.path));walk(j);for(const row of [...(j.rows||[]),...(j.changes||[]),...(j.ops||[])])for(const h of [row.digest,row.baseDigest,row.originalDigest,...(row.acceptedBaseDigests||[]),...(row.lineageDigests||[])].filter(Boolean))requireBlob(h);}
 for(const e of entries.filter(r=>r.kind==='file'&&/^local\/workspaces\/.+\/ready\.json$/.test(r.path))){const ready=await json(child(root,e.path));if(ready.baselineDigest)requireBlob(ready.baselineDigest,true);}
 for(const h of manifests){if(!present.has('core/blobs/'+h))fail('BACKUP_REFERENCE_MISSING','manifest '+h);const m=await json(child(root,'core/blobs/'+h));for(const f of m.files||[])requireBlob(f.digest);for(const c of m.inheritedChanges||[])for(const h of [...(c.lineageDigests||[]),c.digest,c.baseDigest,c.originalDigest].filter(Boolean))requireBlob(h);}
 for(const h of needed){const e=present.get('core/blobs/'+h);if(!e||e.kind!=='file')fail('BACKUP_REFERENCE_MISSING','blob '+h);if(e.digest!==h&&await hashFile(child(root,e.path))!==h)fail('BACKUP_INTEGRITY','blob '+h);}
 for(const ref of sessions){if(!/^[A-Za-z0-9_-]{1,128}$/.test(ref.activationId||'')||ref.homeRef!==ref.activationId+'/native')fail('BACKUP_RECORD_INVALID');const matches=['core','conversations'].map(p=>p+'/sessions/'+ref.activationId).filter(p=>present.has(p+'/session-ref.json'));if(matches.length!==1)fail('BACKUP_REFERENCE_MISSING','session '+ref.activationId);const p=matches[0],saved=await json(child(root,p+'/session-ref.json'));if(saved.nativeSessionId!==ref.nativeSessionId||saved.activationId!==ref.activationId||saved.agentId!==ref.agentId||saved.scopeId!==ref.scopeId||present.get(p+'/native')?.kind!=='directory'||!present.has(p+'/bridge-recovery.json'))fail('BACKUP_REFERENCE_MISSING','session identity '+ref.activationId);const receiptPath=p+'/input-receipts.json',history=entries.filter(e=>e.kind==='file'&&e.path.startsWith(p+'/native/sessions/')&&[ref.nativeSessionId+'/session.v4.jsonl',ref.nativeSessionId+'/session.v4.jsonl.zstd'].some(tail=>e.path.endsWith('/'+tail)));let receipts=[];if(present.has(receiptPath)){receipts=await json(child(root,receiptPath));if(!Array.isArray(receipts)||receipts.some(pair=>!Array.isArray(pair)||pair.length!==2||!['issued','completed','interrupted','unknown'].includes(pair[1]?.state)))fail('BACKUP_RECORD_INVALID');}const admission=present.has(p+'/activation-admission.json')?await json(child(root,p+'/activation-admission.json')):null;if(admission&&(admission.schemaVersion!==1||admission.nativeSessionId!==ref.nativeSessionId||!['prepared','input_admitted'].includes(admission.state)))fail('BACKUP_RECORD_INVALID');if(receipts.length||admission?.state==='input_admitted'){if(!receipts.length||history.length!==1||history[0].size===0)fail('BACKUP_REFERENCE_MISSING','native history '+ref.activationId);}else if(admission?.state!=='prepared'||history.length>1)fail('BACKUP_REFERENCE_MISSING','prepared native session proof '+ref.activationId);}
 return {entities,blobs:needed.size,sessions:sessions.length};
}
function journalSidecars(j,c){
 if(!c||c.conversationId!==j.conversationId||typeof c.canonicalPath!=='string'||!isAbsolute(c.canonicalPath)||!Array.isArray(j.rows)||j.schema!==undefined&&j.schema!==1&&j.schema!==2)fail('BACKUP_RECORD_INVALID','journal connection');
 for(const row of j.rows)portable(row.path);
 const ops=j.schema===2?j.ops:j.rows;if(!Array.isArray(ops))fail('BACKUP_RECORD_INVALID');const paths=new Set();
 for(const op of ops){
  portable(op.path);if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(op.token||''))fail('BACKUP_RECORD_INVALID');
  const anchor=j.schema===2?op.anchor:dirname(op.path).replaceAll('\\','/');if(typeof anchor!=='string'||j.schema===2&&!['backup','mkdir','install'].includes(op.kind))fail('BACKUP_RECORD_INVALID');if(anchor&&anchor!=='.')portable(anchor);if(j.schema===2&&anchor&&!op.path.startsWith(anchor+'/'))fail('BACKUP_RECORD_INVALID');
  const base=join(c.canonicalPath,anchor==='.'?'':anchor,'.hivescope-'+op.token);if(op.backup&&op.backup!==base+'.before'||op.staged&&op.staged!==base+'.new')fail('BACKUP_RECORD_INVALID','sidecar path');for(const suffix of ['before','new','rolledback'])paths.add(base+'.'+suffix);
 }
 return [...paths];
}
async function expectedExternal(root,rows,entities){
 const connections=new Map(entities.filter(e=>e.kind==='connection').map(e=>[e.body.id,e.body])),out=[];
 for(const row of rows.filter(r=>r.kind==='file'&&/^local\/applies\/[a-f0-9]{64}\.json$/.test(r.path))){const j=await json(child(root,row.path));for(const originalPath of journalSidecars(j,connections.get(j.connectionId)))out.push({journalPath:row.path,originalPath});}return out;
}
async function externalDependencies(root,rows,entities,id){
 const out=[];let n=0;for(const dep of await expectedExternal(root,rows,entities)){await noLinks(dep.originalPath);const info=await lstat(dep.originalPath,{bigint:true}).catch(missing);if(info&&!info.isFile()&&!info.isDirectory())fail('BACKUP_PATH_INVALID');out.push({...dep,state:info?'present':'absent',...(info?{identity:identity(info),archivePath:id+'/external/'+String(++n).padStart(6,'0'),kind:info.isDirectory()?'directory':'file'}:{})});}return out;
}
export async function createBackup({dataDir,destination,signal,onBoundary}={}){
 const source=await canonicalFuture(resolveBackupDataDir({dataDir})),target=await canonicalFuture(destination||join(dirname(source),'hivescope-backups','hive-'+Date.now()+'-'+randomUUID()));disjoint(source,target);await noLinks(source);const owner=acquireDataOwnership(source);let db;
 try{
  const dbFingerprint=identity(await lstat(join(source,'hive.sqlite'),{bigint:true}));db=new DatabaseSync(join(source,'hive.sqlite'),{readOnly:true});const dataVersion=db.prepare('PRAGMA data_version').get().data_version,sourceEntities=dbEntities(db);const before=await inventory(source,{exclude:excluded,signal}),proofs=[...await quiescence(source,before,sourceEntities),...legacyQuiescence(db)];await onBoundary?.('quiescent');await mkdir(dirname(target),{recursive:true,mode:0o700});await mkdir(target,{recursive:false,mode:0o700});await mkdir(join(target,'payload'),{mode:0o700});const id=randomUUID(),entries=[],evidenceEntries=[],externalTrees=new Map();
  db.prepare('VACUUM INTO ?').run(join(target,'payload/hive.sqlite'));entries.push({path:'hive.sqlite',kind:'file',size:(await lstat(join(target,'payload/hive.sqlite'))).size,digest:await hashFile(join(target,'payload/hive.sqlite'),signal),mode:0o600});
  for(const row of before){signal?.throwIfAborted();const dest=child(join(target,'payload'),row.path);if(row.kind==='directory'){await mkdir(dest,{recursive:true});entries.push({path:row.path,kind:'directory',mode:row.mode});}else entries.push({path:row.path,...await copyFile(child(source,row.path),dest,{signal})});await onBoundary?.('copied',row.path);}
  const refs=await references(join(target,'payload'),entries),external=await externalDependencies(source,before,refs.entities,id);
  for(const dep of external.filter(d=>d.state==='present')){const dest=child(join(target,'evidence'),dep.archivePath);if(dep.kind==='file')evidenceEntries.push({path:dep.archivePath,...await copyFile(dep.originalPath,dest,{signal})});else{await mkdir(dest,{recursive:true});evidenceEntries.push({path:dep.archivePath,kind:'directory',mode:Number((await lstat(dep.originalPath)).mode)&0o777});const tree=await inventory(dep.originalPath,{signal});externalTrees.set(dep.originalPath,tree);for(const row of tree){const p=dep.archivePath+'/'+row.path;if(row.kind==='directory'){await mkdir(child(join(target,'evidence'),p));evidenceEntries.push({path:p,kind:'directory',mode:row.mode});}else evidenceEntries.push({path:p,...await copyFile(child(dep.originalPath,row.path),child(join(target,'evidence'),p),{signal})});await onBoundary?.('external_copied',p);}}if(dep.kind==='directory'&&JSON.stringify(externalTrees.get(dep.originalPath))!==JSON.stringify(await inventory(dep.originalPath,{signal})))fail('BACKUP_SOURCE_CHANGED');if(identity(await lstat(dep.originalPath,{bigint:true}))!==dep.identity)fail('BACKUP_SOURCE_CHANGED');}
  const after=await inventory(source,{exclude:excluded,signal});if(db.prepare('PRAGMA data_version').get().data_version!==dataVersion||dbFingerprint!==identity(await lstat(join(source,'hive.sqlite'),{bigint:true}))||JSON.stringify(before)!==JSON.stringify(after))fail('BACKUP_SOURCE_CHANGED');await quiescence(source,after,sourceEntities);legacyQuiescence(db);const extAfter=await externalDependencies(source,after,refs.entities,id);if(JSON.stringify(external.map(({archivePath,...r})=>r))!==JSON.stringify(extAfter.map(({archivePath,...r})=>r)))fail('BACKUP_SOURCE_CHANGED');
  for(const [path,tree] of externalTrees)if(JSON.stringify(tree)!==JSON.stringify(await inventory(path,{signal})))fail('BACKUP_SOURCE_CHANGED');
  if(existsSync(join(target,'evidence'))){const full=await inventory(join(target,'evidence'),{signal});for(const row of full.filter(r=>r.kind==='directory'))if(!evidenceEntries.some(e=>e.path===row.path))evidenceEntries.push({path:row.path,kind:'directory',mode:row.mode});}
  const manifest={schemaVersion:1,id,createdAt:Date.now(),sourceDataDir:source,exclusions:['qa/','backups/','coordinator.sqlite*','hive.sqlite WAL/SHM/journal'],quiescence:proofs,references:{blobs:refs.blobs,sessions:refs.sessions},entries:entries.sort((a,b)=>a.path.localeCompare(b.path)),evidenceEntries:evidenceEntries.sort((a,b)=>a.path.localeCompare(b.path)),external};await onBoundary?.('before_manifest');await checkTree(join(target,'payload'),entries,signal);await checkTree(join(target,'evidence'),evidenceEntries,signal);if(db.prepare('PRAGMA data_version').get().data_version!==dataVersion)fail('BACKUP_SOURCE_CHANGED');const h=await open(join(target,'manifest.pending'),'wx',0o600);try{await h.writeFile(JSON.stringify(manifest,null,2));await h.sync();}finally{await h.close();}await rename(join(target,'manifest.pending'),join(target,'manifest.json'));return {backup:target,files:entries.filter(e=>e.kind==='file').length,manifestDigest:sha(JSON.stringify(manifest))};
 }finally{db?.close();owner.close();}
}
async function checkTree(root,entries,signal,exclude=()=>false){const seen=new Set(),expected=new Map();for(const e of entries){portable(e.path);if(['coordinator.sqlite','coordinator.sqlite-journal',restoreMarker].includes(e.path)||seen.has(fold(e.path))||!['file','directory'].includes(e.kind)||e.kind==='file'&&(!validHash(e.digest)||!Number.isSafeInteger(e.size)||e.size<0)||!Number.isSafeInteger(e.mode)||e.mode<0||e.mode>0o777)fail('BACKUP_MANIFEST_INVALID');seen.add(fold(e.path));expected.set(e.path,e);}
 const actual=existsSync(root)?await inventory(root,{signal,exclude}):[];if(actual.length!==entries.length)fail('BACKUP_INTEGRITY');for(const row of actual){const e=expected.get(row.path);if(!e||e.kind!==row.kind||e.kind==='file'&&(e.size!==row.size||e.digest!==await hashFile(child(root,row.path),signal)))fail('BACKUP_INTEGRITY',row.path);}return actual;
}
export async function verifyBackup({bundle,signal}={}){
 const root=await canonicalFuture(bundle);await noLinks(root);const manifest=await json(join(root,'manifest.json'));if(manifest.schemaVersion!==1||!/^[a-f0-9-]{36}$/.test(manifest.id)||!Array.isArray(manifest.entries)||!Array.isArray(manifest.evidenceEntries)||!Array.isArray(manifest.external))fail('BACKUP_MANIFEST_INVALID');const top=await readdir(root);if(top.some(n=>!['payload','evidence','manifest.json'].includes(n))||!(await lstat(join(root,'manifest.json'))).isFile())fail('BACKUP_MANIFEST_INVALID');const rows=await checkTree(join(root,'payload'),manifest.entries,signal);await checkTree(join(root,'evidence'),manifest.evidenceEntries,signal);const refs=await references(join(root,'payload'),manifest.entries);const expected=await expectedExternal(join(root,'payload'),rows,refs.entities),externalKeys=new Set(),archives=new Set();let archiveNumber=0;if(expected.length!==manifest.external.length)fail('BACKUP_MANIFEST_INVALID');for(const e of manifest.external){const key=JSON.stringify([e.journalPath,e.originalPath]);if(externalKeys.has(key)||!expected.some(d=>d.journalPath===e.journalPath&&d.originalPath===e.originalPath))fail('BACKUP_MANIFEST_INVALID');externalKeys.add(key);portable(e.journalPath);if(!rows.some(r=>r.path===e.journalPath)||!['present','absent'].includes(e.state))fail('BACKUP_MANIFEST_INVALID');if(e.state==='present'){if(!['file','directory'].includes(e.kind)||archives.has(e.archivePath)||e.archivePath!==manifest.id+'/external/'+String(++archiveNumber).padStart(6,'0')||!manifest.evidenceEntries.some(r=>r.path===e.archivePath&&r.kind===e.kind))fail('BACKUP_MANIFEST_INVALID');portable(e.archivePath);archives.add(e.archivePath);}else if(e.archivePath!==undefined)fail('BACKUP_MANIFEST_INVALID');}return {manifest,manifestDigest:sha(JSON.stringify(manifest)),files:manifest.entries.filter(e=>e.kind==='file').length,blobs:refs.blobs,sessions:refs.sessions};
}
async function writeSynced(file,bytes,{exclusive=false,mode=0o600}={}){
 await mkdir(dirname(file),{recursive:true});const handle=await open(file,exclusive?'wx':'w',mode);
 try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
}
export async function restoreBackup({bundle,dataDir,dryRun=true,signal,onBoundary}={}){
 const source=await canonicalFuture(bundle),target=await canonicalFuture(resolveBackupDataDir({dataDir}));disjoint(source,target);
 const checked=await verifyBackup({bundle:source,signal}),existing=await readdir(target).catch(missing);
 if(existing?.length)fail('RESTORE_TARGET_NOT_EMPTY');
 if(dryRun)return {dryRun:true,dataDir:target,files:checked.files};
 await mkdir(target,{recursive:true,mode:0o700});const owner=acquireDataOwnership(target,{allowIncomplete:true});
 const expected=new Map();
 function remember(row){
  const parts=row.path.split('/');for(let n=1;n<parts.length;n++){const path=parts.slice(0,n).join('/');if(!expected.has(path))expected.set(path,{path,kind:'directory',mode:0o755});}
  expected.set(row.path,row);
 }
 async function record(path,bytes,{exclusive=true,mode=0o600}={}){
  await writeSynced(child(target,path),bytes,{exclusive,mode});remember({path,kind:'file',mode,size:Buffer.byteLength(bytes),digest:sha(bytes)});
 }
 const internal=path=>[restoreMarker,'coordinator.sqlite','coordinator.sqlite-journal','coordinator.sqlite-wal','coordinator.sqlite-shm'].includes(path);
 try{
  if((await readdir(target)).some(n=>!['coordinator.sqlite','coordinator.sqlite-journal'].includes(n)))fail('RESTORE_TARGET_NOT_EMPTY');
  await writeSynced(join(target,restoreMarker),JSON.stringify({schemaVersion:1,backupId:checked.manifest.id,startedAt:Date.now()}),{exclusive:true});await onBoundary?.('marked');
  for(const [root,rows,prefix] of [[join(source,'payload'),checked.manifest.entries,''],[join(source,'evidence'),checked.manifest.evidenceEntries,'backup-evidence/']]){
   for(const row of rows){const path=prefix+row.path,dest=child(target,path);if(row.kind==='directory')await mkdir(dest,{recursive:true});else await copyFile(child(root,row.path),dest,{signal,expected:row.digest});remember({...row,path});await onBoundary?.('installed',path);}
  }
  // Validate installed bytes before deriving any intentional journal transformations.
  await checkTree(target,[...expected.values()],signal,internal);
  const transformations=[];
  for(const row of checked.manifest.entries.filter(e=>/^local\/applies\/[a-f0-9]{64}\.json$/.test(e.path))){
   const original=await readFile(child(join(source,'payload'),row.path));if(sha(original)!==row.digest)fail('BACKUP_SOURCE_CHANGED');const j=JSON.parse(original);
   if(!['prepared','applying','needs_reconciliation'].includes(j.status))continue;
   const originalJournal='backup-evidence/'+checked.manifest.id+'/journals/'+row.path;await record(originalJournal,original);
   const originalStatus=j.status;j.status='needs_reconciliation';
   j.restoreEvidence={backupId:checked.manifest.id,originalStatus,originalDigest:row.digest,originalJournal,external:checked.manifest.external.filter(d=>d.journalPath===row.path).map(d=>({...d,...(d.archivePath?{restoredArchive:'backup-evidence/'+d.archivePath}:{})}))};
   await record(row.path,JSON.stringify(j),{exclusive:false,mode:row.mode});transformations.push({path:row.path,originalStatus,originalDigest:row.digest,status:j.status});
  }
  const finalCheck=await verifyBackup({bundle:source,signal});if(finalCheck.manifestDigest!==checked.manifestDigest)fail('BACKUP_SOURCE_CHANGED');
  const evidence='backup-evidence/'+checked.manifest.id+'/';
  await record(evidence+'manifest.json',JSON.stringify(checked.manifest,null,2));
  await record(evidence+'restore-receipt.json',JSON.stringify({schemaVersion:1,backupId:checked.manifest.id,manifestDigest:checked.manifestDigest,completedAt:Date.now(),transformations}));
  await onBoundary?.('before_complete');
  await checkTree(target,[...expected.values()],signal,internal);
  // Applying directory modes happens after child installation, while ownership is retained.
  for(const row of [...expected.values()].filter(e=>e.kind==='directory').sort((a,b)=>b.path.length-a.path.length))await chmod(child(target,row.path),row.mode);
  await unlink(join(target,restoreMarker));return {dryRun:false,dataDir:target,files:checked.files,transformations};
 }finally{owner.close();}
}

import {lstat,readdir,mkdir,rename,rmdir,chmod} from 'node:fs/promises';
import {join,dirname,relative,resolve,sep} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {artifactPath} from '../artifacts/store.mjs';
import {digest,fail} from '../core/contracts.mjs';
import {fileIdentity} from './copy.mjs';
import {ignored} from './snapshot.mjs';
const fold=value=>process.platform==='win32'?value.toLowerCase():value;
const within=(path,parent)=>fold(path).startsWith(fold(parent)+'/');
const missing=error=>{if(error.code==='ENOENT')return null;throw error;};
const conflict=path=>fail('LOCAL_WRITE_CONFLICT','The original structure changed: '+path);
const nodeKind=info=>!info?'missing':info.isSymbolicLink()?'link':info.isFile()?'file':info.isDirectory()?'directory':'special';

const parents=path=>{const parts=fold(path).split('/'),out=[];for(let n=1;n<parts.length;n++)out.push(parts.slice(0,n).join('/'));return out;};
const fileParents=files=>{const out=new Set();for(const file of files)for(const path of parents(file.path))out.add(path);return out;};
function groupRoots(roots,changes){
 const all=new Map(roots.map(root=>[fold(root.path),root])),selected=[...all.values()].filter(root=>!parents(root.path).some(path=>all.has(path))).sort((a,b)=>a.path.localeCompare(b.path));
 const owners=new Map(selected.map(root=>[fold(root.path),root]));for(const root of selected)root.rowPaths=[];
 for(const row of changes){const owner=[...parents(row.path),fold(row.path)].map(path=>owners.get(path)).find(Boolean);if(owner)owner.rowPaths.push(row.path);}
 return selected;
}
/** Public deltas remain file-only. Plan metadata in bounded path traversals, not full-tree rescans per row. */
export function structuralPlan(changes,original,effective=original){
 const final=new Map(effective.map(file=>[fold(file.path),file.path]));
 for(const row of changes){if(row.digest)final.set(fold(row.path),row.path);else final.delete(fold(row.path));}
 for(const path of final.values())if(parents(path).some(parent=>final.has(parent)))fail('INVALID_LOCAL_CHANGESET','The final file tree has conflicting parent and child paths');
 const afterDirs=fileParents([...final.values()].map(path=>({path}))),beforeDirs=new Set([...fileParents(original),...fileParents(effective)]),roots=[];
 for(const row of changes){if(!row.digest&&afterDirs.has(fold(row.path)))roots.push({path:row.path,kind:'file-to-directory'});else if(row.digest&&beforeDirs.has(fold(row.path)))roots.push({path:row.path,kind:'directory-to-file'});}
 return groupRoots(roots,changes);
}
export async function discoverStructures(c,changes,original,effective){
 const roots=structuralPlan(changes,original,effective),rootKeys=new Set(roots.map(root=>fold(root.path))),existing=new Set([...original,...effective].map(file=>fold(file.path)));
 for(const row of changes){if(!row.digest||existing.has(fold(row.path))||[...parents(row.path),fold(row.path)].some(path=>rootKeys.has(path)))continue;if((await inspect(c,row.path)).kind==='directory'){roots.push({path:row.path,kind:'directory-to-file'});rootKeys.add(fold(row.path));}}
 return groupRoots(roots,changes);
}
const indexes=new WeakMap();
function indexed(journal){
 let result=indexes.get(journal);if(result)return result;
 result={directories:new Map((journal.directories||[]).map(row=>[fold(row.path),row])),mkdirs:new Map(journal.ops.filter(op=>op.kind==='mkdir').map(op=>[fold(op.path),op])),owners:new Map()};
 for(const group of journal.groups)for(const path of group.rowPaths)result.owners.set(fold(path),group);
 indexes.set(journal,result);return result;
}
function absolute(c,path){if(path)artifactPath(path);const target=resolve(c.canonicalPath,path);if(target!==c.canonicalPath&&!target.startsWith(c.canonicalPath+sep))fail('SCOPE_DENIED');return target;}
async function inspect(c,path){
 if(path&&ignored(path,c.excludes))fail('LOCAL_LINK_CHANGED','A protected path cannot be converted');
 let target=c.canonicalPath;const parts=path?path.split('/'):[];
 for(let i=0;i<parts.length;i++){target=join(target,parts[i]);const info=await lstat(target).catch(missing);if(!info)return {path:target,kind:'missing',info:null};if(info.isSymbolicLink())fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');if(i<parts.length-1&&!info.isDirectory())fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');if(i===parts.length-1)return {path:target,kind:nodeKind(info),info};}
 const info=await lstat(target);return {path:target,kind:nodeKind(info),info};
}
async function scanTree(applier,c,path,{protectedPaths=true}={}){
 const rows=[];
 async function walk(target,sub=''){
  const info=await lstat(target),kind=nodeKind(info);
  if(!['file','directory'].includes(kind))fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');
  const originalPath=sub?path+'/'+sub:path;
  if(protectedPaths&&ignored(originalPath,c.excludes))conflict(originalPath);
  if(kind==='file'){rows.push({path:sub,kind,identity:fileIdentity(info),digest:await applier.hash(target),size:info.size});return;}
  rows.push({path:sub,kind,identity:fileIdentity(info),mode:info.mode&0o777});
  for(const entry of (await readdir(target)).sort())await walk(join(target,entry),sub?sub+'/'+entry:entry);
 }
 await walk(absolute(c,path));
 return rows;
}
function semanticTree(rows){return rows.map(({path,kind,digest:hash,mode})=>({path,kind,...(hash?{digest:hash}:{}),...(kind==='directory'?{mode}:{})}));}
async function anchorFor(c,path,group){
 let anchor=group?dirname(group.path).replaceAll('\\','/'):dirname(path).replaceAll('\\','/');
 if(anchor==='.')anchor='';
 while(anchor){const value=await inspect(c,anchor);if(value.kind==='directory')break;if(value.kind!=='missing')fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');const next=dirname(anchor).replaceAll('\\','/');anchor=next==='.'?'':next;}
 const value=await inspect(c,anchor);if(value.kind!=='directory')fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');
 return {anchor,anchorIdentity:fileIdentity(value.info)};
}
async function checkAnchor(applier,c,op){
 await applier.rootCurrent(c);const current=await inspect(c,op.anchor);
 if(current.kind!=='directory'||fileIdentity(current.info)!==op.anchorIdentity)fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');
}
function sidecar(c,op,suffix){return join(absolute(c,op.anchor),'.hivescope-'+op.token+'.'+suffix);}
async function preflight(applier,c,plans,changes,allowed){
 const groups=[],changeByPath=new Map(changes.map(row=>[fold(row.path),row]));
 for(const plan of plans){
  const root=await inspect(c,plan.path),wanted=plan.kind==='file-to-directory'?'directory':'file';
  if(!['file','directory','missing'].includes(root.kind))conflict(plan.path);
  const group={...plan,originalKind:root.kind,originalIdentity:root.info?fileIdentity(root.info):null,...await anchorFor(c,plan.path,plan)};
  if(root.kind==='missing'){group.alreadyConverted=plan.kind==='directory-to-file';}else if(root.kind===wanted){group.alreadyConverted=true;if(root.kind==='file'){const row=changeByPath.get(fold(plan.path));group.originalDigest=await applier.hash(root.path);if(group.originalDigest!==row.digest&&!allowed.get(row.path).has(group.originalDigest))conflict(plan.path);}}
  else if(root.kind==='file'){
   const row=changeByPath.get(fold(plan.path));group.originalDigest=await applier.hash(root.path);if(!allowed.get(row.path).has(group.originalDigest))conflict(plan.path);
  }else{
   group.tree=await scanTree(applier,c,plan.path);
   for(const entry of group.tree.filter(row=>row.kind==='file')){const path=plan.path+'/'+entry.path,row=changeByPath.get(fold(path));if(!row||row.digest!==null||!allowed.get(row.path).has(entry.digest))conflict(path);}
   group.treeDigest=digest(group.tree);
  }
  groups.push(group);
 }
 const rows=[],ownerByPath=new Map();for(const group of groups)for(const path of group.rowPaths)ownerByPath.set(fold(path),group);
 for(const row of changes){
  const group=ownerByPath.get(fold(row.path));let actual=null,noOp=false;
  if(group&&!group.alreadyConverted&&group.kind==='file-to-directory')actual=fold(row.path)===fold(group.path)?group.originalDigest||null:null;
  else if(group&&!group.alreadyConverted&&group.kind==='directory-to-file')actual=fold(row.path)===fold(group.path)?null:group.tree.find(entry=>fold(group.path+'/'+entry.path)===fold(row.path))?.digest||null;
  else if(group?.alreadyConverted&&group.kind==='directory-to-file'&&within(row.path,group.path)){actual=null;noOp=true;}
  else if(group?.alreadyConverted&&group.kind==='file-to-directory'&&fold(row.path)===fold(group.path)){actual=null;noOp=true;}
  else{const target=await inspect(c,row.path);if(!['missing','file'].includes(target.kind))conflict(row.path);actual=target.kind==='file'?await applier.hash(target.path):null;}
  if(!noOp&&actual!==row.digest&&!allowed.get(row.path).has(actual))conflict(row.path);
  rows.push({...row,baseDigest:actual,noOp:noOp||actual===row.digest,token:randomUUID(),phase:'pending'});
 }
 return {groups,rows};
}
async function buildOperations(applier,c,groups,rows){
 const rowByPath=new Map(rows.map(row=>[fold(row.path),row])),ownerByPath=new Map();for(const group of groups)for(const path of group.rowPaths)ownerByPath.set(fold(path),group);
 const ops=[],directories=[],planned=new Set(),addDir=async(path,group)=>{
  if(!path||path==='.')return;
  const parent=dirname(path).replaceAll('\\','/');await addDir(parent==='.'?'':parent,group);
  const key=fold(path);if(planned.has(key))return;
  const forced=group&&!group.alreadyConverted&&group.kind==='file-to-directory'&&(fold(path)===fold(group.path)||within(path,group.path));
  if(!forced){const value=await inspect(c,path);if(value.kind==='directory'){directories.push({path,identity:fileIdentity(value.info)});planned.add(key);return;}if(value.kind!=='missing')fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');}
  const op={kind:'mkdir',path,token:randomUUID(),phase:'pending',...await anchorFor(c,path,group)};ops.push(op);planned.add(key);
 };
 const backup=(row,extra={})=>({...row,...extra,kind:'backup',token:randomUUID(),phase:'pending'});
 for(const group of groups){
  if(group.alreadyConverted)continue;
  const root=rowByPath.get(fold(group.path)),op=backup(root,{...group,originalKind:group.originalKind,originalIdentity:group.originalIdentity,originalDigest:group.originalDigest,tree:group.tree});
  op.backup=sidecar(c,op,'before');if(group.originalKind!=='missing')ops.push(op);
  for(const row of group.rowPaths.map(path=>rowByPath.get(fold(path))).filter(row=>row.baseDigest))row.backup=group.originalKind==='directory'?join(op.backup,relative(absolute(c,group.path),absolute(c,row.path))):op.backup;
  if(group.kind==='file-to-directory')await addDir(group.path,group);
 }
 for(const row of rows){
  if(row.noOp)continue;
  const group=ownerByPath.get(fold(row.path));
  if(group&&!group.alreadyConverted){if(group.kind==='directory-to-file'&&within(row.path,group.path)||group.kind==='file-to-directory'&&fold(row.path)===fold(group.path))continue;}
  const convertedRoot=group&&!group.alreadyConverted&&group.kind==='directory-to-file'&&fold(row.path)===fold(group.path);
  if(!convertedRoot&&row.baseDigest){
   const info=await inspect(c,row.path);if(info.kind!=='file')conflict(row.path);
   const op=backup(row,{originalKind:'file',originalIdentity:fileIdentity(info.info),originalDigest:row.baseDigest,...await anchorFor(c,row.path,group)});op.backup=sidecar(c,op,'before');row.backup=op.backup;ops.push(op);
  }
  if(row.digest){await addDir(dirname(row.path).replaceAll('\\','/'),group);const op={kind:'install',path:row.path,digest:row.digest,size:row.size,token:row.token,phase:'pending',...await anchorFor(c,row.path,group)};op.staged=sidecar(c,op,'new');row.staged=op.staged;ops.push(op);}
 }
 return {ops,directories};
}
async function checkParents(applier,c,journal,op){
 await checkAnchor(applier,c,op);const index=indexed(journal);
 for(const path of parents(op.path)){
  const guard=index.directories.get(path),made=index.mkdirs.get(path),identity=guard?.identity||made?.createdIdentity;if(!identity)continue;
  const value=await inspect(c,guard?.path||made.path);if(value.kind!=='directory'||fileIdentity(value.info)!==identity)fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');
 }
}
async function validateOperation(applier,c,journal,op,input){await applier.current(journal);await input?.validateCurrent?.();await checkParents(applier,c,journal,op);}
async function backupProof(applier,c,op,path=op.path){
 const value=await inspect(c,path).catch(error=>{if(path!==op.path&&ignored(path,c.excludes))return null;throw error;});
 // Hidden backup paths are checked through their recorded stable anchor instead of public path grants.
 const target=path===op.path?value?.path:absolute(c,path),info=path===op.path?value?.info:await lstat(target).catch(missing);
 if(!info||nodeKind(info)!==op.originalKind||fileIdentity(info)!==op.originalIdentity)return false;
 if(op.originalKind==='file')return await applier.hash(target)===op.originalDigest;
 return digest(await scanTree(applier,c,path,{protectedPaths:path===op.path}))===digest(op.tree);
}
async function execute(applier,c,journal,file,input,op){
 await validateOperation(applier,c,journal,op,input);input.signal?.throwIfAborted();
 const target=absolute(c,op.path);op.phase='intent';await applier.record(file,journal);
 if(op.kind==='backup'){
  if(!await backupProof(applier,c,op))conflict(op.path);
  if(await lstat(op.backup).catch(missing))conflict(op.path);
  await rename(target,op.backup);
  const backupPath=relative(c.canonicalPath,op.backup).replaceAll('\\','/');
  if(!await backupProof(applier,c,op,backupPath))conflict(op.path);
 }else if(op.kind==='mkdir'){
  await mkdir(target);const created=await lstat(target);if(!created.isDirectory()||created.isSymbolicLink())fail('LOCAL_LINK_CHANGED','The local path or its parent directory was replaced. Review the original tree and backups before retrying.');op.createdIdentity=fileIdentity(created);
 }else{
  const current=await inspect(c,op.path);if(current.kind!=='missing')conflict(op.path);
  await applier.copy(op.staged,target,{blobs:applier.local.blobs,signal:input.signal,expectedDigest:op.digest,onCreate:async info=>{op.installedIdentity=fileIdentity(info);await applier.record(file,journal);}});
 }
 op.phase='applied';await applier.record(file,journal);await validateOperation(applier,c,journal,op,input);
}
async function ownsInstall(applier,c,op){
 const value=await inspect(c,op.path);if(value.kind==='missing')return {missing:true};
 if(value.kind!=='file'||!op.installedIdentity||fileIdentity(value.info)!==op.installedIdentity)return null;
 const actual=await applier.hash(value.path);if(actual===op.digest)return {actual};
 if(op.phase!=='intent'||value.info.size>op.size)return null;
 const hash=createHash('sha256');for await(const chunk of await applier.local.blobs.openStream(op.digest,{length:value.info.size}))hash.update(chunk);
 return hash.digest('hex')===actual?{actual}:null;
}
async function restoreDirectory(applier,c,journal,file,op){
 let target=await inspect(c,op.path);
 op.restoredDirectories||={};op.restoredFiles||={};
 const guardRestore=async path=>{
  await checkParents(applier,c,journal,op);
  for(const [sub,identity] of Object.entries(op.restoredDirectories)){const parent=sub?op.path+'/'+sub:op.path;if(fold(path)!==fold(parent)&&!within(path,parent))continue;const value=await inspect(c,parent);if(value.kind!=='directory'||fileIdentity(value.info)!==identity)conflict(parent);}
 };
 for(const entry of op.tree.filter(entry=>entry.kind==='directory').sort((a,b)=>a.path.split('/').length-b.path.split('/').length)){
  const path=entry.path?op.path+'/'+entry.path:op.path;await guardRestore(path);target=await inspect(c,path);
  if(target.kind==='directory'&&op.restoredDirectories[entry.path]===fileIdentity(target.info))continue;
  if(target.kind!=='missing')conflict(path);
  await mkdir(absolute(c,path),{mode:(entry.mode??0o777)|0o700});op.restoredDirectories[entry.path]=fileIdentity(await lstat(absolute(c,path)));await applier.record(file,journal);
 }
 for(const entry of op.tree.filter(entry=>entry.kind==='file')){
  const path=op.path+'/'+entry.path;await guardRestore(path);const current=await inspect(c,path),owned=op.restoredFiles[entry.path];
  if(current.kind==='file'&&owned===fileIdentity(current.info)&&await applier.hash(current.path)===entry.digest)continue;
  if(current.kind!=='missing')conflict(path);
  await applier.copy(join(op.backup,entry.path),absolute(c,path),{blobs:applier.local.blobs,recovery:true,expectedDigest:entry.digest,onCreate:async info=>{op.restoredFiles[entry.path]=fileIdentity(info);await applier.record(file,journal);}});
 }
 for(const entry of op.tree.filter(entry=>entry.kind==='directory').reverse()){const path=entry.path?op.path+'/'+entry.path:op.path;await guardRestore(path);await chmod(absolute(c,path),entry.mode??0o777);await guardRestore(path);}
 if(digest(semanticTree(await scanTree(applier,c,op.path)))!==digest(semanticTree(op.tree)))conflict(op.path);
}
export async function rollbackStructural(applier,c,journal,file){
 let uncertain=false;
 for(const op of [...journal.ops].reverse()){
  if(op.phase==='rolled_back'||op.phase==='pending')continue;
  try{
   await checkParents(applier,c,journal,op);
   if(op.kind==='install'){
    const owned=await ownsInstall(applier,c,op);if(!owned)conflict(op.path);
    if(!owned.missing){const displaced=sidecar(c,op,'rolledback');if(await lstat(displaced).catch(missing))conflict(op.path);await rename(absolute(c,op.path),displaced);if(fileIdentity(await lstat(displaced))!==op.installedIdentity||await applier.hash(displaced)!==owned.actual)conflict(op.path);}
   }else if(op.kind==='mkdir'){
    const value=await inspect(c,op.path);if(value.kind!=='missing'){if(value.kind!=='directory'||!op.createdIdentity||fileIdentity(value.info)!==op.createdIdentity)conflict(op.path);await rmdir(value.path);}
   }else{
    const backupPath=relative(c.canonicalPath,op.backup).replaceAll('\\','/'),saved=await lstat(op.backup).catch(missing);
    if(!saved){if(op.phase!=='pending'&&!await backupProof(applier,c,op))conflict(op.path);}
    else{
     if(!await backupProof(applier,c,op,backupPath))conflict(op.path);
     if(op.originalKind==='directory')await restoreDirectory(applier,c,journal,file,op);
     else{const value=await inspect(c,op.path);if(value.kind==='file'&&op.restoredIdentity===fileIdentity(value.info)&&await applier.hash(value.path)===op.originalDigest){}else{if(value.kind!=='missing')conflict(op.path);await applier.copy(op.backup,absolute(c,op.path),{blobs:applier.local.blobs,recovery:true,expectedDigest:op.originalDigest,onCreate:async info=>{op.restoredIdentity=fileIdentity(info);await applier.record(file,journal);}});}}
    }
   }
   op.phase='rolled_back';await applier.record(file,journal);
  }catch(error){uncertain=true;op.rollbackError=error.code||'LOCAL_ROLLBACK_FAILED';await applier.record(file,journal);}
 }
 journal.status=uncertain?'needs_reconciliation':'rolled_back';journal.result={id:journal.id,status:journal.status,changes:journal.rows.map(({path,action})=>({path,action}))};await applier.record(file,journal);
}
export async function performStructural(applier,{input,c,plans,changes,allowed,file,requestDigest}){
 for(const row of changes)if(ignored(row.path,c.excludes))fail('SCOPE_DENIED','Excluded paths cannot be written back');
 const {conversationId,connectionId,ref,clientId,signal}=input,{groups,rows}=await preflight(applier,c,plans,changes,allowed),{ops,directories}=await buildOperations(applier,c,groups,rows);
 const journal={schema:2,id:digest([conversationId,clientId]),conversationId,connectionId,ref,requestDigest,status:'prepared',createdAt:Date.now(),rows,groups,ops,directories};
 for(const row of rows)if(row.digest)await applier.local.blobs.verify(row.digest,{signal});
 await applier.record(file,journal);
 try{
  for(const op of ops.filter(op=>op.kind==='install')){await validateOperation(applier,c,journal,op,input);await applier.local.blobs.copyToFile(op.digest,op.staged,{signal});}
  journal.status='applying';await applier.record(file,journal);
  for(const op of ops)await execute(applier,c,journal,file,input,op);
  await applier.current(journal);await input.validateCurrent?.();if(!await finalStructureProven(applier,c,journal))conflict('final transaction proof');journal.status='applied';journal.result={id:journal.id,status:'applied',changes:rows.map(({path,action})=>({path,action})),backupCount:rows.filter(row=>row.baseDigest&&!row.noOp).length,noOpCount:rows.filter(row=>row.noOp).length};await applier.record(file,journal);
  await applier.local.refresh(conversationId,{connectionId,clientId:'apply-refresh-'+journal.id});applier.emit(journal);return journal.result;
 }catch(error){
  if(journal.status==='applied'){applier.emit(journal);return {...journal.result,refreshError:error.code||'LOCAL_REFRESH_FAILED'};}
  await rollbackStructural(applier,c,journal,file);applier.emit(journal);if(journal.status==='needs_reconciliation')fail('LOCAL_APPLY_RECONCILE_REQUIRED','The original tree and backups were retained for reconciliation');throw error;
 }
}
function validateStructuralJournal(c,journal){
 if(!Array.isArray(journal.ops)||!Array.isArray(journal.rows)||!Array.isArray(journal.groups)||!journal.ops.every(op=>['backup','mkdir','install'].includes(op.kind)))fail('LOCAL_RECOVERY_RECORD_INVALID');
 for(const row of journal.rows)artifactPath(row.path);
 for(const op of journal.ops){
  artifactPath(op.path);if(op.anchor)artifactPath(op.anchor);absolute(c,op.path);absolute(c,op.anchor);
  if(op.anchor&&!(within(op.path,op.anchor)))fail('LOCAL_RECOVERY_RECORD_INVALID');
  if(!/^[a-f0-9-]{36}$/.test(op.token)||typeof op.anchorIdentity!=='string')fail('LOCAL_RECOVERY_RECORD_INVALID');
  if(op.kind==='backup'&&op.backup!==sidecar(c,op,'before')||op.kind==='install'&&(op.staged!==sidecar(c,op,'new')||!/^[a-f0-9]{64}$/.test(op.digest)))fail('LOCAL_RECOVERY_RECORD_INVALID');
  for(const row of op.tree||[]){if(row.path)artifactPath(row.path);if(!['file','directory'].includes(row.kind)||row.kind==='file'&&!/^[a-f0-9]{64}$/.test(row.digest))fail('LOCAL_RECOVERY_RECORD_INVALID');}
 }
 for(const group of journal.groups){artifactPath(group.path);if(!['file-to-directory','directory-to-file'].includes(group.kind))fail('LOCAL_RECOVERY_RECORD_INVALID');}
 for(const guard of journal.directories||[])artifactPath(guard.path);
}
async function finalStructureProven(applier,c,journal){
 try{
  validateStructuralJournal(c,journal);
  for(const op of journal.ops){
   if(op.phase!=='applied')return false;
   await checkParents(applier,c,journal,op);
   if(op.kind==='backup'){if(!await backupProof(applier,c,op,relative(c.canonicalPath,op.backup).replaceAll('\\','/')))return false;}
   else{const value=await inspect(c,op.path);if(op.kind==='mkdir'){if(value.kind!=='directory'||!op.createdIdentity||fileIdentity(value.info)!==op.createdIdentity)return false;}else if(value.kind!=='file'||!op.installedIdentity||fileIdentity(value.info)!==op.installedIdentity||await applier.hash(value.path)!==op.digest)return false;}
  }
  for(const group of journal.groups){
   const current=await inspect(c,group.path),expected=group.kind==='file-to-directory'?'directory':'file';if(current.kind!==expected)return false;
   if(group.alreadyConverted&&group.originalKind==='directory'&&fileIdentity(current.info)!==group.originalIdentity)return false;
  }
  for(const row of journal.rows){
   const group=indexed(journal).owners.get(fold(row.path)),virtual=group&&!row.digest&&(group.kind==='file-to-directory'&&fold(group.path)===fold(row.path)||group.kind==='directory-to-file'&&within(row.path,group.path));
   if(virtual)continue;
   const value=await inspect(c,row.path);
   if(row.digest){if(value.kind!=='file'||await applier.hash(value.path)!==row.digest)return false;}else if(value.kind!=='missing')return false;
  }
  return true;
 }catch{return false;}
}
function appliedResult(journal,recovered=false){return {id:journal.id,status:'applied',changes:journal.rows.map(({path,action})=>({path,action})),backupCount:journal.rows.filter(row=>row.baseDigest&&!row.noOp).length,noOpCount:journal.rows.filter(row=>row.noOp).length,...(recovered?{recovered:true}:{})};}
export async function recoverStructural(applier,c,journal,file){
 validateStructuralJournal(c,journal);
 if(journal.status==='applying'&&await finalStructureProven(applier,c,journal)){journal.status='applied';journal.result=appliedResult(journal,true);await applier.record(file,journal);await applier.local.refresh(journal.conversationId,{connectionId:journal.connectionId,clientId:'recover-refresh-'+journal.id});}
 else await rollbackStructural(applier,c,journal,file);
}

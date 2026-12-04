import {open,lstat,mkdir,rename,unlink,realpath,readdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {resolveScopedPath,scopeError} from '../tools/scope.mjs';
import {fingerprint} from '../artifacts/store.mjs';
import {FilePolicy} from './policy.mjs';
import {FileTransfers} from './transfers.mjs';
const bad=message=>scopeError('INVALID_TOOL_INPUT',message);
async function physicalPart(grant,path){
 const resolved=await resolveScopedPath(grant,path,'read'),parts=path.replaceAll('\\','/').split('/'),namespace=parts.shift();let raw=namespace==='candidate'?grant.writeRoot:grant.readRoots[namespace];
 for(const piece of parts){raw=join(raw,piece);if((await lstat(raw)).isSymbolicLink())throw scopeError('OUT_OF_SCOPE','Links are not copy sources');}
 const before=await lstat(resolved);if(!before.isFile())throw bad('A regular source file is required');
 return {size:before.size,open:({offset,length,signal})=>Readable.from((async function*(){const handle=await open(resolved,'r');try{if(fingerprint(await handle.stat())!==fingerprint(before))throw scopeError('FILE_CHANGED','Source changed');let cursor=offset,end=offset+length;while(cursor<end){signal?.throwIfAborted();const buffer=Buffer.allocUnsafe(Math.min(65536,end-cursor)),{bytesRead}=await handle.read(buffer,0,buffer.length,cursor);if(!bytesRead)throw scopeError('FILE_CHANGED','Source shortened');cursor+=bytesRead;yield buffer.subarray(0,bytesRead);}if(fingerprint(await handle.stat())!==fingerprint(before)||fingerprint(await lstat(resolved))!==fingerprint(before))throw scopeError('FILE_CHANGED','Source changed');}finally{await handle.close();}})())};
}
export async function writeCandidateFile(grant,args,{signal}={}){
 const hasText=Object.hasOwn(args,'content'),hasParts=Object.hasOwn(args,'sourceParts');if(hasText===hasParts)throw bad('Choose content or sourceParts');
 if(hasText&&(typeof args.content!=='string'||Buffer.byteLength(args.content)>524288))throw bad('File content must be text up to 512 KiB');
 if(hasParts&&(!Array.isArray(args.sourceParts)||!args.sourceParts.length||args.sourceParts.length>64))throw bad('sourceParts needs 1 to 64 ranges');
 let path=await resolveScopedPath(grant,args.path,'write');const targetRoot=args.path.split('/')[0]==='candidate'?grant.writeRoot:grant.writeRoots?.[args.path.split('/')[0]],info=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});if(path===await realpath(targetRoot)||info?.isDirectory())throw scopeError('INVALID_FILE_TARGET','A file target is required');
 const sources=[];let size=0;
 if(hasText){const bytes=Buffer.from(args.content);size=bytes.length;sources.push({open:()=>Readable.from([bytes])});}
 else for(const part of args.sourceParts){if(!part||typeof part!=='object'||Array.isArray(part)||Object.keys(part).some(k=>!['path','offset','length'].includes(k)))throw bad('Invalid source range');const descriptor=await grant.openVirtualFile?.(part.path,{signal})||await physicalPart(grant,part.path);const offset=part.offset??0,length=part.length??descriptor.size-offset;if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0||offset>descriptor.size||length>descriptor.size-offset)throw bad('Source range is outside its file');size+=length;if(!Number.isSafeInteger(size))throw bad('Combined file is too large');sources.push({open:options=>descriptor.open({...options,offset,length})});}
 const policy=grant.filePolicy||new FilePolicy(grant.writeRoot),transfers=grant.fileTransfers||new FileTransfers({dataDir:grant.writeRoot,policy});if(policy.policy.maxArtifactFileBytes!==null&&size>policy.policy.maxArtifactFileBytes)throw scopeError('ARTIFACT_LIMIT','Output exceeds configured file limit');
 const lease=await transfers.begin({bytes:size,signal}),hash=createHash('sha256');let handle;const staging=join(dirname(grant.writeRoot),'.candidate-staging'),temp=join(staging,'write_'+randomUUID()+'.tmp');
 try{await mkdir(staging,{recursive:true});await mkdir(dirname(path),{recursive:true});path=await resolveScopedPath(grant,args.path,'write');handle=await open(temp,'wx');for(const source of sources){const input=await source.open({signal:lease.signal}),abort=()=>input.destroy?.(lease.signal.reason);lease.signal.addEventListener('abort',abort,{once:true});try{lease.signal.throwIfAborted();for await(const chunk of input){lease.signal.throwIfAborted();await handle.writeFile(chunk);hash.update(chunk);lease.progress(chunk.length);}}finally{lease.signal.removeEventListener('abort',abort);input.destroy?.();}}await handle.sync();await handle.close();handle=null;lease.signal.throwIfAborted();if(grant.assertCurrent)await grant.assertCurrent();await resolveScopedPath(grant,args.path,'write');await rename(temp,path);return {path:args.path,bytes:size,sha256:hash.digest('hex')};}
 finally{await handle?.close();await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});lease.release();}
}

export async function recoverFileStaging(dataDir){
 for(const root of [join(dataDir,'core/workspaces'),join(dataDir,'conversations/workspaces')]){
  const attempts=await readdir(root,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  for(const attempt of attempts){if(!attempt.isDirectory()||attempt.isSymbolicLink())continue;const staging=join(root,attempt.name,'.candidate-staging'),info=await lstat(staging).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!info?.isDirectory()||info.isSymbolicLink())continue;
   for(const entry of await readdir(staging,{withFileTypes:true}))if(entry.isFile()&&/^write_[a-f0-9-]+\.tmp$/.test(entry.name))await unlink(join(staging,entry.name));
  }
 }
}

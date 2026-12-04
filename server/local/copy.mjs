import {open,lstat,chmod} from 'node:fs/promises';
import {dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {fingerprint} from '../artifacts/store.mjs';
import {fail} from '../core/contracts.mjs';
export const fileIdentity=s=>[String(s.dev),String(s.ino),s.birthtimeMs].join(':');
export async function copyExclusive(source,target,{blobs,signal,onCreate,recovery=false,expectedDigest}={}){
 const before=await lstat(source);if(!before.isFile()||before.isSymbolicLink())fail('LOCAL_LINK_CHANGED');
 const lease=await blobs.transfers.begin({bytes:before.size,storageRoot:dirname(target),signal,recovery});let input,output,stream;const abort=()=>stream?.destroy(lease.signal.reason);
 try{input=await open(source,'r');if(fingerprint(await input.stat())!==fingerprint(before))fail('LOCAL_FILE_CHANGED');output=await open(target,'wx',before.mode&0o777);await onCreate?.(await output.stat());stream=input.createReadStream({autoClose:false});lease.signal.addEventListener('abort',abort,{once:true});const sha=createHash('sha256');for await(const chunk of stream){lease.signal.throwIfAborted();await output.writeFile(chunk);sha.update(chunk);lease.progress(chunk.length);}const hash=sha.digest('hex');if(expectedDigest&&expectedDigest!==hash||fingerprint(await input.stat())!==fingerprint(before)||fingerprint(await lstat(source))!==fingerprint(before))fail('LOCAL_FILE_CHANGED');await output.sync();return {digest:hash,size:before.size,identity:fileIdentity(await output.stat())};}
 finally{lease.signal.removeEventListener('abort',abort);stream?.destroy();await input?.close();await output?.close();lease.release();}
}

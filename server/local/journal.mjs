import {writeFileSync,openSync,closeSync,fsyncSync,renameSync,unlinkSync} from 'node:fs';
import {mkdir,open,rename,unlink} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
export async function saveJournal(file,value){
 await mkdir(dirname(file),{recursive:true});const temp=join(dirname(file),'.j-'+randomUUID()+'.tmp'),handle=await open(temp,'wx');
 try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
 try{for(let attempt=0;;attempt++){try{await rename(temp,file);break;}catch(error){if(!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt===6)throw error;await delay(25*(attempt+1));}}}
 finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}

/** Admission metadata is written in the same synchronous critical section as InputJournal.claim. */
export function saveJournalSync(file,value){
 const temp=file+'.'+randomUUID()+'.tmp';
 try{writeFileSync(temp,JSON.stringify(value),{flag:'wx'});const handle=openSync(temp,'r+');try{fsyncSync(handle);}finally{closeSync(handle);}renameSync(temp,file);}
 finally{try{unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw error;}}
}

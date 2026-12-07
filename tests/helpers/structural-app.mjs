import {mkdir,writeFile,unlink,rmdir,lstat,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {conversationApp} from './conversation-app.mjs';
export async function structuralApp(t,kind){
 const f=await conversationApp(t),conversationId=(await f.create()).conversation.id,root=join(f.dataDir,'structural-original');await mkdir(root);
 if(kind==='file')await writeFile(join(root,'entry'),'original-file');else{await mkdir(join(root,'entry','nested'),{recursive:true});await mkdir(join(root,'entry','empty'));await writeFile(join(root,'entry','a.txt'),'original-a');await writeFile(join(root,'entry','nested','b.txt'),'original-b');}
 const originalModes={};if(kind==='directory'){for(const [path,mode] of [['entry',0o700],['entry/nested',0o750],['entry/empty',0o710]]){await chmod(join(root,path),mode);originalModes[path]=(await lstat(join(root,path))).mode&0o777;}}
 await writeFile(join(root,'untouched.txt'),'unrelated');const connection=await f.service.local.connect(conversationId,{clientId:'structural-connect',path:root,mode:'write'}),ref=connection.manifestRef,w=await f.service.local.activate({conversationId,ref,activationId:'structural-activation'});
 if(kind==='file'){await unlink(join(w.root,'entry'));await mkdir(join(w.root,'entry'));await writeFile(join(w.root,'entry','child.txt'),'new-child');}
 else{await unlink(join(w.root,'entry','a.txt'));await unlink(join(w.root,'entry','nested','b.txt'));await rmdir(join(w.root,'entry','nested'));await rmdir(join(w.root,'entry'));await writeFile(join(w.root,'entry'),'new-file');}
 const changes=await f.service.local.activations.changes(w),apply=clientId=>f.service.local.applyChanges({conversationId,connectionId:connection.id,ref,changes,clientId});
 return {...f,conversationId,root,connection,ref,w,changes,apply,originalModes};
}

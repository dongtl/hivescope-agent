import {structuralApp} from '../helpers/structural-app.mjs';
import {digest} from '../../server/core/contracts.mjs';
import {join} from 'node:path';
const [kind,boundary]=process.argv.slice(2),f=await structuralApp({after(){}},kind),clientId='structural-crash';
const seed={dataDir:f.dataDir,root:f.root,conversationId:f.conversationId,connectionId:f.connection.id,journal:join(f.service.local.applier.root,digest([f.conversationId,clientId])+'.json')};
await new Promise((resolve,reject)=>process.send(seed,error=>error?reject(error):resolve()));
const record=f.service.local.applier.record.bind(f.service.local.applier);
f.service.local.applier.record=async(file,journal)=>{await record(file,journal);if(journal.schema===2&&journal.status==='applying'&&journal.ops.some(op=>op.kind===boundary&&op.phase==='applied'))process.exit(86);};
await f.apply(clientId);throw Error('Crash boundary was not reached');

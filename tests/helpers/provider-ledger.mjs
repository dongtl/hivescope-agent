import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const failure=code=>Object.assign(Error(code),{code});
/** Durable admission, committed before network forwarding. Separate from the product database and credentials. */
export class ProviderLedger{
 constructor(file,limit){
  if(!Number.isSafeInteger(limit)||limit<1)throw failure('INVALID_MODEL_BUDGET');
  const existed=existsSync(file);this.db=new DatabaseSync(file);
  try{
   this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
   if(existed&&!this.db.prepare("SELECT name FROM sqlite_master WHERE name='provider_ledger'").get())throw failure('MODEL_LEDGER_CORRUPT');
   if(!existed)this.db.exec('CREATE TABLE provider_ledger(id TEXT PRIMARY KEY,ordinal INTEGER UNIQUE NOT NULL,body TEXT NOT NULL,status INTEGER,finishedAt INTEGER); CREATE TABLE provider_budget(maxRequests INTEGER NOT NULL); INSERT INTO provider_budget VALUES('+limit+');');
   const saved=this.db.prepare('SELECT maxRequests FROM provider_budget').get()?.maxRequests;if(!Number.isSafeInteger(saved)||saved<1)throw failure('MODEL_LEDGER_CORRUPT');this.limit=Math.min(limit,saved);this.requests();
  }catch(error){this.db.close();throw error;}
 }
 admit(record){
  this.db.exec('BEGIN IMMEDIATE');
  try{const n=this.db.prepare('SELECT COUNT(*) AS n FROM provider_ledger').get().n;if(n>=this.limit)throw failure('MODEL_BUDGET_EXHAUSTED');const id=randomUUID(),safe={id,index:n+1,model:record.model,toolNames:record.toolNames,inputDigest:record.inputDigest,startedAt:record.startedAt};this.db.prepare('INSERT INTO provider_ledger VALUES(?,?,?,NULL,NULL)').run(id,n+1,JSON.stringify(safe));this.db.exec('COMMIT');return {id,index:n+1};}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 settle(id,record){this.db.prepare('UPDATE provider_ledger SET status=?,finishedAt=? WHERE id=?').run(record.status??null,record.finishedAt??Date.now(),id);}
 requests(){return this.db.prepare('SELECT body,status,finishedAt FROM provider_ledger ORDER BY ordinal').all().map(r=>({...JSON.parse(r.body),status:r.status,finishedAt:r.finishedAt}));}
 extensions(){this.db.exec('CREATE TABLE IF NOT EXISTS provider_budget_changes(commandId TEXT PRIMARY KEY,body TEXT NOT NULL,admissions INTEGER NOT NULL,changedAt INTEGER NOT NULL)');return this.db.prepare('SELECT body,admissions,changedAt FROM provider_budget_changes ORDER BY changedAt').all().map(r=>({...JSON.parse(r.body),admissions:r.admissions,changedAt:r.changedAt}));}
 extend(request){
  if(!request||typeof request.commandId!=='string'||!request.commandId||!Number.isSafeInteger(request.expectedLimit)||!Number.isSafeInteger(request.maxRequests)||request.maxRequests<=request.expectedLimit||typeof request.reason!=='string'||!request.reason.trim())throw failure('INVALID_MODEL_BUDGET');
  this.extensions();const body=JSON.stringify({commandId:request.commandId,expectedLimit:request.expectedLimit,maxRequests:request.maxRequests,reason:request.reason});this.db.exec('BEGIN IMMEDIATE');
  try{const prior=this.db.prepare('SELECT body FROM provider_budget_changes WHERE commandId=?').get(request.commandId);if(prior){if(prior.body!==body)throw failure('IDEMPOTENCY_CONFLICT');this.limit=request.maxRequests;this.db.exec('COMMIT');return;}
   const current=this.db.prepare('SELECT maxRequests FROM provider_budget').get().maxRequests;if(current!==request.expectedLimit)throw failure('MODEL_BUDGET_CONFLICT');const n=this.db.prepare('SELECT COUNT(*) AS n FROM provider_ledger').get().n;
   this.db.prepare('UPDATE provider_budget SET maxRequests=?').run(request.maxRequests);this.db.prepare('INSERT INTO provider_budget_changes VALUES(?,?,?,?)').run(request.commandId,body,n,Date.now());this.db.exec('COMMIT');this.limit=request.maxRequests;
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
}

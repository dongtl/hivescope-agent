import {digest,fail,stream} from '../core/contracts.mjs';
import {clientIdentity} from '../conversations/persistence.mjs';
import {chatNeeded} from '../core/team-chat.mjs';

const kinds=new Set(['conversation','execution','run','project']);
export class WorkspaceRecords {
  constructor(coordinator) {
    this.coordinator=coordinator;this.db=coordinator.store.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS workspace_entries(kind TEXT NOT NULL,id TEXT NOT NULL,title TEXT,deletedAt INTEGER,deletionId TEXT,PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS workspace_commands(clientId TEXT PRIMARY KEY,digest TEXT NOT NULL,result TEXT NOT NULL);`);
    if(!this.db.prepare('PRAGMA table_info(workspace_entries)').all().some(c=>c.name==='deletionId'))this.db.exec('ALTER TABLE workspace_entries ADD COLUMN deletionId TEXT');
    this.db.exec("UPDATE workspace_entries SET deletionId='legacy-'||hex(randomblob(16)) WHERE deletedAt IS NOT NULL AND deletionId IS NULL");
    this.entryQuery=this.db.prepare('SELECT title,deletedAt,deletionId FROM workspace_entries WHERE kind=? AND id=?');
    this.receiptQuery=this.db.prepare('SELECT digest,result FROM workspace_commands WHERE clientId=?');
  }
  entry(kind,id) {return this.entryQuery.get(kind,id);}
  version(){return this.db.prepare('SELECT COALESCE(MAX(rowid),0) AS version FROM workspace_commands').get().version;}
  title(kind,id,fallback) {return this.entry(kind,id)?.title??fallback;}
  isDeleted(kind,id) {
    if(this.entry(kind,id)?.deletedAt)return true;
    const projects=this.coordinator.projects;if(projects&&kind!=='project'){const projectId=projects.projectFor(kind,id);if(projectId&&projects.raw(projectId)?.deletedAt)return true;}
    if(kind==='execution'){const execution=this.coordinator.core.repository.entity(stream('execution',id),'execution',id);return !!execution&&!!this.entry('conversation',execution.conversationId)?.deletedAt;}
    return false;
  }
  assertVisible(kind,id) {if(this.isDeleted(kind,id))fail('RECORD_NOT_FOUND','这项内容已移到回收站，可恢复后再查看。');}
  original(kind,id) {
    if(!kinds.has(kind)||typeof id!=='string')fail('INVALID_COMMAND','记录类型无效');
    let value;
    if(kind==='project')value=this.coordinator.projects?.raw(id);
    else if(kind==='run')value=this.coordinator.legacy.runs.get(id);
    else value=this.coordinator.core.repository.entity(stream(kind,id),kind,id);
    if(!value)fail('RECORD_NOT_FOUND','记录不存在');return value;
  }
  assertExecutionQuiet(id) {
    const runtime=this.coordinator.core,s=runtime.read(id);
    if(!['completed','cancelled','failed','paused','needs_attention'].includes(s.execution.status))fail('RECORD_BUSY','这项工作仍在运行，请先暂停或停止工作，再删除记录。');
    if(chatNeeded(s).length||s.tasks.some(t=>t.purpose==='team_chat'&&t.status==='ready'))fail('RECORD_BUSY','组内还有待回复的消息，请等待回复完成，或先暂停这项沟通并等待结算。');
    if(s.controls.some(c=>c.state!=='settled')||s.toolReceipts.some(r=>['started','unknown'].includes(r.state))||s.tasks.some(t=>['running','queued','quiescing','unknown'].includes(t.status)||runtime.executor?.hasActive(id,t.id)||runtime.executor?.hasQuarantined(id,t.id)))fail('RECORD_BUSY','这项工作尚有在途操作或待核实的结果，请等操作结算后再删除。');
  }
  assertQuiet(kind,id,value) {
    if(kind==='execution')return this.assertExecutionQuiet(id);
    if(kind==='run'){
      const swarm=this.coordinator.legacy,counts=swarm.models.counts(id);
      if(!['completed','failed','paused'].includes(value.status)||[...swarm.workers.keys()].some(key=>key.startsWith(id))||swarm.hasStopping(id)||swarm.chat.chains.has(id)||counts.active||counts.queued)fail('RECORD_BUSY','这项工作仍在执行或等待进程退出，请先暂停并等待在途工作停止，再删除记录。');
      return;
    }
    const service=this.coordinator.conversations,state=service.persistence.load(id);
    if([...service.local.operations.keys()].some(key=>key.startsWith(id+':'))||[...service.local.applier.unresolved.values()].some(j=>j.conversationId===id))fail('RECORD_BUSY','Local writes or uncertain writeback journals still need settlement');
    if(service.active.has(id)||service.tails.has(id)||service.quarantined.has(id)||state.messages.some(m=>['running','queued','unknown'].includes(m.status))||state.uploads.some(u=>u.state==='uploading')||state.toolReceipts.some(r=>['started','unknown'].includes(r.receipt.state)))fail('RECORD_BUSY','对话正在回答、上传或核实操作，请先停止并等待处理完成，再删除。');
    for(const executionId of value.executionIds)this.assertExecutionQuiet(executionId);
  }
  manage(kind,id,action,input) {
    clientIdentity(input.clientId);if(kind==='project')return this.coordinator.projects.lifecycle.manage(id,action,input);if(!['rename','delete','restore'].includes(action))fail('INVALID_COMMAND');
    let title;
    if(action==='rename'){
      if(kind!=='conversation'||typeof input.title!=='string')fail('INVALID_COMMAND','只能修改对话标题');
      title=input.title.replace(/\s+/gu,' ').trim();
      if(!title||[...title].length>80||/[\x00-\x1f\x7f]/.test(title))fail('INVALID_COMMAND','标题需要1–80个字符');
    }
    if(action==='restore'&&(typeof input.deletionId!=='string'||!input.deletionId))fail('INVALID_COMMAND','请刷新回收站后重试恢复');
    const requestDigest=digest({kind,id,action,...(title!==undefined?{title}:{}),...(action==='restore'?{deletionId:input.deletionId}:{})});
    const prior=this.receiptQuery.get(input.clientId);
    if(prior){if(prior.digest!==requestDigest)fail('IDEMPOTENCY_CONFLICT','同一操作编号不能用于另一项修改');return JSON.parse(prior.result);}
    const value=this.original(kind,id),before=this.entry(kind,id);
    if(action==='restore'&&(!before?.deletedAt||before.deletionId!==input.deletionId))fail('RECORD_CHANGED','这条回收站记录已经变化，请刷新后再操作。');
    if(action!=='restore')this.assertVisible(kind,id);
    if(action==='delete'){this.assertQuiet(kind,id,value);this.coordinator.projects?.lifecycle.assertSourceQuiet(kind,id);}
    const parentProjectId=this.coordinator.projects?.projectFor(kind,id);if(action==='restore'&&parentProjectId&&this.coordinator.projects.raw(parentProjectId)?.deletedAt)fail('PARENT_DELETED','Restore the parent project before restoring this record');
    if(action==='restore'&&kind==='execution'&&this.isDeleted('conversation',value.conversationId))fail('PARENT_DELETED','请先从回收站恢复所属对话，再恢复这项工作。');
    const deletedAt=action==='delete'?Date.now():action==='restore'?null:before?.deletedAt??null;
    const deletionId=action==='delete'?input.clientId:action==='restore'?null:before?.deletionId??null;
    const result={kind,id,title:title??before?.title??(kind==='execution'?value.goal:value.title??value.name),deletedAt,deletionId};
    const transaction=()=>{
      this.db.prepare('INSERT INTO workspace_entries(kind,id,title,deletedAt,deletionId) VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET title=excluded.title,deletedAt=excluded.deletedAt,deletionId=excluded.deletionId').run(kind,id,title??before?.title??null,deletedAt,deletionId);
      this.db.prepare('INSERT INTO workspace_commands VALUES(?,?,?)').run(input.clientId,requestDigest,JSON.stringify(result));return result;
    };
    const projects=this.coordinator.projects;if(projects&&projects.projectFor(kind,id))return projects.lifecycle.sourceMutation(kind,id,action,input,transaction,result);return this.coordinator.store.batch(transaction);
  }
  trash() {
    const rows=this.db.prepare('SELECT kind,id,title,deletedAt,deletionId FROM workspace_entries WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC').all();
    for(const p of this.coordinator.projects?.repository.list('project')||[])if(p.deletedAt)rows.push({kind:'project',id:p.id,title:p.title,deletedAt:p.deletedAt,deletionId:p.deletionId});
    return rows.sort((a,b)=>b.deletedAt-a.deletedAt).map(row=>{
      const value=this.original(row.kind,row.id);
      const projectId=this.coordinator.projects?.projectFor(row.kind,row.id),projectDeleted=projectId&&this.coordinator.projects.raw(projectId)?.deletedAt;return {...row,title:row.title??(row.kind==='execution'?value.goal:value.title??value.name),...(row.kind==='execution'?{conversationId:value.conversationId,parentDeleted:this.isDeleted('conversation',value.conversationId)}:{}),...(projectDeleted?{parentDeleted:true,parentKind:'project'}:{})};
    });
  }
}

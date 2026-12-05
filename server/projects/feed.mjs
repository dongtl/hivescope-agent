import { publicEvent } from '../core/public.mjs';
import { fail } from '../core/contracts.mjs';

export function feedPagination(after=0,limit=100) {
  if(!/^\d+$/.test(String(after))||!/^\d+$/.test(String(limit)))fail('INVALID_COMMAND','Invalid activity cursor');
  after=Number(after);limit=Number(limit);
  if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>2000)fail('INVALID_COMMAND','Invalid activity page');
  return {after,limit};
}
export class ProjectFeed {
  constructor(projects){this.projects=projects;this.db=projects.db;}
  head(projectId){return this.db.prepare('SELECT COALESCE(MAX(feedSeq),0) AS head FROM project_feed WHERE projectId=?').get(projectId).head;}
  index(events,{imported=false}={}) {
    const insert=this.db.prepare('INSERT OR IGNORE INTO project_feed(projectId,originStreamId,originSeq,conversationId,executionId,body) VALUES(?,?,?,?,?,?)');
    for(const source of events){
      const [kind,...parts]=source.streamId.split(':'),id=parts.join(':');let projectId,conversationId=null,executionId=null;
      if(kind==='project'){projectId=id;conversationId=source.data?.conversationId||null;executionId=source.data?.executionId||null;}
      else if(kind==='conversation'){projectId=this.projects.projectFor(kind,id);conversationId=id;}
      else if(kind==='execution'){projectId=this.projects.projectFor(kind,id);executionId=id;conversationId=this.projects.repository.entity(source.streamId,'execution',id)?.conversationId||null;}
      else continue;
      if(!projectId)continue;const event=publicEvent(source);
      if(event.data?.activity)delete event.data.activity.data.text;
      const value={...event,projectId,conversationId,executionId,originStreamId:source.streamId,originSeq:source.seq,imported};
      insert.run(projectId,source.streamId,source.seq,conversationId,executionId,JSON.stringify(value));
    }
  }
  page(projectId,{after=0,limit=100,conversationId}={}) {
    this.projects.get(projectId);({after,limit}=feedPagination(after,limit));
    if(conversationId)this.projects.assertMember(projectId,'conversation',conversationId);
    const rows=this.db.prepare('SELECT feedSeq,body FROM project_feed WHERE projectId=? AND feedSeq>?'+(conversationId?' AND conversationId=?':'')+' ORDER BY feedSeq LIMIT ?').all(...[projectId,after,...(conversationId?[conversationId]:[]),limit]);
    return {events:rows.map(row=>({...JSON.parse(row.body),feedSeq:row.feedSeq})).filter(e=>this.projects.sourceVisible(e)),nextCursor:rows.at(-1)?.feedSeq??after,headSeq:this.head(projectId)};
  }
  tail(projectId,{limit=100,until=this.head(projectId)}={}){
    this.projects.get(projectId);({after:until,limit}=feedPagination(until,limit));
    const rows=this.db.prepare('SELECT feedSeq,body FROM project_feed WHERE projectId=? AND feedSeq<=? ORDER BY feedSeq DESC LIMIT ?').all(projectId,until,limit).reverse();
    return {events:rows.map(row=>({...JSON.parse(row.body),feedSeq:row.feedSeq})).filter(e=>this.projects.sourceVisible(e)),headSeq:until};
  }
}

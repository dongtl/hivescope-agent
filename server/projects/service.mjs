import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { digest, fail, stream } from '../core/contracts.mjs';
import { clientIdentity } from '../conversations/persistence.mjs';
import { ProjectFeed } from './feed.mjs';
import { ProjectMaterials } from './materials.mjs';
import { ProjectFacts } from './facts.mjs';
import { ProjectContexts } from './contexts.mjs';
import { ProjectTeams } from './teams.mjs';
import { ProjectChannels } from './channels.mjs';
import {ProjectRequests} from './requests.mjs';
import {ProjectConnections} from './connections.mjs';
import {projectPending,detailedProjectPending} from './pending.mjs';
import {ProjectLifecycle} from './lifecycle.mjs';
import {publicProjectOverview} from './public.mjs';
import {prepareWorkDeliveries} from '../conversations/deliveries.mjs';

export const defaultProjectId='project_personal';
const collections={links:'projectLink',teams:'projectTeam',members:'projectMember',bindings:'teamBinding',materials:'projectMaterial',facts:'projectFact',channels:'projectChannel',messages:'projectMessage',requests:'projectRequest',contexts:'contextLineage',connections:'projectConnection',restrictions:'contextRestriction',intents:'projectIntent'};
export class ProjectService {
  constructor({coordinator}) {
    this.coordinator=coordinator;this.repository=coordinator.core.repository;this.db=coordinator.store.db;
    if(this.repository.projects)return this.repository.projects;
    this.install();this.feed=new ProjectFeed(this);
    if(!this.raw(defaultProjectId))this.writeCreate({id:defaultProjectId,title:'Personal space',isDefault:true,clientId:'default-project-bootstrap',locale:'en'});
    this.backfill();this.repository.projects=this;coordinator.core.projects=this;
    this.materials=new ProjectMaterials(this);this.facts=new ProjectFacts(this);this.contexts=new ProjectContexts(this);
    this.lifecycle=new ProjectLifecycle(this);this.requests=new ProjectRequests(this);this.connections=new ProjectConnections(this);this.teams=new ProjectTeams(this);this.channels=new ProjectChannels(this);coordinator.addService(this.channels);
  }
  install(){
    const exists=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_schema'").get();
    if(exists){if(this.db.prepare('SELECT version FROM project_schema').get()?.version!==1)fail('UNSUPPORTED_PROJECT_SCHEMA');return;}
    const folder=join(dirname(this.coordinator.store.file),'backups');mkdirSync(folder,{recursive:true});
    const backup=join(folder,'before-projects-'+Date.now()+'-'+randomUUID()+'.sqlite');this.db.exec("VACUUM INTO '"+backup.replaceAll("'","''")+"'");
    this.coordinator.store.batch(()=>this.db.exec(`CREATE TABLE project_schema(version INTEGER NOT NULL); INSERT INTO project_schema VALUES(1);
      CREATE TABLE project_feed(feedSeq INTEGER PRIMARY KEY AUTOINCREMENT,projectId TEXT NOT NULL,originStreamId TEXT NOT NULL,originSeq INTEGER NOT NULL,conversationId TEXT,executionId TEXT,body TEXT NOT NULL,UNIQUE(originStreamId,originSeq));
      CREATE INDEX project_feed_scope ON project_feed(projectId,feedSeq);CREATE INDEX project_feed_conversation ON project_feed(projectId,conversationId,feedSeq);`));
  }
  raw(id){return this.repository.entity(stream('project',id),'project',id);}
  get(id){if(typeof id!=='string')fail('PROJECT_NOT_FOUND');const value=this.raw(id);if(!value||value.deletedAt)fail('PROJECT_NOT_FOUND','Project is unavailable');return value;}
  list(){return this.repository.list('project').filter(p=>!p.deletedAt).sort((a,b)=>Number(b.isDefault)-Number(a.isDefault)||b.updatedAt-a.updatedAt);}
  assertActive(id){const p=this.get(id);if(p.status!=='active')fail('PROJECT_ARCHIVED','This project is archived');return p;}
  state(id,{includeDeleted=false}={}){const project=includeDeleted?this.raw(id):this.get(id),s=stream('project',id);if(!project)fail('PROJECT_NOT_FOUND');return {project,headSeq:this.repository.head(s),...Object.fromEntries(Object.entries(collections).map(([key,kind])=>[key,this.repository.entities(s,kind)]))};}
  writeCreate({id,title,isDefault=false,clientId,locale}){
    const s=stream('project',id),now=Date.now(),project={id,title,isDefault,status:'active',locale,createdAt:now,updatedAt:now};
    return this.repository.commit({scopeId:'projects-create',commandId:clientId,requestDigest:digest({title,isDefault,locale}),expected:{[s]:0},changes:[{streamId:s,kind:'project',id,version:1,body:project}],events:[{streamId:s,kind:'project.created',actor:{kind:'human',id:'local-user'},data:{projectId:id},timestamp:now}],result:project}).result;
  }
  create({clientId,title,locale='en'}){
    clientIdentity(clientId);if(typeof title!=='string')fail('INVALID_COMMAND');title=title.replace(/\s+/gu,' ').trim();
    if(!title||[...title].length>80||/[\x00-\x1F\x7F]/.test(title)||!['en','zh-CN'].includes(locale))fail('INVALID_COMMAND','Invalid project title or language');
    return this.writeCreate({id:'project_'+digest(['create',clientId]).slice(0,24),clientId,title,locale});
  }
  projectFor(kind,id){const rows=this.db.prepare("SELECT streamId FROM core_entities WHERE kind='projectLink' AND id=? AND body IS NOT NULL LIMIT 2").all(kind+':'+id);if(rows.length>1)fail('PROJECT_MEMBERSHIP_CONFLICT');return rows[0]?.streamId.slice('project:'.length)||null;}
  assertMember(projectId,kind,id){this.get(projectId);if(this.projectFor(kind,id)!==projectId)fail('SCOPE_DENIED','Record does not belong to this project');this.coordinator.workspace?.assertVisible(kind,id);}
  sourceVisible(e){return !e.conversationId||!this.coordinator.workspace?.isDeleted('conversation',e.conversationId)&&(!e.executionId||!this.coordinator.workspace?.isDeleted('execution',e.executionId));}
  link(c,kind,id,projectId){
    const owner=this.projectFor(kind,id);if(owner){if(owner!==projectId)fail('SCOPE_DENIED');return;}this.get(projectId);
    const s=stream('project',projectId),linkId=kind+':'+id;if(c.changes.some(x=>x.kind==='projectLink'&&x.id===linkId))return;
    c.expected[s]??=this.repository.head(s);c.changes.push({streamId:s,kind:'projectLink',id:linkId,version:1,body:{id:linkId,kind,recordId:id,projectId,createdAt:Date.now()}});
    c.events.push({streamId:s,kind:'project.linked',data:{projectId,[kind+'Id']:id},actor:{kind:'system',id:'project-membership'},timestamp:Date.now()});
  }
  prepareCommit(input){
    const c={...input,expected:{...input.expected},changes:[...input.changes],events:[...input.events]};
    for(const x of input.changes){if(!x.body||x.version!==1)continue;
      if(x.kind==='conversation')this.link(c,'conversation',x.id,x.body.projectId??defaultProjectId);
      else if(x.kind==='execution'){const parent=input.changes.find(v=>v.kind==='conversation'&&v.id===x.body.conversationId)?.body;this.link(c,'execution',x.id,this.projectFor('conversation',x.body.conversationId)||parent?.projectId||defaultProjectId);}
    }this.teams?.prepareCommit(c);this.channels?.prepareCommit(c);this.connections?.prepareCommit(c);this.requests?.prepareCommit(c);if(this.channels)prepareWorkDeliveries(this.coordinator.conversations,c);return c;
  }
  backfill(){
    const c={expected:{},changes:[],events:[]};
    for(const conversation of this.repository.list('conversation'))this.link(c,'conversation',conversation.id,conversation.projectId??defaultProjectId);
    for(const execution of this.repository.list('execution'))this.link(c,'execution',execution.id,this.projectFor('conversation',execution.conversationId)||this.repository.list('conversation').find(v=>v.id===execution.conversationId)?.projectId||defaultProjectId);
    for(const run of this.coordinator.legacy.runs.values())this.link(c,'run',run.id,defaultProjectId);
    if(c.changes.length)this.repository.commit({...c,scopeId:'project-migration',commandId:'links-'+digest(c.changes.map(v=>v.id)),requestDigest:digest(c.changes.map(v=>v.id)),result:{linked:c.changes.length}});
    this.db.exec('CREATE TABLE IF NOT EXISTS project_migration(key TEXT PRIMARY KEY,value INTEGER NOT NULL)');
    this.coordinator.store.batch(()=>{let cursor=this.db.prepare('SELECT value FROM project_migration WHERE key=?').get('feed-rowid')?.value||0;for(;;){const rows=this.db.prepare('SELECT rowid,streamId,seq,body FROM core_events WHERE rowid>? ORDER BY rowid LIMIT 500').all(cursor);if(!rows.length)break;const missing=rows.filter(r=>!this.db.prepare('SELECT 1 FROM project_feed WHERE originStreamId=? AND originSeq=?').get(r.streamId,r.seq));this.feed.index(missing.map(r=>JSON.parse(r.body)),{imported:true});cursor=rows.at(-1).rowid;}this.db.prepare('INSERT INTO project_migration VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('feed-rowid',cursor);});
  }
  overview(projectId){
    const state=this.state(projectId),conversations=this.coordinator.conversations.list().filter(c=>this.projectFor('conversation',c.id)===projectId);
    const executions=this.repository.list('execution').filter(e=>this.projectFor('execution',e.id)===projectId&&!this.coordinator.workspace?.isDeleted('execution',e.id));
    const legacy=[...this.coordinator.legacy.runs.values()].filter(r=>(this.projectFor('run',r.id)||defaultProjectId)===projectId&&!this.coordinator.workspace?.isDeleted('run',r.id));
    const works=[...executions.map(e=>({id:e.id,kind:'execution',conversationId:e.conversationId,title:e.goal,status:e.status,createdAt:e.createdAt,mode:e.mode||'execution',outcome:e.discussion?.outcome})),...legacy.map(r=>({id:r.id,kind:'run',title:r.name,status:r.status,createdAt:r.createdAt}))].sort((a,b)=>b.createdAt-a.createdAt);
    return publicProjectOverview(state,{teams:this.teams.roster(projectId),conversations,works,feedSeq:this.feed.head(projectId),pending:projectPending(this,projectId)});
  }
  async pending(id,options={}){return {items:await detailedProjectPending(this,id,options)};}
  activities(id,options){return this.feed.page(id,options);}
  change(c,projectId,kind,body){
    const s=stream('project',projectId),pending=c.changes.find(x=>x.streamId===s&&x.kind===kind&&x.id===body.id),old=pending?.body||this.repository.entity(s,kind,body.id);
    c.expected[s]??=this.repository.head(s);if(pending)pending.body={...old,...body};else c.changes.push({streamId:s,kind,id:body.id,version:(old?.version||0)+1,body:{...old,...body}});
  }
  async startDiscussion(projectId,{clientId,conversationId,question,participants,attachmentIds=[],projectMaterialIds=[],locale,triggerMessageId,channelId,originChannelMessageId,materialGrants=[]},actor={kind:'human',id:'local-user',scopeId:'project-discussions'}){
    clientIdentity(clientId);this.assertMember(projectId,'conversation',conversationId);if(typeof question!=='string'||!question.trim()||question.length>16000)fail('INVALID_COMMAND');
    if(channelId||originChannelMessageId){
      const s=this.state(projectId),origin=s.messages.find(m=>m.id===originChannelMessageId&&m.channelId===channelId&&m.conversationId===conversationId&&m.sender.kind==='human'),intent=s.intents.find(i=>i.messageId===originChannelMessageId&&i.channelId===channelId&&i.conversationId===conversationId&&i.payload.clientId===clientId);
      if(actor.kind!=='system'||actor.id!=='project-channel'||actor.scopeId!=='project-channel:'+projectId||!origin||!intent||!['pending','started'].includes(intent.status)||participants?.length!==1||participants[0].projectTeamId!==origin.projectTeamId||this.channels.channelId(projectId,origin.projectTeamId)!==channelId||question!==origin.text)fail('SCOPE_DENIED');
    }
    if(triggerMessageId){const c=this.coordinator.conversations.persistence.load(conversationId);if(actor.kind!=='system'||actor.id!=='conversation-main'||actor.scopeId!==c.scope.id||!c.messages.some(m=>m.id===triggerMessageId&&m.role==='user'))fail('SCOPE_DENIED');}
    if(participants)for(const participant of participants)if(participant.projectMemberId&&!this.state(projectId).members.some(m=>m.id===participant.projectMemberId&&m.projectTeamId===participant.projectTeamId))fail('SCOPE_DENIED');
    if(!Array.isArray(materialGrants)||materialGrants.length>1000||materialGrants.length&&!channelId)fail('SCOPE_DENIED');
    for(const g of materialGrants)this.materials.resolve(projectId,g.ref,{materialId:g.materialId,grantVersion:g.grantVersion,teamId:participants?.[0]?.projectTeamId});
    const inputs=this.coordinator.conversations.attachments.resolve(conversationId,attachmentIds);
    if(!Array.isArray(projectMaterialIds)||projectMaterialIds.length>1000)fail('INVALID_COMMAND');
    for(const id of new Set(projectMaterialIds)){const m=this.materials.get(projectId,id);this.materials.resolve(projectId,m.sourceRef,{teamId:participants?.length===1?participants[0].projectTeamId:undefined});if(!inputs.some(r=>r.id===m.sourceRef.id&&r.version===m.sourceRef.version&&r.digest===m.sourceRef.digest))inputs.push(m.sourceRef);}
    return (await this.coordinator.core.command({commandId:clientId,actor,kind:'discussion.start',payload:{conversationId,goal:question,inputs,...(participants?{participants}:{}),...(locale?{locale}:{}),...(triggerMessageId?{triggerMessageId}:{}),...(channelId?{channelId,originChannelMessageId,messageMaterialGrants:materialGrants}:{})}})).result;
  }
  mutate(projectId,{clientId,kind,payload,actor={kind:'human',id:'local-user'},allowInactive=false},update){
    clientIdentity(clientId);const scopeId=actor.scopeId||'project:'+projectId,requestDigest=digest({kind,payload,actor});
    const previous=this.repository.receipt(scopeId,clientId,requestDigest);if(previous)return previous.result;
    if(!allowInactive)this.assertActive(projectId);
    const before=this.state(projectId,{includeDeleted:allowInactive}),next=structuredClone(before),s=stream('project',projectId),events=[],emit=(kind,data)=>events.push({streamId:s,kind,data,actor,timestamp:Date.now()}),tx={expected:{[s]:before.headSeq},changes:[],events:[]};
    const result=update(next,emit,tx);next.project.updatedAt=Date.now();
    const rows=value=>[['project',value.project],...Object.entries(collections).flatMap(([key,kind])=>value[key].map(body=>[kind,body]))];
    const old=new Map(rows(before).map(([kind,body])=>[kind+':'+body.id,body]));
    const changes=rows(next).filter(([kind,body])=>JSON.stringify(old.get(kind+':'+body.id))!==JSON.stringify(body)).map(([kind,body])=>({streamId:s,kind,id:body.id,version:(old.get(kind+':'+body.id)?.version||0)+1,body}));
    if(!events.length)emit(kind,{});
    return this.repository.commit({scopeId,commandId:clientId,requestDigest,expected:tx.expected,changes:[...changes,...tx.changes],events:[...tx.events,...events],transaction:tx.transaction,result}).result;
  }
}

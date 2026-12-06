import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {projectApp,until} from './helpers/project-app.mjs';
const projectId='project_personal';
async function setup(t){const f=await projectApp(t);await f.runtime.executor.close();const conversationId=(await f.create()).conversation.id,team=f.app.coordinator.projects.teams.register(projectId,{clientId:'material-channel-team',name:'Readers'}),other=f.app.coordinator.projects.teams.register(projectId,{clientId:'material-channel-other',name:'Other'});const attachment=await f.service.uploadAttachment(conversationId,{clientId:'channel-private-file',name:'source.txt',stream:Readable.from(['private-message-material'])}),refs=f.service.attachments.resolve(conversationId,[attachment.id]);return {...f,conversationId,team,other,refs,p:f.app.coordinator.projects};}
test('channel attachments get a fixed team-only grant and never become project-wide sources',async t=>{
 const f=await setup(t),sent=f.p.channels.send(projectId,{clientId:'channel-with-material',conversationId:f.conversationId,teamId:f.team.id,text:'Read this exact source',materialRefs:f.refs});
 const row=f.p.channels.messages(projectId,f.team.id).messages.find(m=>m.id===sent.messageId);assert.deepEqual(row.materialRefs,f.refs);const material=f.p.materials.list(projectId).find(m=>m.sourceRef.id===f.refs[0].id);assert.deepEqual(material.audience,{kind:'teams',teamIds:[f.team.id]});
 assert.throws(()=>f.p.materials.resolve(projectId,f.refs[0],{teamId:f.other.id}),{code:'SCOPE_DENIED'});assert.equal(f.p.materials.resolve(projectId,f.refs[0],{teamId:f.team.id}).id,material.id);
});
test('revocation before dispatch blocks a queued material message and cannot silently use a regranted version',async t=>{
 const f=await setup(t),sent=f.p.channels.send(projectId,{clientId:'channel-revoked-material',conversationId:f.conversationId,teamId:f.team.id,text:'Pinned material only',materialRefs:f.refs}),material=f.p.materials.list(projectId).find(m=>m.sourceRef.id===f.refs[0].id);
 assert.ok(material);await f.p.materials.revoke(projectId,{clientId:'revoke-before-dispatch',materialId:material.id});f.p.materials.share(projectId,{clientId:'new-grant-after-send',conversationId:f.conversationId,ref:f.refs[0],audience:{kind:'teams',teamIds:[f.team.id]}});await f.p.channels.pump();
 assert.equal(f.repository.list('execution').length,0);assert.equal(f.p.channels.messages(projectId,f.team.id).messages.find(m=>m.id===sent.messageId).replyState,'failed');
});
test('cross-channel quotes and unknown member IDs are rejected before granting any private source',async t=>{
 const f=await setup(t),first=f.p.channels.send(projectId,{clientId:'other-channel-private',conversationId:f.conversationId,teamId:f.other.id,text:'Private other channel'});
 assert.throws(()=>f.p.channels.send(projectId,{clientId:'bad-channel-quote',conversationId:f.conversationId,teamId:f.team.id,text:'Quote private',replyTo:first.messageId,materialRefs:f.refs}),{code:'SCOPE_DENIED'});
 assert.throws(()=>f.p.channels.send(projectId,{clientId:'bad-channel-recipient',conversationId:f.conversationId,teamId:f.team.id,text:'Unknown receiver',recipientIds:['invented'],materialRefs:f.refs}),{code:'SCOPE_DENIED'});assert.equal(f.p.materials.list(projectId).length,0);
});
test('a queued channel reply can be cancelled without creating a discussion or erasing the source message',async t=>{
 const f=await setup(t),sent=f.p.channels.send(projectId,{clientId:'cancel-channel-source',conversationId:f.conversationId,teamId:f.team.id,text:'Cancel before dispatch'});
 const result=await f.request('/api/projects/'+projectId+'/teams/'+f.team.id+'/messages/'+sent.messageId+'/cancel',{clientId:'cancel-channel-action'});assert.equal(result.res.status,202);await f.p.channels.pump();assert.equal(f.repository.list('execution').length,0);assert.equal(f.p.channels.messages(projectId,f.team.id).messages.find(m=>m.id===sent.messageId).replyState,'cancelled');
});
test('cancellation racing a committed discussion start still stops that exact original work',async t=>{
 const f=await setup(t),sent=f.p.channels.send(projectId,{clientId:'cancel-racing-channel-source',conversationId:f.conversationId,teamId:f.team.id,text:'Stop even if startup has committed'}),original=f.p.startDiscussion.bind(f.p);let release,entered;const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 f.p.startDiscussion=async(...args)=>{const result=await original(...args);entered(result);await held;return result;};const pump=f.p.channels.pump();
 try{const work=await started;await f.p.channels.cancel(projectId,{teamId:f.team.id,messageId:sent.messageId,clientId:'cancel-during-start'});release();await pump;await Promise.all([...(f.runtime.pendingControls||[])]);assert.equal(f.runtime.read(work.executionId).execution.status,'cancelled');assert.equal(f.p.channels.messages(projectId,f.team.id).messages.find(m=>m.id===sent.messageId).replyState,'cancelled');}finally{release();await pump;}
});
test('cancelling a later queued intent while an earlier start is pending never dispatches the cancelled intent',async t=>{
 const f=await setup(t),first=f.p.channels.send(projectId,{clientId:'pump-first-source',conversationId:f.conversationId,teamId:f.team.id,text:'First reply'}),second=f.p.channels.send(projectId,{clientId:'pump-second-source',conversationId:f.conversationId,teamId:f.team.id,text:'Cancelled queued reply'}),original=f.p.startDiscussion.bind(f.p),calls=[];let release,entered;const held=new Promise(r=>release=r),starting=new Promise(r=>entered=r);
 f.p.startDiscussion=async(id,payload,actor)=>{calls.push(payload.originChannelMessageId);if(calls.length===1){entered();await held;}return original(id,payload,actor);};const pump=f.p.channels.pump();try{await starting;await f.p.channels.cancel(projectId,{teamId:f.team.id,messageId:second.messageId,clientId:'cancel-second-during-first'});release();await pump;assert.deepEqual(calls,[first.messageId]);assert.equal(f.repository.list('execution').length,1);}finally{release();await pump;}
});
test('addressed project chat reads its exact private attachment and reuses the selected persistent identity',async t=>{
 const seen=[],f=await projectApp(t,{worker:async({value,invoke})=>{if(value.task.goal==='Read my attached source'){const file=value.sources.find(s=>s.name==='source.txt');assert.ok(file);const result=await invoke('file.read',{path:file.path});seen.push(result.resultSummary.content);return 'Exact source read';}return 'Ready';}}),p=f.app.coordinator.projects,conversationId=(await f.create()).conversation.id;
 const team=p.teams.register(projectId,{clientId:'identity-team',name:'Readers'}),initial=p.channels.send(projectId,{clientId:'seed-identity',conversationId,teamId:team.id,text:'Register the team identity'});await until(()=>p.channels.messages(projectId,team.id).messages.find(m=>m.replyTo===initial.messageId),'initial identity');
 const member=p.state(projectId).members.find(m=>m.projectTeamId===team.id),attachment=await f.service.uploadAttachment(conversationId,{clientId:'addressed-source',name:'source.txt',stream:Readable.from(['scoped-private-content'])}),refs=f.service.attachments.resolve(conversationId,[attachment.id]);
 const sent=p.channels.send(projectId,{clientId:'addressed-material',conversationId,teamId:team.id,text:'Read my attached source',recipientIds:[member.id],replyTo:initial.messageId,materialRefs:refs});
 const reply=await until(()=>p.channels.messages(projectId,team.id).messages.find(m=>m.replyTo===sent.messageId),'addressed material reply');assert.equal(reply.sender.id,member.id);assert.deepEqual(seen,['scoped-private-content']);assert.equal(f.runtime.read(reply.executionId).agents[0].projectMemberId,member.id);assert.equal(p.state(projectId).members.filter(m=>m.projectTeamId===team.id).length,1);
});

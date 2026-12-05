import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {projectApp} from './helpers/project-app.mjs';
test('project directory reuse requires an explicit grant and produces independently owned copies',async t=>{
 const f=await projectApp(t),local=f.service.local,p=f.app.coordinator.projects,a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,root=join(f.dataDir,'directory');await mkdir(root);await writeFile(join(root,'a.txt'),'original');
 const c=await local.connect(a,{clientId:'fixture-connect',path:root,mode:'write',allowCommands:false});
 await assert.rejects(p.connections.adopt('project_personal',{clientId:'fixture-private',conversationId:b,projectConnectionId:c.id}),{code:'SCOPE_DENIED'});
 const grant=p.connections.share('project_personal',{clientId:'fixture-allow-reuse',conversationId:a,connectionId:c.id});
 await writeFile(join(root,'a.txt'),'new host content');
 const adopted=await p.connections.adopt('project_personal',{clientId:'fixture-adopt',conversationId:b,projectConnectionId:grant.id});
 assert.notEqual(adopted.manifestRef.id,c.manifestRef.id);assert.equal(adopted.manifestRef.digest,c.manifestRef.digest);assert.equal(adopted.conversationId,b);
 assert.equal((await p.connections.adopt('project_personal',{clientId:'fixture-adopt',conversationId:b,projectConnectionId:grant.id})).id,adopted.id);
 const wa=await local.activate({conversationId:a,ref:c.manifestRef,activationId:'original-copy'}),wb=await local.activate({conversationId:b,ref:adopted.manifestRef,activationId:'adopted-copy'});
 assert.notEqual(wa.root,wb.root);await writeFile(join(wb.root,'a.txt'),'copy edit');assert.equal(await readFile(join(wa.root,'a.txt'),'utf8'),'original');assert.equal(await readFile(join(root,'a.txt'),'utf8'),'new host content');
 await assert.rejects(local.permissions(b,{clientId:'fixture-escalate',connectionId:adopted.id,mode:'write',allowCommands:true,autoApply:true}),{code:'SCOPE_DENIED'});
 await p.connections.revoke('project_personal',{clientId:'fixture-stop-sharing',projectConnectionId:grant.id});assert.throws(()=>wb.assertCurrent(),{code:'LOCAL_CONNECTION_REVOKED'});wa.assertCurrent();assert.equal(local.get(a,c.id).status,'active');
});
test('adopted copies retain reviewed writeback conflict checks and original permission reductions',async t=>{
 const f=await projectApp(t),local=f.service.local,p=f.app.coordinator.projects,a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,root=join(f.dataDir,'review-directory');await mkdir(root);await writeFile(join(root,'a.txt'),'original');
 const c=await local.connect(a,{clientId:'fixture-connect',path:root,mode:'write'}),grant=p.connections.share('project_personal',{clientId:'fixture-share',conversationId:a,connectionId:c.id}),adopted=await p.connections.adopt('project_personal',{clientId:'fixture-adopt',conversationId:b,projectConnectionId:grant.id}),w=await local.activate({conversationId:b,ref:adopted.manifestRef,activationId:'review-copy'});await writeFile(join(w.root,'a.txt'),'edit');
 const base='/api/conversations/'+b+'/local',draft=(await f.request(base+'/drafts?connectionId='+adopted.id)).data.drafts[0],diff=(await f.request(base+'/diff',{clientId:'fixture-review',connectionId:adopted.id,draftId:draft.id})).data;await writeFile(join(root,'a.txt'),'external change');
 const applied=await f.request(base+'/apply',{clientId:'fixture-apply',connectionId:adopted.id,draftId:draft.id,diffId:diff.id});assert.ok(applied.res.status>=400||applied.data.status!=='applied');assert.equal(await readFile(join(root,'a.txt'),'utf8'),'external change');
 await local.permissions(a,{clientId:'fixture-reduce',connectionId:c.id,mode:'read',allowCommands:false,autoApply:false});w.assertCurrent();assert.equal(w.mode,'read');
});
test('revoking the original connection invalidates inherited model context in the same database transaction',async t=>{
 const f=await projectApp(t),p=f.app.coordinator.projects,local=f.service.local,a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,root=join(f.dataDir,'inherited-context');await mkdir(root);await writeFile(join(root,'a.txt'),'private source');const c=await local.connect(a,{clientId:'context-original-connect',path:root}),grant=p.connections.share('project_personal',{clientId:'context-original-share',conversationId:a,connectionId:c.id});await p.connections.adopt('project_personal',{clientId:'context-original-adopt',conversationId:b,projectConnectionId:grant.id});
 await f.service.sendMessage(b,{clientId:'inherited-context-first',text:'Inspect this authorized copy'});await f.service.whenIdle(b);const old=f.service.persistence.load(b).conversation.master.activationId;
 await local.revoke(a,{clientId:'context-original-revoke',connectionId:c.id});assert.equal(p.connections.get('project_personal',grant.id).status,'revoked');assert.ok(p.state('project_personal').contexts.filter(c=>c.conversationId===b).every(c=>c.status==='revoked'));
 await f.service.sendMessage(b,{clientId:'inherited-context-next',text:'Continue without the source'});await f.service.whenIdle(b);assert.notEqual(f.service.persistence.load(b).conversation.master.activationId,old);assert.equal(f.seen.at(-1).localWorkspace,null);
});
test('reusable-directory revocation parks a consumer before its first native activation',async t=>{
 const f=await projectApp(t);await f.runtime.executor.close();const p=f.app.coordinator.projects,local=f.service.local,a=(await f.create()).conversation.id,b=(await f.create()).conversation.id,root=join(f.dataDir,'queued-local');await mkdir(root);await writeFile(join(root,'a.txt'),'source');const c=await local.connect(a,{clientId:'queued-local-original',path:root}),grant=p.connections.share('project_personal',{clientId:'queued-local-share',conversationId:a,connectionId:c.id}),adopted=await p.connections.adopt('project_personal',{clientId:'queued-local-adopt',conversationId:b,projectConnectionId:grant.id}),id=(await f.runtime.command({commandId:'queued-local-work',actor:{kind:'human',id:'owner',scopeId:'queued-local'},kind:'execution.start',payload:{conversationId:b,goal:'Inspect authorized local copy',inputs:[adopted.manifestRef],acceptance:{verifierId:'human'}}})).result.executionId;
 await p.connections.revoke('project_personal',{clientId:'queued-local-revoke',projectConnectionId:grant.id});assert.equal(f.runtime.read(id).tasks[0].status,'paused');assert.equal(f.runtime.read(id).tasks[0].contextRevoked,true);assert.throws(()=>f.service.attachments.resolve(b,[adopted.manifestRef.id]),{code:'LOCAL_CONNECTION_REVOKED'});await assert.rejects(f.runtime.command({commandId:'withdrawn-manifest-new-work',actor:{kind:'human',id:'owner',scopeId:'queued-local'},kind:'execution.start',payload:{conversationId:b,goal:'Try a withdrawn manifest',inputs:[adopted.manifestRef],acceptance:{verifierId:'human'}}}),{code:'LOCAL_CONNECTION_REVOKED'});
});

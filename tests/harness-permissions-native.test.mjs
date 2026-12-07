import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {createDeepSeekAdapter} from '../server/harness/deepseek.mjs';
import {createToolHost} from '../server/tools/host.mjs';
import {toolWorkspace} from './helpers/tool-workspace.mjs';
import {modelResponse} from './helpers/model-response.mjs';
import {conversationApp} from './helpers/conversation-app.mjs';
import {CapacityGate} from '../server/core/resources.mjs';

async function fixture(t,calls){
 let cleanup;const {root,grant}=await toolWorkspace({after(fn){cleanup=fn;}}),requests=[],owned={adapter:null};
 const server=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const value=JSON.parse(raw);requests.push(value);const index=requests.length,next=typeof calls==='function'?await calls(value,index):calls[index-1];modelResponse(res,value,next?[{type:'tool_use',id:next[2]||'native-call-'+index,name:next[0],input:next[1]}]:[{type:'text',text:'native-complete'}]);});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{try{await owned.adapter?.close();}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await cleanup();}});
 return {root,grant,requests,owned,config:{apiKey:'isolated-native-permission-fixture',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',turnTimeoutMs:30000},host:createToolHost({scopeRepository:new Map([['scope-1',grant]]),receipts:new Map(),commands:{}})};
}
async function collect(input){const events=[];for await(const e of input)events.push(e);return events;}
const identity={agentId:'worker-1',activationId:'activation-1',scopeId:'scope-1'};
const write=(name)=>['mcp__hive__file_write',{path:'candidate/'+name+'.txt',content:name,operationId:'write-'+name}];

test('official_native_tool_activity_is_observable_without_exposing_arguments',{timeout:90000},async t=>{
 let target;const marker='native-private-activity-body';
 const f=await fixture(t,(_value,index)=>index===1?['write',{file_path:target,content:marker}]:null);target=join(f.root,'observed-native.txt');
 const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-activity',preset:'danger-full-access',revision:0})}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);await adapter.configurePermissions({session,preset:'danger-full-access'});
 const events=await collect(adapter.sendInput({session,requestId:'native-observed-turn',input:'Write the authorized fixture file'}));
 assert.equal(await readFile(target,'utf8'),marker,'The official tool really performed its operation');
 const starts=events.filter(e=>e.kind==='tool.started'&&e.data.tool==='write'),finishes=events.filter(e=>e.kind==='tool.finished'&&e.data.tool==='write');
 assert.equal(starts.length,1);assert.equal(finishes.length,1);assert.equal(starts[0].data.callId,finishes[0].data.callId);
 assert.ok(!JSON.stringify(events).includes(marker));assert.ok(!JSON.stringify(events).includes(target));
});

test('official_sdk_permissions_gate_real_mcp_effects_and_keep_native_tools',{timeout:90000},async t=>{
 const f=await fixture(t,[write('denied'),null,write('allowed'),null,write('full'),null]);
 let preset='read-only',release,received;
 const approvals=[],permissionHost={context:async()=>({conversationId:'chat-1',preset,revision:1}),request:async(context,request)=>{approvals.push({context,request});received?.(request);return new Promise(resolve=>{release=resolve;});}};
 const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost});
 f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);
 assert.equal(session.profile,'sdk','Use the official full profile instead of a reduced tool composition');
 const verified=await adapter.configurePermissions({session,preset});
 assert.equal(verified.preset,'read-only');assert.equal(verified.verified,true);
 assert.deepEqual(verified.catalog.options.map(o=>o.value),['read-only','workspace-write','danger-full-access']);
 let requestPromise=new Promise(r=>received=r);
 const denied=collect(adapter.sendInput({session,requestId:'deny-turn',input:'write denied'}));
 const first=await requestPromise;
 assert.equal(first.toolName,'mcp__hive__file_write');assert.equal(first.callId,'native-call-1');
 assert.equal(first.arguments?.path,'candidate/denied.txt','The approval displays the exact original tool arguments');
 await assert.rejects(readFile(join(f.grant.writeRoot,'denied.txt')),{code:'ENOENT'});
 release({outcome:'rejected'});await denied;
 await assert.rejects(readFile(join(f.grant.writeRoot,'denied.txt')),{code:'ENOENT'});
 requestPromise=new Promise(r=>received=r);
 const allowed=collect(adapter.sendInput({session,requestId:'allow-turn',input:'write allowed'}));
 await requestPromise;await assert.rejects(readFile(join(f.grant.writeRoot,'allowed.txt')),{code:'ENOENT'});
 release({outcome:'allowed-once'});await allowed;
 assert.equal(await readFile(join(f.grant.writeRoot,'allowed.txt'),'utf8'),'allowed');
 preset='danger-full-access';const full=await adapter.configurePermissions({session,preset});assert.equal(full.preset,preset);
 await collect(adapter.sendInput({session,requestId:'full-turn',input:'write full'}));
 assert.equal(await readFile(join(f.grant.writeRoot,'full.txt'),'utf8'),'full');assert.equal(approvals.length,2);
 assert.ok(f.requests.every(r=>r.tools.some(tool=>!tool.name.startsWith('mcp__hive__'))),'Official native tools remain advertised');
 assert.equal(f.requests.length,6);
});

test('explicit_official_upgrade_preserves_native_session_identity_and_history',{timeout:90000},async t=>{
 const f=await fixture(t,[null,write('migrated'),null,write('restarted'),null]);
 const legacy=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:f.config});
 f.owned.adapter=legacy;
 const before=await legacy.openSession(identity);
 await collect(legacy.sendInput({session:before,requestId:'original-turn',input:'original-native-history-marker-73'}));
 await legacy.checkpoint(before);await legacy.close();
 const options={dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset:'workspace-write',revision:1}),request:async()=>({outcome:'rejected'})}};
 const adapter=createDeepSeekAdapter(options);
 f.owned.adapter=adapter;
 const after=await adapter.resume(before);
 assert.equal(after.profile,'sdk');assert.equal(after.nativeSessionId,before.nativeSessionId);assert.equal(after.homeRef,before.homeRef);
 await collect(adapter.sendInput({session:after,requestId:'upgraded-turn',input:'continue after permission integration'}));
 assert.equal(await readFile(join(f.grant.writeRoot,'migrated.txt'),'utf8'),'migrated');
 await adapter.checkpoint(after);await adapter.close();
 const restarted=createDeepSeekAdapter(options);f.owned.adapter=restarted;
 // The application may still hold the old reference after a crash between
 // the verified profile upgrade and its conversation checkpoint.
 const recovered=await restarted.resume(before);
 await collect(restarted.sendInput({session:recovered,requestId:'restart-turn',input:'continue after a second cold start'}));
 assert.equal(await readFile(join(f.grant.writeRoot,'restarted.txt'),'utf8'),'restarted');
 assert.ok(JSON.stringify(f.requests.at(-1).messages).includes('original-native-history-marker-73'));
 assert.equal(f.requests.length,5);
});

test('full_profile_native_user_questions_keep_the_official_sdk_answer_channel',{timeout:90000},async t=>{
 const f=await fixture(t,[['ask_user_question',{questions:[{id:'choose',question:'Which version?',options:[{label:'One',description:'First version'},{label:'Two',description:'Second version'}]}]}],null]);
 const questions=[];
 const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset:'workspace-write',revision:0}),question:async(context,request)=>{questions.push(request);return {answers:[{id:'choose',selected:['One']}]};}}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'question-turn',input:'ask before choosing'}));
 assert.equal(questions.length,1,'The retained native question tool must actually reach the human channel');
 assert.equal(questions[0].questions[0].id,'choose');assert.ok(JSON.stringify(f.requests.at(-1).messages).includes('One'));
});

test('full_native_inventory_exposes_official_child_and_job_schemas',{timeout:90000},async t=>{
 const f=await fixture(t,[]),adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'inventory-turn',input:'inspect installed native tools'}));
 const tools=f.requests[0].tools.filter(t=>['subagent','subagent_fork','pwsh','job_output','job_kill','working_directory','wait_agent'].includes(t.name));assert.equal(tools.length,7);
});

test('native_pwsh_escalation_uses_official_reject_and_one_operation_grants',{timeout:90000},async t=>{
 let root;const commands=[],f=await fixture(t,(_value,i)=>{if(i%2===0)return null;const file=['denied','allowed','full'][(i-1)/2],command="Set-Content -LiteralPath '"+join(root,'candidate',file+'.txt').replaceAll("'","''")+"' -Value '"+file+"'";commands.push(command);return ['pwsh',{description:'Write isolated approval fixture file',command,workdir:root,...(file==='full'?{}:{sandbox_permissions:'danger-full-access',justification:'Write this isolated fixture file once using the OS user authority.'})}];});root=f.root;
 let preset='read-only';const approvals=[],effects=[];const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset,revision:0,workingDirectory:root}),request:async(_context,r)=>{approvals.push(r);return {outcome:approvals.length===1?'rejected':'allowed-once'};},nativeEffect:async(_c,call)=>effects.push(call)}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'pwsh-denied',input:'native shell reject'}));await assert.rejects(readFile(join(root,'candidate','denied.txt')),{code:'ENOENT'});
 await collect(adapter.sendInput({session,requestId:'pwsh-allowed',input:'native shell allow once'}));assert.equal((await readFile(join(root,'candidate','allowed.txt'),'utf8')).trim(),'allowed');assert.equal(approvals.length,2);assert.equal(approvals[1].arguments.command,commands[1]);
 preset='danger-full-access';await collect(adapter.sendInput({session,requestId:'pwsh-full',input:'native full access'}));assert.equal((await readFile(join(root,'candidate','full.txt'),'utf8')).trim(),'full');assert.equal(approvals.length,2);assert.ok(effects.some(c=>c.name==='pwsh'&&c.op==='finish'&&!c.failed));
});

test('durable_http_approval_controls_actual_official_sdk_file_effect',{timeout:90000},async t=>{
 const native=await fixture(t,[write('http-approved'),null]);
 const f=await conversationApp(t,{capability:()=>({ready:true,model:'fixture',profile:'sdk'}),adapterFactory:({dataDir,toolHost,permissionHost,modelHost})=>createDeepSeekAdapter({dataRoot:join(dataDir,'sessions'),toolHost,permissionHost,modelHost,config:{...native.config,permissions:true}})});
 const created=await f.create(),id=created.conversation.id;await f.request('/api/conversations/'+id+'/permissions',{clientId:'native-http-mode',expectedRevision:0,preset:'read-only'});
 await f.service.sendMessage(id,{clientId:'native-http-input',text:'write only after the actual native approval'});
 let row;for(let i=0;i<1000;i++){row=f.service.snapshot(id).approvals.find(a=>a.state==='pending');if(row)break;await new Promise(r=>setTimeout(r,10));}
 assert.ok(row,'The actual installed SDK must reach the durable HTTP approval channel');const target=join([...f.service.grants.values()][0].grant.writeRoot,'http-approved.txt');await assert.rejects(readFile(target),{code:'ENOENT'});
 const response=await f.request('/api/conversations/'+id+'/approvals/'+row.id+'/decision',{clientId:'native-http-allow',expectedRevision:row.permissionRevision,outcome:'allowed-once'});assert.equal(response.res.status,200);await f.service.whenIdle(id);assert.equal(await readFile(target,'utf8'),'http-approved');assert.equal(f.service.snapshot(id).approvals.find(a=>a.id===row.id).state,'delivered');
});

test('native_descendant_keeps_official_never_ask_policy_and_shares_model_budget',{timeout:90000},async t=>{
 let rootCalls=0,childCalls=0;const f=await fixture(t,value=>{const child=value.messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes('CHILD_APPROVAL_MARKER'));if(child)return ++childCalls===1?write('native-child'):null;if(++rootCalls===1)return ['subagent',{name:'scout',description:'Check isolated child approval',prompt:'CHILD_APPROVAL_MARKER'}];if(rootCalls===2)return ['wait_agent',{timeout_ms:10000}];return null;});
 const approvals=[],gate=new CapacityGate(1);let admitted=0;const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,modelHost:{acquire:async({id,signal})=>{const permit=await gate.acquire(id,{signal});admitted++;return permit;}},config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset:'read-only',revision:0}),request:async(_c,r)=>{approvals.push(r);return {outcome:'allowed-once'};}}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);const nativeEvents=await collect(adapter.sendInput({session,requestId:'native-child-turn',input:'Launch an isolated child then wait for it.'}));assert.ok(nativeEvents.some(e=>e.kind==='native.child.started'),'Actual official child start must reach HiveScope');assert.ok(nativeEvents.some(e=>e.kind==='native.child.finished'),'Actual official child finish must reach HiveScope');assert.equal(approvals.length,0,'Official native delegated children pin approval=never; do not override that policy');await assert.rejects(readFile(join(f.grant.writeRoot,'native-child.txt')),{code:'ENOENT'});assert.ok(JSON.stringify(f.requests).includes('the user rejected tool'));assert.ok(childCalls>=2);assert.equal(admitted,f.requests.length);assert.equal(gate.counts().active,0);
});

test('native_background_job_keeps_its_receipt_until_the_official_job_result',{timeout:90000},async t=>{
 let root;const effects=[];const f=await fixture(t,(_v,i)=>{if(i===1)return ['pwsh',{description:'Complete isolated background file fixture',command:"Start-Sleep -Milliseconds 400; Set-Content -LiteralPath '"+join(root,'candidate','background.txt').replaceAll("'","''")+"' -Value 'background'",workdir:root,run_in_background:true}];if(i===2){const job=effects.find(c=>c.name==='pwsh'&&c.op==='finish').summary.jobId;assert.ok(job);return ['job_output',{job_id:job,wait:true,timeout_ms:10000}];}return null;});root=f.root;
 const adapter=createDeepSeekAdapter({dataRoot:join(root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset:'danger-full-access',revision:0,workingDirectory:root}),nativeEffect:async(_c,call)=>effects.push(call)}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'background-turn',input:'Run and collect the background work.'}));assert.equal((await readFile(join(root,'candidate','background.txt'),'utf8')).trim(),'background');assert.equal(effects.find(c=>c.name==='pwsh'&&c.op==='finish').summary.kind,'background');assert.ok(effects.find(c=>c.name==='job_output'&&c.op==='finish').summary.status);
});

test('cancelled_native_approval_cannot_execute_after_a_late_allow_reply',{timeout:90000},async t=>{
 const f=await fixture(t,[write('late-cancelled'),null]);let entered,release;const waiting=new Promise(r=>entered=r);
 const adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true},permissionHost:{context:async()=>({conversationId:'chat-1',preset:'read-only',revision:0}),request:async()=>{entered();return new Promise(r=>release=r);}}});f.owned.adapter=adapter;
 const session=await adapter.openSession(identity),turn=collect(adapter.sendInput({session,requestId:'late-cancel',input:'Cancel while approval is pending.'})).catch(e=>e);await waiting;
 assert.equal((await adapter.cancel({session,requestId:'late-cancel'})).state,'interrupted');release({outcome:'allowed-once'});assert.equal((await turn).code,'INTERRUPTED');assert.equal((await adapter.inspectSession(session)).state,'stopped');await assert.rejects(readFile(join(f.grant.writeRoot,'late-cancelled.txt')),{code:'ENOENT'});
});

test('official_native_file_tools_edit_the_registered_copy_and_preserve_reviewed_writeback',{timeout:90000},async t=>{
 const native=await fixture(t,[['write',{file_path:'app.txt',content:'native edited private copy'}],null]);
 const f=await conversationApp(t,{capability:()=>({ready:true,model:'fixture',profile:'sdk'}),adapterFactory:({dataDir,toolHost,permissionHost,modelHost})=>createDeepSeekAdapter({dataRoot:join(dataDir,'sessions'),toolHost,permissionHost,modelHost,config:{...native.config,permissions:true}})});
 const id=(await f.create()).conversation.id,project=join(native.root,'candidate','project');await import('node:fs/promises').then(fs=>fs.mkdir(project));await writeFile(join(project,'app.txt'),'original');const connection=await f.service.local.connect(id,{clientId:'native-copy-connect',path:project,mode:'write',allowCommands:false});
 await f.service.sendMessage(id,{clientId:'native-copy-edit',text:'Edit app.txt in the connected private copy.'});await f.service.whenIdle(id);assert.equal(await readFile(join(project,'app.txt'),'utf8'),'original');const receipts=f.service.persistence.load(id).toolReceipts.map(r=>r.receipt);assert.ok(receipts.some(r=>r.native&&r.tool==='write'&&r.state==='succeeded'));
 const base='/api/conversations/'+id+'/local',drafts=(await f.request(base+'/drafts?connectionId='+connection.id)).data.drafts;assert.equal(drafts.length,1);const diff=await f.request(base+'/diff',{clientId:'native-copy-diff',connectionId:connection.id,draftId:drafts[0].id});assert.equal(diff.res.status,200);assert.equal(diff.data.changes[0].path,'app.txt');const file=await f.request(base+'/diff-file?diffId='+diff.data.id+'&path=app.txt');assert.equal(file.data.after.content,'native edited private copy');assert.equal((await f.request(base+'/apply',{clientId:'native-copy-apply',connectionId:connection.id,draftId:drafts[0].id,diffId:diff.data.id})).data.status,'applied');assert.equal(await readFile(join(project,'app.txt'),'utf8'),'native edited private copy');
});


test('an_explicit_top_level_worker_deadline_is_enforced_by_the_official_adapter',{timeout:90000},async t=>{
 const network=await fixture(t,async()=>{await new Promise(r=>setTimeout(r,500));return null;});
 const f=await conversationApp(t,{capability:()=>({ready:true,model:'fixture',profile:'sdk'}),coreOptions:{adapterFactory:undefined,turnTimeoutMs:80,config:{apiKey:network.config.apiKey,baseUrl:network.config.baseUrl,permissions:true}},adapterFactory:()=>({async openSession(r){return {...r,nativeSessionId:'policy-'+r.activationId};},async resume(r){return r;},async checkpoint(r){return r;},async close(){},async configurePermissions({session,preset}){return {preset,verified:true,profile:'sdk',nativeSessionId:session.nativeSessionId};},async *sendInput(){yield {kind:'message.completed',data:{text:'ready'}};}})});
 const id=(await f.create()).conversation.id;await f.service.permissions.change(id,{clientId:'deadline-full-access',expectedRevision:0,preset:'danger-full-access'});
 const executionId=(await f.runtime.command({commandId:'start-explicit-deadline',actor:{kind:'human',id:'user',scopeId:'deadline'},kind:'execution.start',payload:{conversationId:id,goal:'Reply briefly without tools',inputs:[],acceptance:{kind:'draft'}}})).result.executionId;
 for(let i=0;i<600;i++){const task=f.runtime.read(executionId).tasks[0];if(!['ready','queued','running'].includes(task.status))break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(f.runtime.read(executionId).tasks[0].reason,'NATIVE_TIMEOUT','The public worker deadline must reach the approval-capable official adapter');
});


test('official_SDK_exposes_complete_HiveScope_organization_and_delivery_arguments',{timeout:90000},async t=>{
 const f=await fixture(t,[]),adapter=createDeepSeekAdapter({dataRoot:join(f.root,'sessions'),toolHost:f.host,config:{...f.config,permissions:true}});f.owned.adapter=adapter;const session=await adapter.openSession(identity);await collect(adapter.sendInput({session,requestId:'schema-contract-turn',input:'Inspect only the available schema.'}));const schema=name=>f.requests[0].tools.find(t=>t.name==='mcp__hive__'+name).input_schema.properties;
 for(const key of ['kind','parentId','name','teamId','title','dependencyIds','inputs','acceptance','capabilities','writeHints'])assert.ok(schema('hive_delegate')[key],key+' must be discoverable without reading application code');
 for(const key of ['commandKind','teamId','text','requestId','requestVersion','evidenceRefs'])assert.ok(schema('hive_request')[key],key+' must describe the flat command contract');assert.ok(schema('hive_submitCandidate').paths);assert.ok(schema('hive_submitCandidate').workspaceChanges);
});


test('a_stopped_official_worker_restores_after_restart_before_it_receives_a_new_task_grant',{timeout:90000},async t=>{
 const network=await fixture(t,[]),{projectWorker,until}=await import('./helpers/project-app.mjs'),{createApp}=await import('../server/main.mjs');
 const options={capability:()=>({ready:true,model:'fixture',profile:'sdk'}),coreOptions:{adapterFactory:undefined,config:{...network.config,permissions:true}},adapterFactory:()=>({...projectWorker()({}),async configurePermissions({session,preset}){return {preset,verified:true,profile:'sdk',nativeSessionId:session.nativeSessionId};}})};
 const f=await conversationApp(t,options),id=(await f.create()).conversation.id;await f.service.permissions.change(id,{clientId:'restore-worker-full',expectedRevision:0,preset:'danger-full-access'});const executionId=(await f.runtime.command({commandId:'restore-worker-start',actor:{kind:'human',id:'user',scopeId:'restore'},kind:'execution.start',payload:{conversationId:id,goal:'Reply briefly without tools',inputs:[],acceptance:{kind:'draft'}}})).result.executionId;
 await until(()=>f.runtime.read(executionId).tasks[0].status==='awaiting_submission','official worker stops');await f.runtime.requestControl({executionId,target:{kind:'execution',id:executionId},action:'pause',commandId:'restore-worker-pause',actor:{kind:'human',id:'user',scopeId:'restore'}});await Promise.all(f.runtime.pendingControls||[]);const ref=f.runtime.read(executionId).agents[0].sessionRef;await f.app.close();
 const restored=createApp({dataDir:f.dataDir,harness:false,conversationOptions:{adapterFactory:options.adapterFactory,capability:options.capability},coreOptions:options.coreOptions});try{await restored.ready;const actual=await restored.coordinator.core.executor.adapter.resume(ref);assert.equal(actual.nativeSessionId,ref.nativeSessionId);await restored.coordinator.core.executor.adapter.checkpoint(actual);}finally{await restored.close();}
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationApp} from './helpers/conversation-app.mjs';
import {projectWorker,until} from './helpers/project-app.mjs';

test('a_leaf_worker_gets_its_delivery_role_instead_of_the_queen_first_delegation_instruction',async t=>{
 const inputs=[],f=await conversationApp(t,{coreOptions:{pollMs:10,adapterFactory:projectWorker(async({value,invoke})=>{inputs.push(value);if(!value.task.parentTaskId){const team=await invoke('hive.delegate',{kind:'team',parentId:value.context.team.id,name:'Branch',goal:'Independent branch',inputs:[]});assert.equal(team.state,'succeeded');await invoke('hive.delegate',{kind:'task',teamId:team.resultSummary.result.teamId,title:'Deliver a leaf',goal:'Deliver the assigned leaf',dependencyIds:[],inputs:[],capabilities:['file.read'],writeHints:[],acceptance:{kind:'draft'}});}return 'registered';})}});
 const id=(await f.create()).conversation.id;await f.runtime.command({commandId:'role-contract-start',actor:{kind:'human',id:'user',scopeId:'test'},kind:'execution.start',payload:{conversationId:id,goal:'Make independent work',inputs:[],acceptance:{kind:'draft'}}});await until(()=>inputs.some(v=>v.task.parentTaskId),'leaf work begins');const leaf=inputs.find(v=>v.task.parentTaskId);assert.doesNotMatch(leaf.instructions,/First register the useful independent teams/);assert.match(leaf.instructions,/assigned.*deliver|deliver.*assigned/i);
});

test('directory_listing_accepts_one_trailing_separator_without_accepting_traversal',async t=>{
 const {toolWorkspace}=await import('./helpers/tool-workspace.mjs'),{createToolHost}=await import('../server/tools/host.mjs'),f=await toolWorkspace(t),host=createToolHost({scopeRepository:new Map([['scope-1',f.grant]]),receipts:new Map()});const call=path=>host.invoke({scopeId:'scope-1',activationId:'activation-1',requestId:'listing',callId:'list-'+path,tool:'file.list',args:{path}});const listed=await call('source/');assert.equal(listed.state,'succeeded');assert.ok(listed.resultSummary.entries.some(e=>e.name==='input.txt'));assert.equal((await call('source/../')).state,'failed');
});

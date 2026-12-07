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

test('optional_empty_delegation_lists_are_normalized_without_expanding_capabilities',async t=>{
 const {startFixture}=await import('./helpers/core-runtime.mjs'),f=await startFixture(t),s=f.runtime.read(f.executionId),queen=s.agents[0],commands=f.runtime.toolCommands(()=>({kind:'agent',id:queen.id,activationId:queen.activationId,scopeId:queen.scopeId,executionId:f.executionId}));const team=(await commands['hive.delegate']({kind:'team',parentId:queen.teamId,name:'Typed delegation',goal:'Independent work',inputs:[]},{callId:'empty-list-team'})).result;const spec={kind:'task',teamId:team.teamId,title:'Minimal child',goal:'Use the declared contract',inputs:[],capabilities:['file.read'],acceptance:{kind:'draft'}};const receipt=await commands['hive.delegate'](spec,{callId:'empty-list-task'}),task=f.runtime.read(f.executionId).tasks.find(t=>t.id===receipt.result.taskId);assert.deepEqual(task.dependencyIds,[]);assert.deepEqual(task.writeHints,[]);assert.deepEqual(task.capabilities,['file.read']);await assert.rejects(commands['hive.delegate']({...spec,dependencyIds:null},{callId:'invalid-explicit-list'}),{code:'INVALID_COMMAND'});
});

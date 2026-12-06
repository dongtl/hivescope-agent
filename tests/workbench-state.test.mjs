import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCurrentWork, scopePending, reduceWorkbenchNavigation } from '../shared/workbench-state.mjs';

const works = [
  { id: 'done-new', conversationId: 'chat-a', status: 'completed', createdAt: 30 },
  { id: 'active-old', conversationId: 'chat-a', status: 'running', createdAt: 10 },
  { id: 'other', conversationId: 'chat-b', status: 'running', createdAt: 40 },
  { id: 'legacy', kind: 'run', status: 'running', createdAt: 50 },
];

test('inspection navigation retains pins and completed records without changing the composer recipient', () => {
  let state = reduceWorkbenchNavigation(undefined, {type:'context',projectId:'p',conversationId:'chat-a'});
  state = reduceWorkbenchNavigation(state, {type:'reconcile',works});
  assert.equal(state.workId,'active-old');
  state = reduceWorkbenchNavigation(state,{type:'inspect',workId:'done-new',panel:'logs',cursor:12,selection:{taskId:'task-a'}});
  state = reduceWorkbenchNavigation(state,{type:'reconcile',works:[...works,{id:'latest',conversationId:'chat-a',status:'running',createdAt:100}]});
  assert.equal(state.workId,'done-new');assert.equal(state.cursor,12);assert.equal(state.composerTarget,'');
  const previous=state;
  state=reduceWorkbenchNavigation(state,{type:'target',executionId:'active-old'});
  assert.equal(state.composerTarget,'active-old');assert.equal(previous.composerTarget,'');
  state=reduceWorkbenchNavigation(state,{type:'inspect',workId:'other',panel:'replay',cursor:8});
  assert.equal(state.composerTarget,'active-old');
  state=reduceWorkbenchNavigation(state,{type:'reconcile',works:works.filter(w=>w.id!=='other')});
  assert.equal(state.workId,'active-old');assert.equal(state.cursor,null);assert.deepEqual(state.selection,{});
});

test('project and conversation navigation restores independent views and explicit project home',()=>{
  let state=reduceWorkbenchNavigation(undefined,{type:'context',projectId:'p',conversationId:'chat-a'});
  state=reduceWorkbenchNavigation(state,{type:'inspect',workId:'done-new',panel:'chat',cursor:null});
  state=reduceWorkbenchNavigation(state,{type:'context',projectId:'p',conversationId:'chat-b'});
  assert.equal(state.workId,'');assert.equal(state.composerTarget,'');
  assert.equal(state.expanded,true,'An unseen chat retains the visible collaboration surface');
  state=reduceWorkbenchNavigation(state,{type:'home'});
  state=reduceWorkbenchNavigation(state,{type:'reconcile',works});assert.equal(state.workId,'');
  state=reduceWorkbenchNavigation(state,{type:'context',projectId:'p',conversationId:'chat-a'});
  assert.equal(state.workId,'done-new');assert.equal(state.panel,'chat');
  state=reduceWorkbenchNavigation(state,{type:'context',projectId:'other',conversationId:'chat-a'});
  assert.equal(state.workId,'');
});

test('new conversation inspection prefers its live work over a newer completed record', () => {
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-a' })?.id, 'active-old');
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-empty' }), null);
  assert.deepEqual(works.map(work => work.id), ['done-new', 'active-old', 'other', 'legacy'], 'Selection must not reorder the shared overview');
});

test('remembered completed work and explicit cross-chat pins survive incoming work', () => {
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-a', rememberedId: 'done-new' })?.id, 'done-new');
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-a', rememberedId: 'other', pinned: true })?.id, 'other');
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-a', rememberedId: 'other', pinned: false })?.id, 'active-old');
  assert.equal(selectCurrentWork(works, { conversationId: 'chat-a', rememberedId: 'deleted', pinned: true })?.id, 'active-old');
});

test('pending scope keeps project decisions out of chat and preserves explicit conversation unknowns', () => {
  const items = [
    { id: 'a', kind: 'question', conversationId: 'chat-a', actionScope: 'conversation' },
    { id: 'b', kind: 'unknown', conversationId: 'chat-b', actionScope: 'conversation' },
    { id: 'work-a', kind: 'review', conversationId: 'chat-a', executionId: 'first', actionScope: 'work' },
    { id: 'work-b', kind: 'request', conversationId: 'chat-a', executionId: 'second', actionScope: 'work' },
    { id: 'decision', kind: 'decision', conversationId: 'chat-a', actionScope: 'project' },
    { id: 'cross', kind: 'project_request', fromExecutionId: 'first', toExecutionId: 'second', actionScope: 'project' },
  ];
  assert.deepEqual(scopePending(items, { scope: 'conversation', conversationId: 'chat-a' }).map(item => item.id), ['a', 'work-a', 'work-b']);
  assert.deepEqual(scopePending(items, { scope: 'work', conversationId: 'chat-a', executionId: 'second' }).map(item => item.id), ['work-b', 'cross']);
  assert.deepEqual(scopePending(items, { scope: 'work', conversationId: 'chat-a', executionId: 'second', includeConversation: true }).map(item => item.id), ['a', 'work-b', 'cross']);
  assert.deepEqual(scopePending(items, { scope: 'conversation', conversationId: 'chat-b' }).map(item => item.id), ['b']);
  assert.deepEqual(scopePending(items, { scope: 'project' }), items);
});

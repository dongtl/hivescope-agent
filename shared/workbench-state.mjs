const endedWork = new Set(['completed', 'done', 'cancelled', 'failed', 'ended', 'deleted']);

const blankView = () => ({workId:'',pinned:false,home:false,panel:'scene',cursor:null,selection:{},composerTarget:'',expanded:false});
/** One view per project/chat. Inspection never assigns message authority. */
export function reduceWorkbenchNavigation(previous, event) {
  let state = previous || {...blankView(),projectId:'',conversationId:null,saved:{}};
  if (event.type === 'context') {
    const key = JSON.stringify([event.projectId,event.conversationId || null]);
    if (key === state.key) return state;
    const saved = {...state.saved,...(state.key?{[state.key]:Object.fromEntries(Object.keys(blankView()).map(k=>[k,state[k]]))}:{})};
    return {...blankView(),...saved[key],expanded:state.expanded,saved,key,projectId:event.projectId,conversationId:event.conversationId || null};
  }
  if (event.type === 'inspect') return {...state,workId:event.workId,pinned:true,home:false,expanded:true,panel:event.panel || state.panel,cursor:event.cursor ?? null,selection:event.selection || {}};
  if (event.type === 'home') return {...state,home:true,workId:'',pinned:false,cursor:null,selection:{},expanded:true};
  if (event.type === 'target') return {...state,composerTarget:event.executionId || ''};
  if (event.type === 'patch') return {...state,...event.value};
  if (event.type === 'reconcile') {
    const work = state.home ? null : selectCurrentWork(event.works,{conversationId:state.conversationId,rememberedId:state.workId,pinned:state.pinned});
    const workId = work?.id || '', composerTarget = event.works.some(w=>w.id===state.composerTarget&&w.conversationId===state.conversationId)?state.composerTarget:'';
    if (workId === state.workId && composerTarget === state.composerTarget) return state;
    return {...state,workId,composerTarget,...(workId!==state.workId?{cursor:null,selection:{},pinned:false}:{})};
  }
  return state;
}

/** Viewing a record never establishes a recipient or a command target. */
export function selectCurrentWork(works, { conversationId, rememberedId, pinned = false } = {}) {
  if (!Array.isArray(works)) return null;
  const remembered = rememberedId && works.find(work => work.id === rememberedId);
  if (remembered && (pinned || remembered.conversationId === conversationId)) return remembered;
  const local = works.filter(work => conversationId && work.conversationId === conversationId);
  const newest = rows => rows.reduce((best, work) => !best || (work.createdAt || 0) > (best.createdAt || 0) ? work : best, null);
  return newest(local.filter(work => !endedWork.has(work.status))) || newest(local);
}

export function scopePending(items, { scope, conversationId, executionId, includeConversation = false } = {}) {
  scope ||= executionId ? 'work' : conversationId ? 'conversation' : 'project';
  if (scope === 'project') return [...items];
  if (scope === 'conversation' && conversationId) return items.filter(item => {
    if (item.kind === 'decision') return false;
    if (item.kind === 'project_request') return [item.fromConversationId, item.toConversationId].includes(conversationId);
    return item.actionScope !== 'project' && item.conversationId === conversationId;
  });
  if (scope === 'work' && executionId) return items.filter(item => {
    if (item.kind === 'decision') return false;
    if (item.kind === 'project_request') return [item.fromExecutionId, item.toExecutionId].includes(executionId);
    return item.executionId === executionId || (includeConversation && conversationId && !item.executionId && item.actionScope === 'conversation' && item.conversationId === conversationId);
  });
  return [];
}

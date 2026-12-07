import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useState } from 'react';
import { Files, X, ArrowDownToLine, CheckCircle2, Pause, Play, CircleAlert, Radio, Maximize2, Minimize2, History } from 'lucide-react';
import { api, bytes, statusName, uid, type ExecutionSnapshot } from '../conversations/model';
import { TeamChat } from './TeamChat';
import { useExecution } from './useExecution';
import { ColonyView } from './ColonyView';
import { Timeline } from './Timeline';
import './style.css';
import './inspection.css';
import { WorkTabs, type WorkTab } from '../workspace/WorkTabs';
import { WorkSummary } from '../workspace/WorkSummary';
import { TaskBoard, MemberDirectory, CollaborationRequests, type WorkTarget } from './WorkDetails';
import {useInspection} from './useInspection';
import {RetainedView} from './RetainedView';
import {resolveWorkLink,type WorkLink} from '../../shared/work-links.mjs';
import {WorkProgress} from './WorkProgress';
import {WorkToolbar} from './WorkToolbar';
import { Diagnostics } from './Diagnostics';
import {Outputs} from './Outputs';
import {ProjectPending} from '../projects/ProjectPending';
export function ExecutionPanel({ executionId, onClose, activeTab, onTabChange,onProjectShare,embedded=false,onProjectHome,projectId,pendingHeadSeq=0,onOpenLocal,onProjectRefresh }: {
    executionId: string;
    projectId?:string;
    pendingHeadSeq?:number|string;
    onOpenLocal?:(conversationId:string,connectionId?:string)=>void;
    onProjectRefresh?:()=>Promise<void>;
    embedded?:boolean;
    onProjectHome?:()=>void;
    onClose: () => void;
    activeTab?: WorkTab;
    onTabChange?: (tab: WorkTab) => void;
    onProjectShare?:(ref:{kind:"artifact";id:string;version:number;digest:string})=>Promise<void>;
}) {
    useLocale();
    const projection = useExecution(executionId), [localTab, setLocalTab] = useState<WorkTab>('scene'), [actionError, setError] = useState(''), [large, setLarge] = useState(false), [showEvents, setShowEvents] = useState(false), [chatTeamId, setChatTeamId] = useState('all');
    const [showAttention,setShowAttention]=useState(false),[attentionCount,setAttentionCount]=useState(0);
    const tab = activeTab || localTab, setTab = onTabChange || setLocalTab;
    const [selection,setSelection]=useInspection(executionId),[trail,setTrail]=useState<{tab:WorkTab;selection:WorkLink;cursor:number|null}[]>([]),[logEvent,setLogEvent]=useState<number|undefined>(selection.eventSeq);
    const [logQuery, setLogQuery] = useState(''), [selectedTaskId, setSelectedTaskId] = useState('');
    const historical = projection.cursor !== null || tab === 'replay', refresh = projection.refresh, error = actionError || projection.error;
    useEffect(() => { if (tab === 'replay' && projection.hasHistory && projection.connection === 'online' && projection.cursor === null)
        projection.seek(projection.liveHead); }, [tab, projection.hasHistory, projection.connection, projection.cursor, projection.liveHead, projection.seek]);
    const followLive = () => { projection.followLive(); if (tab === 'replay')
        setTab('scene'); };
    const empty: ExecutionSnapshot = { execution: { id: executionId, conversationId: '', goal: tr("No work was recorded at this moment"), status: 'idle', createdAt: 0 }, teams: [], agents: [], tasks: [], requests: [], artifacts: [], artifactVersions: [], messages: [], controls: [], candidates: [], verifications: [], headSeq: 0 };
    const snapshot = projection.snapshot || (historical && projection.liveHead ? empty : null);
    const adjust = async (target?: WorkTarget, action?: string) => { if (!snapshot || historical)
        return; setError(''); try {
        await api('/executions/' + executionId + '/control', { clientId: uid(), action: action || (!target && ['paused','needs_attention'].includes(snapshot.execution.status) ? 'resume' : 'pause'), ...(target ? { target } : {}) });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    const navigate=(next:WorkTab,link:WorkLink=selection)=>{setTrail(rows=>[...rows.slice(-15),{tab,selection,cursor:projection.cursor}]);setSelection(link);setTab(next);};
    const inspect=(value:WorkLink)=>{if(snapshot)setSelection(resolveWorkLink(snapshot,projection.events,value));};
    const logs = (id: string) => { setLogQuery(id);setLogEvent(selection.eventSeq); navigate('logs'); }, task = (id: string) => { setSelectedTaskId(id); navigate('tasks',{...selection,taskId:id}); }, chat = (id: string) => { setChatTeamId(id); navigate('chat',{...selection,teamId:id==='all'?undefined:id}); };
    const back=()=>{const previous=trail.at(-1);if(!previous)return;setTrail(rows=>rows.slice(0,-1));setSelection(previous.selection);setTab(previous.tab);if(previous.cursor===null)projection.followLive();else projection.seek(previous.cursor);};
    const replay = (seq: number) => { navigate('replay',{...selection,eventSeq:seq});projection.seek(seq); };
    const review = async (candidateId: string, accepted: boolean) => { if (historical)
        return; setError(''); try {
        await api('/executions/' + executionId + '/review', { clientId: uid(), candidateId, accepted, reason: accepted ? tr("User reviewed and accepted in the workbench") : tr("User requested further changes") });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    return <aside className={'hs-execution ' + (large ? 'is-large' : '')} aria-label={tr("Collaboration details")} data-execution-id={executionId} data-work-tab={tab} data-cursor={projection.cursor ?? 'live'} data-live-head={projection.liveHead}>
    <WorkToolbar title={snapshot?.execution.goal||tr("Loading work records\u2026")} historical={historical} connection={projection.connection} large={large} onLarge={()=>setLarge(v=>!v)} onClose={onClose} onProjectHome={onProjectHome}/>{!embedded&&<header className="hs-panel-header"><div><span className="hs-eyebrow">{historical ? tr("COLLABORATION HISTORY") : tr("LIVE COLLABORATION")}</span><h2>{tr("Work inspector")}</h2></div><div className="hs-panel-header-actions"><span className={'hs-live-status ' + (historical ? 'history' : '')}><i />{historical ? tr("History #") + (projection.cursor ?? projection.liveHead) : projection.connection === 'online' ? tr("Live scene") : tr("Retrieving missing records")}</span><button className="hs-icon" aria-label={large ? tr("Collapse work area") : tr("Expand work area")} onClick={() => setLarge(v => !v)}>{large ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button><button className="hs-icon" aria-label={tr("Close collaboration details")} onClick={onClose}><X size={19}/></button></div></header>}
    {error && <p className="hs-error" role="alert">{systemText(error)}</p>}
    {historical && <div className="hs-history-banner"><Radio size={14}/><span>{tr("Viewing history. Live has reached #")}{projection.liveHead}{projection.cursor!==null&&<small> · {tr("Live added {0} events",[projection.liveHead-projection.cursor])}</small>}{tr(". The historical inspector is read-only; the main conversation can still discuss current work.")}</span><button onClick={followLive}>{tr("Return to live")}</button></div>}
    {!snapshot ? <div className="hs-empty">{tr("Loading collaboration records\u2026")}</div> : <>
      <div className="hs-panel-content">
      <WorkProgress view={projection.view} snapshot={snapshot} historical={historical} attentionCount={historical?undefined:attentionCount} onAttention={()=>setShowAttention(v=>!v)} onPause={()=>void adjust()}/><details className="hu-objective"><summary>{tr("Full work objective")}</summary><WorkSummary title={tr("Work objective")} goal={snapshot.execution.goal}><span className={'hs-badge ' + snapshot.execution.status}>{statusName(snapshot.execution.status)}</span><button className="hs-quiet" disabled={historical || ['completed', 'cancelled', 'quiescing'].includes(snapshot.execution.status)} onClick={() => void adjust()}>{['paused','needs_attention'].includes(snapshot.execution.status) ? <Play size={13}/> : <Pause size={13}/>}{['paused','needs_attention'].includes(snapshot.execution.status) ? tr("Resume work") : tr("Pause work")}</button></WorkSummary></details>{snapshot.execution.mode==='discussion'&&snapshot.execution.discussion?.outcome==='partial'&&<div className="hs-notice"><p>{tr('Some perspectives did not finish. Their partial summary remains recorded.')}</p>{snapshot.tasks.filter(t=>['blocked','failed'].includes(t.status)).map(t=><button className="hs-outline" key={t.id} disabled={historical} onClick={()=>void api('/executions/'+executionId+'/discussion/retry',{clientId:uid(),taskId:t.id}).then(refresh).catch(e=>setError(e.message))}>{tr('Retry perspective {0}',[t.title])}</button>)}</div>}
      {!projection.hasHistory && projection.connection === 'online' && <div className="hs-notice">{tr("This older work retains only its current organization view. Member states absent from historical events are not fabricated.")}</div>}
      {projectId&&<div className={'hu-attention-drawer '+(showAttention&&!historical?'is-open':'')}><div hidden={!showAttention||historical}><ProjectPending projectId={projectId} headSeq={pendingHeadSeq+':'+projection.liveHead} scope="work" executionId={executionId} disabled={historical} onCount={setAttentionCount} onRefresh={async()=>{await refresh();await onProjectRefresh?.();}} onInspect={id=>{if(id===executionId)setTab('logs');}} onOpenLocal={onOpenLocal||(()=>{})}/></div></div>}
      <WorkTabs compact={embedded} value={tab} onChange={next => { setTab(next); if (next === 'logs')
            setLogQuery(''); }}/>
      {(selection.teamId||selection.agentId||selection.taskId||selection.messageId||selection.eventSeq)&&<div className="hu-context" aria-label={tr('Inspection context')}><div>{trail.length>0&&<button aria-label={tr('Back to previous view')} onClick={back}>←</button>}<button onClick={()=>setTab('scene')}>{tr('Hive scene')}</button>{selection.teamId&&<span>/ {snapshot.teams.find(t=>t.id===selection.teamId)?.name||selection.teamId}</span>}{selection.agentId&&<span>/ {snapshot.agents.find(a=>a.id===selection.agentId)?.name||selection.agentId}</span>}{selection.taskId&&<span>/ {snapshot.tasks.find(t=>t.id===selection.taskId)?.title||selection.taskId}</span>}{selection.messageId&&<span>/ {tr('Message')} {selection.messageId.slice(-6)}</span>}{selection.eventSeq&&<span>/ #{selection.eventSeq}</span>}</div><div><button onClick={()=>chat(selection.teamId||'all')}>{tr('Team chat')}</button><button onClick={()=>logs(selection.agentId||selection.taskId||selection.teamId||'')}>{tr('Related logs')}</button>{selection.eventSeq&&<button disabled={!projection.hasHistory} onClick={()=>replay(selection.eventSeq!)}>{tr('Replay this event')}</button>}</div></div>}
      <div className="hs-execution-view"><RetainedView active={tab==='chat'}><TeamChat executionId={executionId} snapshot={snapshot} refresh={refresh} historical={historical} initialTeamId={chatTeamId} initialMessageId={selection.messageId} onInspect={value=>{if(snapshot){const link=resolveWorkLink(snapshot,projection.events,value);setLogQuery('');setLogEvent(link.eventSeq);navigate('logs',link);}}}/></RetainedView><RetainedView active={tab==='tasks'}><TaskBoard snapshot={snapshot} historical={historical} onControl={(action, target) => void adjust(target, action)} onLogs={logs} initialTaskId={selectedTaskId}/></RetainedView><RetainedView active={tab==='members'}><MemberDirectory snapshot={snapshot} historical={historical} onControl={(action, target) => void adjust(target, action)} onLogs={logs} onChat={chat} onTask={task}/></RetainedView><RetainedView active={tab==='requests'}><CollaborationRequests snapshot={snapshot} historical={historical} refresh={refresh} onLogs={logs} onChat={chat}/></RetainedView><RetainedView active={tab==='logs'}><Diagnostics snapshot={snapshot} events={projection.events} cursor={projection.cursor} connection={projection.connection} onReplay={replay} onTask={task} initialQuery={logQuery} canReplay={projection.hasHistory} initialEventSeq={logEvent} onMessage={messageId=>{const link=resolveWorkLink(snapshot,projection.events,{messageId});setChatTeamId(link.teamId||'all');navigate('chat',link);}}/></RetainedView><RetainedView active={tab==='files'}><Outputs snapshot={snapshot} historical={historical} onReview={(id,accepted)=>void review(id,accepted)} onLogs={logs} onOpenLocal={onOpenLocal} onProjectShare={onProjectShare}/></RetainedView><RetainedView active={['scene','replay'].includes(tab)}>{tab === 'replay' && <div className="hs-replay-heading"><History size={19}/><div><h3>{tr("Collaboration replay")}</h3><p>{projection.hasHistory ? tr("Choose a time or play events to inspect team collaboration.") : tr("The original events do not contain reconstructable organization history.")}</p></div></div>}<ColonyView view={projection.view} snapshot={snapshot} large={large} onLarge={() => setLarge(v => !v)} onShowMembers={() => setTab('members')} historical={historical} onControl={target => void adjust(target)} onChat={chat} onLogs={logs} selection={selection} onSelect={inspect}/></RetainedView></div>
      </div>
      {projection.hasHistory && <Timeline events={projection.events} liveHead={projection.liveHead} cursor={projection.cursor} seek={projection.seek} followLive={followLive} showEvents={showEvents} onShowEvents={() => setShowEvents(v => !v)}/>}
    </>}
  </aside>;
}

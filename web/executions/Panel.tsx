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
import { Diagnostics } from './Diagnostics';
export function ExecutionPanel({ executionId, onClose, activeTab, onTabChange,onProjectShare }: {
    executionId: string;
    onClose: () => void;
    activeTab?: WorkTab;
    onTabChange?: (tab: WorkTab) => void;
    onProjectShare?:(ref:{kind:"artifact";id:string;version:number;digest:string})=>Promise<void>;
}) {
    useLocale();
    const projection = useExecution(executionId), [localTab, setLocalTab] = useState<WorkTab>('scene'), [actionError, setError] = useState(''), [large, setLarge] = useState(false), [showEvents, setShowEvents] = useState(false), [chatTeamId, setChatTeamId] = useState('all');
    const tab = activeTab || localTab, setTab = onTabChange || setLocalTab;
    const [logQuery, setLogQuery] = useState(''), [selectedTaskId, setSelectedTaskId] = useState('');
    const historical = projection.cursor !== null || tab === 'replay', refresh = projection.refresh, error = actionError || projection.error;
    useEffect(() => { if (tab === 'replay' && projection.hasHistory && projection.connection === 'online' && projection.cursor === null)
        projection.seek(projection.liveHead); }, [tab, projection.hasHistory, projection.connection, projection.cursor, projection.liveHead, projection.seek]);
    const followLive = () => { projection.followLive(); if (tab === 'replay')
        setTab('scene'); };
    const empty: ExecutionSnapshot = { execution: { id: executionId, conversationId: '', goal: tr("No work was recorded at this moment"), status: 'idle', createdAt: 0 }, teams: [], agents: [], tasks: [], requests: [], artifacts: [], artifactVersions: [], messages: [], controls: [], candidates: [], verifications: [], headSeq: 0 };
    const snapshot = projection.snapshot || (historical && projection.liveHead ? empty : null);
    const published = snapshot?.artifacts.filter(a => a.verified && a.status === 'published' && !a.workspaceDelta) || [], past = snapshot?.artifactVersions.filter(v => v.verified && !v.workspaceDelta && !published.some(a => a.id === v.artifactId && a.version === v.artifactVersion)) || [];
    const adjust = async (target?: WorkTarget, action?: string) => { if (!snapshot || historical)
        return; setError(''); try {
        await api('/executions/' + executionId + '/control', { clientId: uid(), action: action || (!target && snapshot.execution.status === 'paused' ? 'resume' : 'pause'), ...(target ? { target } : {}) });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    const logs = (id: string) => { setLogQuery(id); setTab('logs'); }, task = (id: string) => { setSelectedTaskId(id); setTab('tasks'); }, chat = (id: string) => { setChatTeamId(id); setTab('chat'); };
    const replay = (seq: number) => { projection.seek(seq); setTab('replay'); };
    const review = async (candidateId: string, accepted: boolean) => { if (historical)
        return; setError(''); try {
        await api('/executions/' + executionId + '/review', { clientId: uid(), candidateId, accepted, reason: accepted ? tr("User reviewed and accepted in the workbench") : tr("User requested further changes") });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    return <aside className={'hs-execution ' + (large ? 'is-large' : '')} aria-label={tr("Collaboration details")} data-execution-id={executionId} data-cursor={projection.cursor ?? 'live'} data-live-head={projection.liveHead}>
    <header className="hs-panel-header"><div><span className="hs-eyebrow">{historical ? tr("COLLABORATION HISTORY") : tr("LIVE COLLABORATION")}</span><h2>{tr("Work inspector")}</h2></div><div className="hs-panel-header-actions"><span className={'hs-live-status ' + (historical ? 'history' : '')}><i />{historical ? tr("History #") + (projection.cursor ?? projection.liveHead) : projection.connection === 'online' ? tr("Live scene") : tr("Retrieving missing records")}</span><button className="hs-icon" aria-label={large ? tr("Collapse work area") : tr("Expand work area")} onClick={() => setLarge(v => !v)}>{large ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button><button className="hs-icon" aria-label={tr("Close collaboration details")} onClick={onClose}><X size={19}/></button></div></header>
    {error && <p className="hs-error" role="alert">{systemText(error)}</p>}
    {historical && <div className="hs-history-banner"><Radio size={14}/><span>{tr("Viewing history. Live has reached #")}{projection.liveHead}{tr(". The historical inspector is read-only; the main conversation can still discuss current work.")}</span><button onClick={followLive}>{tr("Return to live")}</button></div>}
    {!snapshot ? <div className="hs-empty">{tr("Loading collaboration records\u2026")}</div> : <>
      <div className="hs-panel-content">
      <WorkSummary title={tr("Work objective")} goal={snapshot.execution.goal}><span className={'hs-badge ' + snapshot.execution.status}>{statusName(snapshot.execution.status)}</span><button className="hs-quiet" disabled={historical || ['completed', 'cancelled', 'quiescing'].includes(snapshot.execution.status)} onClick={() => void adjust()}>{snapshot.execution.status === 'paused' ? <Play size={13}/> : <Pause size={13}/>}{snapshot.execution.status === 'paused' ? tr("Resume work") : tr("Pause work")}</button></WorkSummary>{snapshot.execution.mode==='discussion'&&snapshot.execution.discussion?.outcome==='partial'&&<div className="hs-notice"><p>{tr('Some perspectives did not finish. Their partial summary remains recorded.')}</p>{snapshot.tasks.filter(t=>['blocked','failed'].includes(t.status)).map(t=><button className="hs-outline" key={t.id} disabled={historical} onClick={()=>void api('/executions/'+executionId+'/discussion/retry',{clientId:uid(),taskId:t.id}).then(refresh).catch(e=>setError(e.message))}>{tr('Retry perspective {0}',[t.title])}</button>)}</div>}
      {!projection.hasHistory && projection.connection === 'online' && <div className="hs-notice">{tr("This older work retains only its current organization view. Member states absent from historical events are not fabricated.")}</div>}
      <WorkTabs value={tab} onChange={next => { setTab(next); if (next === 'logs')
            setLogQuery(''); }}/>
      <div className="hs-execution-view">{tab === 'chat' ? <TeamChat executionId={executionId} snapshot={snapshot} refresh={refresh} historical={historical} initialTeamId={chatTeamId}/> : tab === 'tasks' ? <TaskBoard snapshot={snapshot} historical={historical} onControl={(action, target) => void adjust(target, action)} onLogs={logs} initialTaskId={selectedTaskId}/> : tab === 'members' ? <MemberDirectory snapshot={snapshot} historical={historical} onControl={(action, target) => void adjust(target, action)} onLogs={logs} onChat={chat} onTask={task}/> : tab === 'requests' ? <CollaborationRequests snapshot={snapshot} historical={historical} refresh={refresh} onLogs={logs} onChat={chat}/> : tab === 'logs' ? <Diagnostics snapshot={snapshot} events={projection.events} cursor={projection.cursor} connection={projection.connection} onReplay={replay} onTask={task} initialQuery={logQuery} canReplay={projection.hasHistory}/> : tab === 'files' ? <div className="hs-results"><h3>{tr("Published outputs")}<span>{published.length}</span></h3>{!published.length && <div className="hs-empty"><Files size={30}/><p>{tr("No accepted files satisfy the current requirements yet.")}</p></div>}
        {published.map(a => <div className="hs-result" key={a.id}><CheckCircle2 size={19}/><div><strong>{a.path}</strong><span>{tr("Version ")}{a.version}{tr(" \u00B7")}{bytes(a.size)}{tr("\u00B7 Passed the agreed checks")}</span><small>{snapshot.verifications.find(v => v.id === a.verificationId)?.verifierId === 'human' ? tr("Accepted by human review") : snapshot.tasks.find(t => t.id === a.taskId)?.acceptance.description}</small></div>{onProjectShare&&<button className="hp-text-button" aria-label={tr('Share {0} with project',[a.path])} onClick={()=>void onProjectShare({kind:'artifact',id:a.id,version:a.version,digest:a.digest}).catch(e=>setError(e.message))}>{tr('Share with project')}</button>}<a aria-label={tr("Download ") + a.path} href={'/api/executions/' + executionId + '/artifacts/' + a.id + '?version=' + a.version}><ArrowDownToLine size={17}/></a></div>)}
        {!!past.length && <><h3>{tr("Historical outputs \u00B7 Do not satisfy current requirements")}</h3>{past.map(a => <div className="hs-result-history" key={a.id}><div><strong>{a.path}</strong><small>{tr("Historical version ")}{a.artifactVersion}{tr(" \u00B7")}{bytes(a.size)}</small></div><a aria-label={tr("Download historical {0}, version {1}", [a.path, a.artifactVersion])} href={'/api/executions/' + executionId + '/artifacts/' + a.artifactId + '?version=' + a.artifactVersion}><ArrowDownToLine size={16}/></a></div>)}</>}
        {snapshot.candidates.filter(c => c.status === 'published' && c.localChangeSet).map(c => <div className="hs-result" key={c.id}><CheckCircle2 size={19}/><div><strong>{tr("Project changes accepted")}</strong>{c.localChangeSet!.ownChanges.map(change => <small key={change.path}>{change.action === 'delete' ? tr("Delete") : change.action === 'add' ? tr("Add") : tr("Modify")} · {change.path}</small>)}<span>{tr("Check original-directory writeback status in Local workspace.")}</span></div></div>)}<h3>{tr("Unpublished candidates and pending reviews")}</h3>{snapshot.candidates.filter(c => c.status !== 'published').slice(-12).map(c => { const verification = snapshot.verifications.filter(v => v.candidateId === c.id).at(-1); return <div className="hs-candidate" key={c.id}><div><CircleAlert size={15}/><strong>{statusName(c.status)}</strong><span>{c.id.slice(-8)}</span></div>{c.files.filter(f => !f.workspaceDelta).map(f => <a key={f.path} href={'/api/executions/' + executionId + '/candidates/' + c.id + '?path=' + encodeURIComponent(f.path)}>{f.path}<ArrowDownToLine size={12}/></a>)}{c.localChangeSet?.ownChanges.map(change => <p key={change.path}>{change.action === 'delete' ? tr("Delete") : change.action === 'add' ? tr("Add") : tr("Modify")} · {change.path}</p>)}{verification?.result.error && <p>{verification.result.error}</p>}{verification?.verifierId === 'human' && c.status === 'unverified' && <div className="hs-review-actions"><button disabled={historical} onClick={() => void review(c.id, true)}>{tr("Review and accept")}</button><button disabled={historical} onClick={() => void review(c.id, false)}>{tr("Request changes")}</button></div>}</div>; })}
      </div> : <>{tab === 'replay' && <div className="hs-replay-heading"><History size={19}/><div><h3>{tr("Collaboration replay")}</h3><p>{projection.hasHistory ? tr("Choose a time or play events to inspect team collaboration.") : tr("The original events do not contain reconstructable organization history.")}</p></div></div>}<ColonyView view={projection.view} snapshot={snapshot} large={large} onLarge={() => setLarge(v => !v)} onShowMembers={() => setTab('members')} historical={historical} onControl={target => void adjust(target)} onChat={chat}/></>}</div>
      </div>
      {projection.hasHistory && ['scene', 'replay'].includes(tab) && <Timeline events={projection.events} liveHead={projection.liveHead} cursor={projection.cursor} seek={projection.seek} followLive={followLive} showEvents={showEvents} onShowEvents={() => setShowEvents(v => !v)}/>}
    </>}
  </aside>;
}

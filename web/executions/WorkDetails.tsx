import {Markdown} from '../Markdown';
import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { Search, Pause, Play, ArrowRight, UsersRound, GitBranch, ScrollText, ListChecks } from 'lucide-react';
import { clock, reasonName, statusName, type ExecutionSnapshot } from '../conversations/model';
import { RequestAnswer } from './TeamChat';
export type WorkTarget = {
    kind: string;
    id: string;
};
const roles: Record<string, string> = { get native(){ return tr('Native child agent'); }, get queen() {
        return tr("Queen");
    }, get lead() {
        return tr("Team lead");
    }, get worker() {
        return tr("Worker agent");
    }, get verifier() {
        return tr("Verifier agent");
    }, get scout() {
        return tr("Scout agent");
    }, get guard() {
        return tr("Guardian agent");
    }, get coordinator() {
        return tr("Coordinator agent");
    } };
export const businessTasks = (snapshot: ExecutionSnapshot) => snapshot.tasks.filter(t => !['team_chat', 'coordination','project_coordination'].includes(t.purpose || ''));
export const attentionTasks = (snapshot: ExecutionSnapshot) => businessTasks(snapshot).filter(t => ['blocked', 'failed', 'unknown', 'waiting_human', 'waiting_collaboration', 'conflict', 'unverified', 'awaiting_submission'].includes(t.status));
export function ListPager({ page, count, size = 40, onPage }: {
    page: number;
    count: number;
    size?: number;
    onPage: (n: number) => void;
}) { useLocale(); return count > size ? <div className="hs-list-pager"><span>{tr("Total {0} · Page {1}", [count, page + 1])}</span><button disabled={!page} onClick={() => onPage(page - 1)}>{tr("Previous page")}</button><button disabled={(page + 1) * size >= count} onClick={() => onPage(page + 1)}>{tr("Next page")}</button></div> : null; }
export function TaskBoard({ snapshot, historical, onControl, onLogs, initialTaskId = '' }: {
    snapshot: ExecutionSnapshot;
    historical: boolean;
    onControl: (action: string, target: WorkTarget) => void;
    onLogs: (id: string) => void;
    initialTaskId?: string;
}) {
    useLocale();
    const [query, setQuery] = useState(''), [status, setStatus] = useState('all'), [purpose, setPurpose] = useState('business'), [selected, setSelected] = useState(initialTaskId), [page, setPage] = useState(0);
    const detail = useRef<HTMLDivElement>(null);
    useEffect(() => { if (initialTaskId)
        setSelected(initialTaskId); }, [initialTaskId]);
    useEffect(() => { if (selected)
        detail.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' }); }, [selected]);
    const attentionIds = new Set(attentionTasks(snapshot).map(t => t.id));
    const filtered = snapshot.tasks.filter(t => (purpose === 'all' || purpose === 'business' && !['team_chat', 'coordination','project_coordination'].includes(t.purpose || '') || purpose === 'internal' && ['team_chat', 'coordination','project_coordination'].includes(t.purpose || '')) && (status === 'all' || status === 'attention' && attentionIds.has(t.id) || t.status === status) && (t.title + ' ' + t.id + ' ' + t.goal + ' ' + reasonName(t.reason)).toLowerCase().includes(query.toLowerCase()));
    const index = Math.min(page, Math.max(0, Math.ceil(filtered.length / 40) - 1)), task = snapshot.tasks.find(t => t.id === selected), business = businessTasks(snapshot);
    const ownControl = task ? [...snapshot.controls].reverse().find(c => c.target.kind === 'task' && c.target.id === task.id) : undefined;
    return <section className="hs-inspection-page"><div className="hs-inspection-heading"><div><ListChecks size={20}/><h3>{tr("Task list")}</h3></div><span>{business.filter(t => t.status === 'done' && t.outputVerified).length} / {business.length}{tr(" works accepted")}</span></div><p className="hs-inspection-caption">{tr("Work, communication and coordination are recorded separately. Inspect dependencies, owners and actual acceptance states.")}</p>
    <div className="hs-inspection-filters"><label className="hs-search"><Search size={14}/><input aria-label={tr("Search tasks")} placeholder={tr("Search tasks, IDs or blocking reasons")} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/></label><select aria-label={tr("Task category")} value={purpose} onChange={e => { setPurpose(e.target.value); setPage(0); }}><option value="business">{tr("Business tasks")}</option><option value="internal">{tr("Communication and coordination")}</option><option value="all">{tr("All tasks")}</option></select><select aria-label={tr("Task status")} value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="all">{tr("All statuses")}</option><option value="attention">{tr("Attention needed")}</option>{[...new Set(snapshot.tasks.map(t => t.status))].map(s => <option value={s} key={s}>{statusName(s)}</option>)}</select></div>
    <div className="hs-inspection-list">{filtered.slice(index * 40, index * 40 + 40).map(t => <button key={t.id} data-task-row={t.id} className={'hs-inspection-row ' + (selected === t.id ? 'selected' : '')} onClick={() => setSelected(t.id)}><i className={'hs-state-dot ' + t.status}/><div><strong>{t.title}</strong><p>{snapshot.teams.find(team => team.id === t.teamId)?.name} · {snapshot.agents.find(a => a.id === t.ownerId)?.name || tr("No owner assigned yet")}</p></div><span className={'hs-badge ' + t.status}>{statusName(t.status)}</span></button>)}{!filtered.length && <div className="hs-empty">{tr("No matching tasks.")}</div>}</div><ListPager page={index} count={filtered.length} onPage={setPage}/>
    {task && <div className="hs-entity-detail" ref={detail}><div className="hs-detail-heading"><h3>{tr("Task details")}</h3><button aria-label={tr("View this task's logs")} onClick={() => onLogs(task.id)}><ScrollText size={13}/>{tr("Related logs")}</button></div><h4>{task.title}</h4><p>{task.goal}</p><dl><dt>{tr("Status")}</dt><dd>{statusName(task.status)}{task.held ? tr(" \u00B7 Pause control present") : ''}</dd><dt>{tr("Requirements version")}</dt><dd>{tr("Version {0}", [task.taskVersion])}</dd><dt>{tr("Owner")}</dt><dd>{snapshot.agents.find(a => a.id === task.ownerId)?.name || tr("Unassigned")}</dd><dt>{tr("Assigned team")}</dt><dd>{snapshot.teams.find(t => t.id === task.teamId)?.name || task.teamId}</dd><dt>{tr("Current reason")}</dt><dd>{reasonName(task.reason) || tr("No additional reason recorded")}{task.cancelledDependencyIds?.map(id=><button className="hs-inline-link" key={id} onClick={()=>setSelected(id)}>{snapshot.tasks.find(t=>t.id===id)?.title||id}<ArrowRight size={11}/></button>)}{task.finishReason&&<code> · {task.finishReason}</code>}</dd><dt>{tr("Acceptance contract")}</dt><dd>{task.acceptance?.description || task.acceptance?.verifierId || tr("No acceptance contract yet")}</dd><dt>{tr("Acceptance result")}</dt><dd>{task.outputVerified ? tr("An accepted delivery is available") : tr("No accepted delivery for the current version")}</dd><dt>{tr("Dependency tasks")}</dt><dd>{task.dependencyIds?.length ? task.dependencyIds.map(id => <button className="hs-inline-link" key={id} onClick={() => setSelected(id)}>{snapshot.tasks.find(t => t.id === id)?.title || id}<ArrowRight size={11}/></button>) : tr("Can progress independently")}</dd><dt>{tr("Task ID")}</dt><dd><code>{task.id}</code></dd></dl>
      {!['done', 'cancelled'].includes(task.status) && <div className="hs-detail-actions">{(ownControl?.action === 'pause' && ownControl.state === 'settled'||['blocked','awaiting_submission'].includes(task.status)) ? <button disabled={historical || task.status === 'unknown'} onClick={() => onControl('resume', { kind: 'task', id: task.id })}><Play size={13}/>{tr("Resume this task")}</button> : <button disabled={historical || ['quiescing', 'unknown'].includes(task.status) || task.held} onClick={() => onControl('pause', { kind: 'task', id: task.id })}><Pause size={13}/>{tr("Pause this task")}</button>}<small>{tr("Controls only the selected task and its subordinate work.")}</small></div>}
    </div>}
  </section>;
}
export function MemberDirectory({ snapshot, historical, onControl, onLogs, onChat, onTask }: {
    snapshot: ExecutionSnapshot;
    historical: boolean;
    onControl: (action: string, target: WorkTarget) => void;
    onLogs: (id: string) => void;
    onChat: (id: string) => void;
    onTask: (id: string) => void;
}) {
    useLocale();
    const [query, setQuery] = useState(''), [teamId, setTeamId] = useState('all'), [status, setStatus] = useState('all'), [selected, setSelected] = useState(''), [page, setPage] = useState(0);
    const memberDetail = useRef<HTMLDivElement>(null);
    useEffect(() => { if (selected)
        memberDetail.current?.scrollIntoView({ block: 'start', behavior: 'auto' }); }, [selected]);
    const members = snapshot.agents.filter(a => (teamId === 'all' || a.teamId === teamId) && (status === 'all' || a.status === status) && (a.name + ' ' + a.id + ' ' + (roles[a.role] || a.role)).toLowerCase().includes(query.toLowerCase()));
    const index = Math.min(page, Math.max(0, Math.ceil(members.length / 40) - 1)), agent = snapshot.agents.find(a => a.id === selected), team = snapshot.teams.find(t => t.id === agent?.teamId);
    const active = snapshot.agents.filter(a => !['retired', 'lost', 'quarantined'].includes(a.status)).length;
    const ownControl = team ? [...snapshot.controls].reverse().find(c => c.target.kind === 'team' && c.target.id === team.id) : undefined, ownPause = ownControl?.action === 'pause' && ownControl.state === 'settled';
    const ancestorPaused = (() => { if (snapshot.execution.status === 'paused')
        return true; let parent = team?.parentId; const seen = new Set<string>(); while (parent && !seen.has(parent)) {
        seen.add(parent);
        const t = snapshot.teams.find(t => t.id === parent);
        if (t?.status === 'paused')
            return true;
        parent = t?.parentId;
    } return false; })();
    const controlPending = !!ownControl && ownControl.state !== 'settled', inheritedPause = team?.status === 'paused' && !ownPause;
    return <section className="hs-inspection-page"><div className="hs-inspection-heading"><div><UsersRound size={20}/><h3>{tr("Members")}</h3></div><span>{snapshot.agents.length}{tr(" logical members \u00B7 ")}{active}{tr(" not exited")}</span></div><p className="hs-inspection-caption">{tr("Member identity and model calls are recorded separately. Exited members remain in the roster.")}</p><div className="hs-inspection-filters"><label className="hs-search"><Search size={14}/><input aria-label={tr("Search members")} placeholder={tr("Search members, roles or IDs")} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/></label><select aria-label={tr("Member team")} value={teamId} onChange={e => { setTeamId(e.target.value); setPage(0); }}><option value="all">{tr("All teams")}</option>{snapshot.teams.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}</select><select aria-label={tr("Member status")} value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="all">{tr("All statuses")}</option>{[...new Set(snapshot.agents.map(a => a.status))].map(s => <option key={s} value={s}>{statusName(s)}</option>)}</select></div>
    <div className="hs-inspection-list">{members.slice(index * 40, index * 40 + 40).map(a => <button data-member-row={a.id} key={a.id} className={'hs-inspection-row ' + (selected === a.id ? 'selected' : '')} onClick={() => setSelected(a.id)}><span className="hs-member-symbol">{a.name.slice(0, 1)}</span><div><strong>{a.name}</strong><p>{roles[a.role] || a.role} · {snapshot.teams.find(t => t.id === a.teamId)?.name}</p></div><span className={'hs-badge ' + a.status}>{statusName(a.status)}</span></button>)}</div><ListPager page={index} count={members.length} onPage={setPage}/>{!members.length && <div className="hs-empty">{tr("No matching members.")}</div>}
    {agent && <div className="hs-entity-detail" ref={memberDetail}><div className="hs-detail-heading"><h3>{tr("Member details")}</h3><button onClick={() => onLogs(agent.parentAgentId||agent.id)}><ScrollText size={13}/>{tr("Related logs")}</button></div><h4>{agent.name}</h4>{agent.observedNative&&<p>{tr('This helper runs inside an official Harness session. Its lifecycle is observed; project work and delivery remain owned by its parent task.')}</p>}<dl><dt>{tr("Role")}</dt><dd>{roles[agent.role] || agent.role}</dd><dt>{tr("Status")}</dt><dd>{statusName(agent.status)}</dd><dt>{tr("Team")}</dt><dd>{team?.name}</dd><dt>{tr("Joined at")}</dt><dd>{clock(agent.createdAt)}</dd><dt>{tr("Exited at")}</dt><dd>{clock(agent.retiredAt || agent.lostAt)}</dd><dt>{tr("Exit or failure reason")}</dt><dd>{reasonName(agent.retiredReason || agent.reason) || tr("No additional record")}</dd><dt>{tr("Member ID")}</dt><dd><code>{agent.id}</code></dd><dt>{tr("Related task")}</dt><dd>{snapshot.tasks.filter(t => t.ownerId === agent.id || t.id === agent.taskId).map(t => <button key={t.id} className="hs-inline-link" onClick={() => onTask(t.id)}>{t.title}<ArrowRight size={11}/></button>)}</dd></dl><div className="hs-detail-actions"><button onClick={() => onChat(agent.teamId)}>{tr("Open team chat")}</button>{team && <button disabled={historical || controlPending || inheritedPause} onClick={() => onControl(ownPause ? 'resume' : 'pause', { kind: 'team', id: team.id })}>{controlPending ? tr("Control not yet settled") : inheritedPause ? tr("Paused by parent") : ownPause ? ancestorPaused ? tr("Release this team's pause") : tr("Resume team") : tr("Pause team")}</button>}</div></div>}
  </section>;
}
const requestNames: Record<string, string> = { get help() {
        return tr("Request assistance");
    }, get clarify() {
        return tr("Clarify requirements");
    }, get replan() {
        return tr("Revise plan");
    }, get resources() {
        return tr("Request resources");
    }, get share() {
        return tr("Share sources");
    }, get human() {
        return tr("Request human answer");
    }, get review() {
        return tr("Request review");
    } };
export function CollaborationRequests({ snapshot, historical, refresh, onLogs, onChat }: {
    snapshot: ExecutionSnapshot;
    historical: boolean;
    refresh: () => Promise<void>;
    onLogs: (id: string) => void;
    onChat: (id: string) => void;
}) {
    useLocale();
    const [status, setStatus] = useState('all'), [page, setPage] = useState(0), requests = snapshot.requests.filter(r => status === 'all' || r.status === status), index = Math.min(page, Math.max(0, Math.ceil(requests.length / 40) - 1));
    return <section className="hs-inspection-page"><div className="hs-inspection-heading"><div><GitBranch size={20}/><h3>{tr("Collaboration requests")}</h3></div><span>{snapshot.requests.length}{tr(" requests")}</span></div><p className="hs-inspection-caption">{tr("Inspect requests between teams, actual responses and questions that still need your input.")}</p><div className="hs-inspection-filters"><select aria-label={tr("Collaboration request status")} value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="all">{tr("All statuses")}</option>{[...new Set(snapshot.requests.map(r => r.status))].map(s => <option key={s} value={s}>{statusName(s)}</option>)}</select></div>{!requests.length && <div className="hs-empty"><GitBranch size={30}/><p>{tr("No collaboration requests in this category.")}</p></div>}{requests.slice(index * 40, index * 40 + 40).map(r => <article className="hs-request-detail" key={r.id}><header><strong>{requestNames[r.requestKind] || r.requestKind}</strong><span className={'hs-badge ' + r.status}>{statusName(r.status)}</span></header><div className="hs-request-path"><button onClick={() => onChat(r.fromTeamId)}>{snapshot.teams.find(t => t.id === r.fromTeamId)?.name || r.fromTeamId}</button><ArrowRight size={13}/><button onClick={() => onChat(r.toTeamId)}>{snapshot.teams.find(t => t.id === r.toTeamId)?.name || r.toTeamId}</button></div><Markdown text={r.message}/>{r.question && <Markdown text={r.question}/>}{r.response && <blockquote>{r.response.message}</blockquote>}<footer><span>{clock(r.createdAt)}</span><button onClick={() => onLogs(r.id)}><ScrollText size={12}/>{tr("Related logs")}</button></footer>{!('external' in r && r.external)&&['blocked', 'escalated'].includes(r.status) && <RequestAnswer executionId={snapshot.execution.id} requestId={r.id} historical={historical} refresh={refresh}/>}</article>)}<ListPager page={index} count={requests.length} onPage={setPage}/></section>;
}

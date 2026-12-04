import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Focus, CircleAlert, Users, Network, Hexagon, Pause, ArrowRight, CheckCheck, Radio } from 'lucide-react';
import { detailAgents, type ExecutionViewState } from '../../shared/core-projection.mjs';
import { statusName, reasonName, type Agent, type ExecutionSnapshot, type Team } from '../conversations/model';
const roleName: Record<string, string> = { get queen() {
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
const point = (index: number) => index === 0 ? { x: 500, y: 95 } : { x: 170 + (index - 1) % 3 * 330, y: 320 + Math.floor((index - 1) / 3) * 225 };
const hex = 'M 0 -9 L 8 -4.5 L 8 4.5 L 0 9 L -8 4.5 L -8 -4.5 Z';
export function ColonyView({ view, snapshot, large, onLarge, historical, onControl, onChat, onShowMembers }: {
    view: ExecutionViewState;
    snapshot: ExecutionSnapshot;
    large: boolean;
    onLarge: () => void;
    historical: boolean;
    onControl: (target: {
        kind: string;
        id: string;
    }) => void;
    onChat: (teamId: string) => void;
    onShowMembers: () => void;
}) {
    useLocale();
    const [selectedTeam, selectTeam] = useState<string | null>(null), [selectedAgent, selectAgent] = useState<string | null>(null), [exceptions, showExceptions] = useState(false), [exceptionPage, setExceptionPage] = useState(0), [teamFilter, filterTeam] = useState('all');
    const [selectedTask, selectTask] = useState<string | null>(null), [showTaskList, setShowTaskList] = useState(false), [taskSearch, setTaskSearch] = useState(''), [taskPage, setTaskPage] = useState(0);
    const selectedCard = useRef<HTMLDivElement>(null);
    useEffect(() => { if (selectedTask)
        selectedCard.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' }); }, [selectedTask]);
    const selectedWork = snapshot.tasks.find(t => t.id === selectedTask), blocked = snapshot.tasks.filter(t => !['team_chat', 'coordination'].includes(t.purpose || '') && ['blocked', 'failed', 'unknown', 'waiting_human', 'waiting_collaboration', 'waiting_dependencies', 'unverified', 'conflict', 'awaiting_submission'].includes(t.status));
    const matching = blocked.filter(t => (t.title + ' ' + t.id + ' ' + reasonName(t.reason)).toLowerCase().includes(taskSearch.toLowerCase()));
    const locateTask = (id: string) => { const task = snapshot.tasks.find(t => t.id === id); if (!task)
        return; selectTask(id); selectTeam(task.teamId); selectAgent(task.ownerId || null); filterTeam(task.teamId); };
    const detail = useMemo(() => detailAgents(view, 120, teamFilter === 'all' ? null : teamFilter), [view.agents, teamFilter, getLocale()]);
    const agent = snapshot.agents.find(a => a.id === selectedAgent), team = snapshot.teams.find(t => t.id === (selectedWork?.teamId || agent?.teamId || selectedTeam)) || snapshot.teams[0];
    const displayedTeams = snapshot.teams.filter(t => teamFilter === 'all' || teamFilter === t.id).slice(0, 12);
    const positions = new Map(displayedTeams.map(t => [t.id, teamFilter === 'all' ? point(view.layout.teams.indexOf(t.id)) : { x: 500, y: 150 }]));
    const drawingHeight = Math.max(470, ...[...positions.values()].map(p => p.y + 110));
    const visibleAgents = detail.visible as unknown as Agent[];
    const modelActive = Object.values(view.activity).filter(a => a.modelActive).length;
    const tasks = snapshot.tasks.filter(t => t.teamId === team?.id && !['team_chat', 'coordination'].includes(t.purpose || ''));
    const inspectedTasks = selectedWork ? [selectedWork, ...tasks.filter(t => t.id !== selectedWork.id)].slice(0, 3) : tasks.slice(0, 3);
    const activeState = (a: Agent) => ['lost', 'retired', 'unknown', 'quarantined', 'queued', 'paused'].includes(a.status) ? statusName(a.status) : view.activity[a.id]?.tool ? tr("Tool running") : view.activity[a.id]?.modelActive ? tr("Model turn active") : statusName(a.status);
    const signals = view.signals.slice(-8).map(s => ({ ...s, from: snapshot.teams.find(t => t.id === s.fromTeamId || !!s.fromScopeId && (t as Team & {
            scopeId?: string;
        }).scopeId === s.fromScopeId), to: snapshot.teams.find(t => t.id === s.toTeamId || !!s.toScopeId && (t as Team & {
            scopeId?: string;
        }).scopeId === s.toScopeId) })).filter(s => s.from && s.to && positions.has(s.from.id) && positions.has(s.to.id));
    const locate = () => { showExceptions(v => !v); if (detail.exceptions[0]) {
        selectAgent(detail.exceptions[0].id);
        selectTeam(String(detail.exceptions[0].teamId));
    } };
    return <div className={'hs-colony ' + (large ? 'large' : '')} data-view-seq={view.seq}>
    <div className="hs-colony-toolbar"><div><h3>{tr("Live collaboration")}</h3><button className="hs-colony-members-button" onClick={onShowMembers}>{tr("Teams and members")}</button></div><button className="hs-icon" aria-label={tr("Locate abnormal members")} onClick={locate} title={tr("Locate abnormal members")}><Focus size={17}/>{detail.exceptions.length > 0 && <i />}</button><button className="hs-icon" aria-label={tr("Locate stuck tasks")} title={tr("Locate waiting, failed or human-blocked tasks")} onClick={() => { setShowTaskList(v => !v); if (matching[0])
        locateTask(matching[0].id); }}><CircleAlert size={17}/>{blocked.length > 0 && <i />}</button><button className="hs-icon" aria-label={large ? tr("Zoom out swarm") : tr("Zoom in swarm")} onClick={onLarge}>{large ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button></div>
    <div className="hs-colony-metrics"><div><Users size={15}/><strong>{snapshot.agents.length}</strong><span>{tr("Logical members")}</span></div><div><Network size={15}/><strong>{snapshot.teams.length}</strong><span>{tr("Team")}</span></div><div><Radio size={15}/><strong>{(view as ExecutionViewState & {
        currentOnly?: boolean;
    }).currentOnly ? '—' : modelActive}</strong><span>{tr("Model turns")}</span></div><div className={detail.exceptions.length ? 'has-alert' : ''}><CircleAlert size={15}/><strong>{detail.exceptions.length}</strong><span>{tr("Abnormal members")}</span></div></div>
    <div className="hs-colony-grid"><div className="hs-colony-canvas"><div className="hs-canvas-controls"><span><i />{tr("Aggregate by team")}</span><select aria-label={tr("Visible team")} value={teamFilter} onChange={e => filterTeam(e.target.value)}><option value="all">{tr("All teams")}</option>{snapshot.teams.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}</select></div>
      {!snapshot.agents.length ? <div className="hs-empty"><Hexagon size={34}/><strong>{tr("No members were recorded at this moment")}</strong><p>{tr("Choose a later event to see teams form.")}</p></div> : <svg className="hs-colony-svg" viewBox={`0 0 1000 ${drawingHeight}`} role="group" aria-label={tr("Swarm collaboration graph")}><defs><pattern id="hs-dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".8" fill="#d5e3df"/></pattern><filter id="hs-glow"><feGaussianBlur stdDeviation="3"/></filter></defs><rect width="100%" height="100%" fill="url(#hs-dots)"/>
        {displayedTeams.map(t => { const p = positions.get(t.id)!, parent = positions.get(t.parentId || ''); return parent ? <path key={'org-' + t.id} className="hs-org-link" d={`M${parent.x},${parent.y + 70} C${parent.x},${p.y - 140} ${p.x},${p.y - 140} ${p.x},${p.y - 90}`}/> : null; })}
        {signals.map(s => { const a = positions.get(s.from!.id)!, b = positions.get(s.to!.id)!; return <g key={s.eventId} className={'hs-communication ' + (historical ? 'historical' : '')}><path d={`M${a.x + 90},${a.y} Q${(a.x + b.x) / 2 + 90},${Math.min(a.y, b.y) - 110} ${b.x - 90},${b.y}`}/><title>{s.from!.name} → {s.to!.name}{tr("\u00B7 Recorded communication #")}{s.seq}</title></g>; })}
        {displayedTeams.map(t => {
                const p = positions.get(t.id)!, members = snapshot.agents.filter(a => a.teamId === t.id), shown = visibleAgents.filter(a => a.teamId === t.id).sort((a, b) => (view.layout.seats[a.id]?.index || 0) - (view.layout.seats[b.id]?.index || 0));
                return <g key={t.id} className={'hs-svg-team ' + (team?.id === t.id ? 'selected' : '')}>
          <rect x={p.x - (teamFilter === 'all' ? 145 : 270)} y={p.y - 86} width={teamFilter === 'all' ? 290 : 540} height={teamFilter === 'all' ? 178 : 290} rx="18" onClick={() => { selectTask(null); selectTeam(t.id); selectAgent(null); }}/><text className="hs-svg-team-name" x={p.x - 126} y={p.y - 56} onClick={() => { selectTask(null); selectTeam(t.id); selectAgent(null); }}>{t.name.length > 15 ? t.name.slice(0, 15) + '…' : t.name}</text><text className="hs-svg-team-count" x={p.x + 126} y={p.y - 56} textAnchor="end">{members.length}{tr(" members total")}</text>
          {shown.map((a, ordinal) => { const seat = view.layout.seats[a.id]?.index || 0, columns = teamFilter === 'all' ? 10 : 20, column = ordinal % columns, row = Math.floor(ordinal / columns); const x = p.x - (columns === 10 ? 112 : 228) + column * (columns === 10 ? 25 : 24), y = p.y - 18 + row * 26; const activity = view.activity[a.id], working = !!activity?.modelActive || !!activity?.tool; return <g key={a.id} data-agent-id={a.id} role="button" tabIndex={0} aria-label={a.name + ' · ' + activeState(a)} className={'hs-svg-agent ' + a.status + (working ? ' observed-active' : '') + (selectedAgent === a.id ? ' selected' : '')} transform={`translate(${x},${y})`} onClick={() => { selectTask(null); selectAgent(a.id); selectTeam(t.id); }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectTask(null);
                    selectAgent(a.id);
                    selectTeam(t.id);
                } }}><title>{a.name} · {roleName[a.role] || a.role} · {activeState(a)}</title><g className="hs-bee-float" style={{ animationDelay: (seat % 7) * -.23 + 's' }}><ellipse className="hs-bee-wing" cx="-5" cy="-4" rx="5" ry="3" transform="rotate(-25)"/><ellipse className="hs-bee-wing" cx="5" cy="-4" rx="5" ry="3" transform="rotate(25)"/><path d={hex} className="hs-bee-body"/><path className="hs-bee-stripe" d="M-6,-2 L6,-2 M-6,3 L6,3"/>{['queen', 'lead'].includes(a.role) && <path className="hs-bee-crown" d="M-4,-10 L-4,-14 L0,-12 L4,-14 L4,-10 Z"/>}<circle className="hs-bee-eye" cx="-2" cy="-5" r=".7"/><circle className="hs-bee-eye" cx="2" cy="-5" r=".7"/></g>{a.status === 'lost' && <path className="hs-loss-mark" d="M7,-8 L12,-3 M12,-8 L7,-3"/>}</g>; })}
          <text className="hs-svg-team-foot" x={p.x - 126} y={p.y + (teamFilter === 'all' ? 75 : 190)}>{members.length > shown.length ? tr("{0} additional members are aggregated", [members.length - shown.length]) : tr("Based on recorded member states")}</text><text className="hs-svg-team-foot" x={p.x + 126} y={p.y + (teamFilter === 'all' ? 75 : 190)} textAnchor="end">{statusName(t.status)}</text>
        </g>;
            })}
      </svg>}
      <div className="hs-colony-legend"><span><i className="model"/>{tr("Model / tool turns")}</span><span><i className="queued"/>{tr("Queued")}</span><span><i />{tr("Idle / waiting")}</span><span><i className="retired"/>{tr("Normal retirement")}</span><span><i className="lost"/>{tr("Disconnected")}</span></div><p className="hs-colony-footnote">{detail.hidden > 0 ? tr("{0} members aggregated; at most 120 detailed members are shown.", [detail.hidden]) : tr("Every member shown comes from a run record.")}{tr("Model turns and HTTP request concurrency are counted separately.")}</p>
      {snapshot.teams.length > 12 && <p className="hs-colony-footnote">{tr("The first 12 teams are shown. Use the team selector to inspect others.")}</p>}
    </div><aside className="hs-colony-inspector"><span className="hs-eyebrow">{selectedWork ? tr("Selected task") : agent ? tr("Selected member") : tr("Selected team")}</span><div className="hs-inspector-title"><h3>{selectedWork?.title || agent?.name || team?.name || tr("No teams yet")}</h3><span className={'hs-badge ' + (selectedWork?.status || agent?.status || team?.status || '')}>{selectedWork ? statusName(selectedWork.status) : agent ? activeState(agent) : statusName(team?.status || 'idle')}</span></div>{agent && <p className="hs-inspector-role">{roleName[agent.role] || agent.role} · {team?.name}</p>}<h4>{tr("Current activity")}</h4>{inspectedTasks.length ? inspectedTasks.map(t => <div className="hs-inspector-task" ref={t.id === selectedTask ? selectedCard : undefined} key={t.id}><strong>{t.title}</strong><p>{reasonName(t.reason) || statusName(t.status)}</p><small>{tr("Requirements v")}{t.taskVersion}{tr(" \u00B7")}{statusName(t.status)}</small>{historical || !['running', 'queued', 'ready'].includes(t.status) ? null : <button onClick={() => onControl({ kind: 'task', id: t.id })}><Pause size={12}/>{tr("Pause this task")}</button>}</div>) : <p className="hs-inspector-empty">{tr("No independent work. Members may remain idle or communicate within the team.")}</p>}
      {agent?.status === 'lost' && <div className="hs-notice warn"><CircleAlert size={15}/>{tr("The original member lost contact. Its record is retained; replacements join with a new identity.")}</div>}
      <button className="hs-inspector-action" disabled={historical} onClick={() => { if (team)
        onChat(team.id); }}><MessageIcon />{tr("Open team chat")}<ArrowRight size={14}/></button>{team && <button className="hs-inspector-action" disabled={historical} onClick={() => onControl({ kind: 'team', id: team.id })}><Pause size={14}/>{tr("Pause this group")}</button>}<p className="hs-inspector-hint">{historical ? tr("Viewing history. Return to live mode to use controls.") : tr("Only the selected scope is affected. Other independent branches can continue.")}</p>
      {showTaskList && <div className="hs-task-locator"><h4>{tr("Tasks needing attention \u00B7 ")}{blocked.length}</h4><input aria-label={tr("Find stuck tasks")} placeholder={tr("Search tasks or reasons")} value={taskSearch} onChange={e => { setTaskSearch(e.target.value); setTaskPage(0); }}/>{matching.slice(taskPage * 20, taskPage * 20 + 20).map(t => <button key={t.id} onClick={() => locateTask(t.id)}><strong>{t.title}</strong><span>{statusName(t.status)} · {reasonName(t.reason)}</span></button>)}{matching.length > 20 && <button onClick={() => setTaskPage(p => (p + 1) % Math.ceil(matching.length / 20))}>{tr("Next attention-needed tasks")}</button>}{!matching.length && <p>{tr("No attention-needed tasks match.")}</p>}</div>}{exceptions && <div className="hs-exceptions"><h4>{tr("Abnormal members \u00B7 ")}{detail.exceptions.length}</h4>{detail.exceptions.slice(exceptionPage * 20, exceptionPage * 20 + 20).map(a => <button key={a.id} onClick={() => { selectAgent(a.id); selectTeam(String(a.teamId)); }}><CircleAlert size={12}/>{String(a.name)}<span>{statusName(String(a.status))}</span></button>)}{detail.exceptions.length > 20 && <button onClick={() => setExceptionPage(p => (p + 1) % Math.ceil(detail.exceptions.length / 20))}>{tr("Next abnormal members")}</button>}</div>}
    </aside></div>
  </div>;
}
function MessageIcon() { useLocale(); return <CheckCheck size={14}/>; }

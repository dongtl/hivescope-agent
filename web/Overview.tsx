import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { MessagesSquare } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Activity, ArrowRight, CheckCircle2, ChevronRight, CirclePause, Clock3, Crown, History, ListChecks, PackageCheck, Radio, Signal, UserRound, UserRoundX, } from 'lucide-react';
import { eventText, eventName, eventTone, states, time, type Bee, type Entry, type Run, type Selection, } from './model';
import { isMilestone, lastHandoff, onlineTrace } from './scene';
import { TeamChart } from './TeamChart';
export type Inspect = (target: Selection) => void;
export const Chip = ({ status, label }: {
    status: string;
    label?: string;
}) => (<span className={'chip tone-' + status}>
    <i />
    {label || states[status] || status}
  </span>);
export function Connection({ value }: {
    value: string;
}) {
    useLocale();
    const live = value === 'online' || value === 'service-online';
    const labels:Record<string,string>={online:tr("Live connection"),'service-online':tr("Service online"),connecting:tr("Connecting"),reconnecting:tr("Reconnecting now"),disconnected:tr("Connection interrupted")};
    return (<span className={'connection ' + (live ? 'ok' : 'warn')} role="status">
      <i />
      {labels[value]||systemText(value)}
    </span>);
}
export function BeeList({ bees, inspect, r, }: {
    bees: Bee[];
    inspect: Inspect;
    r?: Run;
}) {
    useLocale();
    return (<div className="member-list">
      {bees.length ? (bees.map((b) => {
            const Icon = b.role === 'queen' ? Crown : b.role === 'lead' ? Signal : UserRound;
            const team = r?.teams.find((t) => t.id === b.teamId)?.name;
            const caption = b.taskId
                ? r?.tasks.find((t) => t.id === b.taskId)?.name
                : b.endedAt
                    ? tr("Ended at ") + time(b.endedAt)
                    : tr("Awaiting a task");
            return (<button key={b.id} className="member" onClick={() => inspect({ type: 'bee', id: b.id })}>
              <span className={'member-icon ' + b.status}>
                <Icon size={17}/>
              </span>
              <span className="member-name">
                <strong>{b.name}</strong>
                <small>{[team, caption].filter(Boolean).join(' · ')}</small>
              </span>
              <Chip status={b.status}/>
              <ChevronRight size={14}/>
            </button>);
        })) : (<p className="empty-line">{tr("No members match these filters.")}</p>)}
    </div>);
}
function Spark({ events, peak }: {
    events: Entry[];
    peak: number;
}) {
    useLocale();
    const points = useMemo(() => onlineTrace(events), [events, getLocale()]);
    const uid = useId().replace(/:/g, '');
    if (points.length < 2 || !peak)
        return null;
    const start = points[0].at, end = events[events.length - 1]?.at || start;
    const steps = points.map((p) => ({
        x: 2 + (84 * (p.at - start)) / Math.max(1, end - start),
        y: 31 - (27 * p.count) / peak,
    }));
    const first = steps[0], last = steps[steps.length - 1];
    const d = 'M ' +
        first.x +
        ' ' +
        first.y +
        steps
            .slice(1)
            .map((p) => ' H ' + p.x + ' V ' + p.y)
            .join('') +
        ' H 86';
    return (<svg className="spark" viewBox="0 0 88 35" role="img" aria-label={tr("Online members from actual events; peak ") + peak}>
      <defs>
        <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#4EAE98" stopOpacity=".28"/>
          <stop offset="100%" stopColor="#4EAE98" stopOpacity="0"/>
        </linearGradient>
      </defs>
      <path d={d + ' V 34 H 2 Z'} fill={`url(#${uid})`}/>
      <path d={d} stroke="#3B937F" fill="none" strokeWidth="1.6"/>
      <circle cx="86" cy={last.y} r="2" fill="#378675"/>
    </svg>);
}
function Metrics({ r, events, open, }: {
    r: Run;
    events: Entry[];
    open: (filter: string) => void;
}) {
    useLocale();
    const stuck = r.tasks.filter((t) => t.status === 'blocked'), done = r.tasks.filter((t) => t.status === 'done').length, total = r.tasks.length;
    const ratio = total ? Math.round((100 * done) / total) : 0;
    const rows = [
        {
            type: 'online',
            title: tr("Online members"),
            value: r.bees.filter((b) => b.status === 'online').length,
            unit: '/ ' + r.capacity + tr(" capacity slots"),
            note: tr("Peak ") + r.peakOnline,
            Icon: Radio,
        },
        {
            type: 'blocked',
            title: tr("Blocked tasks"),
            value: stuck.length,
            unit: tr(" items"),
            note: stuck.some((t) => t.held)
                ? stuck.filter((t) => t.held).length + tr(" need manual resume")
                : tr("Awaiting dependencies: ") +
                    r.tasks.filter((t) => t.status === 'waiting').length + tr(" items "),
            Icon: CirclePause,
        },
        {
            type: 'lost',
            title: tr("Unexpected exit"),
            value: r.bees.filter((b) => b.status === 'lost').length,
            unit: tr(" agents"),
            note: tr("Total for this run"),
            Icon: UserRoundX,
        },
        {
            type: 'done',
            title: tr("Delivered"),
            value: done,
            unit: '/ ' + total + tr(" items "),
            note: tr("Completed ") + ratio + '%',
            Icon: PackageCheck,
        },
    ];
    return (<section className="metrics" id="run-metrics" aria-label={tr("Run metrics")}>
      {rows.map(({ type, title, value, unit, note, Icon }) => (<button key={type} className={'metric kpi-' + type} onClick={() => open(type)}>
          <span className="metric-label">
            <i>
              <Icon size={16}/>
            </i>
            {title}
            <ChevronRight size={13} className="metric-arrow"/>
          </span>
          <span className="metric-number">
            <b>{value}</b>
            <small>{unit}</small>
          </span>
          <span className="metric-note">{note}</span>
          {type === 'online' && (<Spark events={events} peak={r.peakOnline}/>)}{' '}
          {type === 'done' && (<progress className="kpi-progress" max={Math.max(1, total)} value={done} aria-label={tr("Delivery progress")}/>)}
        </button>))}
    </section>);
}
export function HandoffPath({ from, to }: {
    from: string;
    to?: string;
}) {
    useLocale();
    return (<span className="handoff-path">
      <span className="bee-token from">
        <UserRoundX size={12}/>
        {from}
      </span>
      <ArrowRight size={15}/>
      <span className={'bee-token ' + (to ? 'to' : 'pending')}>
        {to ? <UserRound size={12}/> : <Clock3 size={12}/>} {to || tr("Awaiting handoff")}
      </span>
    </span>);
}
export const handoffElapsed = (ms: number) => ms < 1000 ? tr("Under 1 second") : Number((ms / 1000).toFixed(1)) + tr(" seconds");
function Diagnosis({ r, events, inspect, replay, showBlocked, }: {
    r: Run;
    events: Entry[];
    inspect: Inspect;
    replay: (seq: number) => void;
    showBlocked: () => void;
}) {
    useLocale();
    const affected = r.tasks.filter((t) => t.status === 'blocked' || t.status === 'failed'), ids = new Set(affected.map((t) => t.id));
    const roots = affected.filter((t) => t.held || t.status === 'failed' || !t.deps.some((d) => ids.has(d)));
    const first = roots.find((t) => t.status === 'failed') ||
        roots.find((t) => t.held) ||
        roots[0] ||
        affected[0];
    const trace = useMemo(() => lastHandoff(events), [events, getLocale()]);
    const task = trace?.loss.taskId
        ? r.tasks.find((t) => t.id === trace.loss.taskId)
        : undefined;
    const latestTeam = trace
        ? r.teams.find((t) => t.id === trace.loss.teamId)
        : undefined;
    return (<section className="panel diagnosis">
      <div className="section-head">
        <div className="section-title">
          <span className="section-icon">
            <Activity size={17}/>
          </span>
          <h2>{tr("Run diagnostics")}</h2>
        </div>
      </div>
      <div className="diagnosis-body">
        <div className="subhead">
          <h3>
            {r.status === 'failed' && first?.status === 'failed'
            ? tr("Failure reason") : tr("Current blockers")}
          </h3>
          {affected.length > 0 && (<span className="subcount">{affected.length}</span>)}
        </div>
        {first ? (<button className={'block-item ' + (first.status === 'failed' ? 'failure' : '')} onClick={() => inspect({ type: 'task', id: first.id })}>
            <CirclePause size={17}/>
            <span>
              <strong>{first.name}</strong>
              <small>{first.reason || states[first.status]}</small>
            </span>
            <ChevronRight size={15}/>
          </button>) : (<div className="clear-item">
            <CheckCircle2 size={18}/>
            <span>
              <strong>
                {r.status === 'failed' ? tr("This run has ended") : tr("No tasks are currently blocked")}
              </strong>
              <small>
                {r.status === 'completed'
                ? tr("All tasks have ended") : r.status === 'failed'
                ? tr("Inspect the event log for termination reasons") : tr("Teams are progressing through dependencies")}
              </small>
            </span>
          </div>)}
        {affected.length > 1 && (<button className="link minor" onClick={showBlocked}>{tr("View related tasks")}<ArrowRight size={12}/>
          </button>)}
        <div className="handoff-section">
          <div className="subhead">
            <h3>{tr("Recent handoffs")}</h3>
            {trace && <time>{time(trace.loss.at)}</time>}
          </div>
          {trace ? (<>
              <button className="handoff-subject" onClick={() => inspect(trace.loss.taskId
                ? { type: 'task', id: trace.loss.taskId }
                : { type: 'bee', id: trace.loss.beeId! })}>
                {task?.name || latestTeam?.name || tr("Member handoff")}
                <ChevronRight size={13}/>
              </button>
              {trace.next || (task && r.status === 'running') ? (<HandoffPath from={trace.loss.beeId!} to={trace.next?.beeId}/>) : (<span className="exit-only">
                  <UserRoundX size={14}/> {trace.loss.beeId}{tr("Exited")}</span>)}
              <div className="handoff-bottom">
                {trace.next ? (<span className="recovery-time">
                    <small>
                      {trace.next.kind === 'task.reassigned'
                    ? tr("Exit to task takeover") : tr("Exit to leadership takeover")}
                    </small>
                    <b>{handoffElapsed(trace.next.at - trace.loss.at)}</b>
                  </span>) : (<span>
                    {task ? tr("Task interruption recorded") : tr("No task was running at exit")}
                  </span>)}
                <button className="link" onClick={() => replay(trace.loss.seq)}>
                  <History size={13}/>{tr("Replay that moment")}</button>
              </div>
            </>) : (<p className="no-handoff">{tr("No exits recorded in this run.")}</p>)}
        </div>
      </div>
    </section>);
}
function EventFeed({ events, all, replay, }: {
    events: Entry[];
    all: () => void;
    replay: (seq: number) => void;
}) {
    useLocale();
    const [filter, setFilter] = useState<'key' | 'all'>('key');
    const rows = (filter === 'key'
        ? events.filter((e) => isMilestone(e) && e.kind !== 'team.succeeded')
        : events)
        .slice(-5)
        .reverse();
    return (<section className="panel feed">
      <header className="section-head">
        <div className="section-title">
          <span className="section-icon">
            <ListChecks size={17}/>
          </span>
          <h2>{tr("Run events")}</h2>
        </div>
        <div className="feed-choices">
          <div className="segmented">
            <button aria-pressed={filter === 'key'} onClick={() => setFilter('key')}>{tr("Key")}</button>
            <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{tr("All")}</button>
          </div>
          <button className="link" onClick={all}>{tr("Full logs")}<ArrowRight size={14}/>
          </button>
        </div>
      </header>
      {rows.length ? (rows.map((e) => (<button className="event-row" key={e.seq} aria-label={tr("Replay ") + eventName(e) + ' ' + time(e.at)} onClick={() => replay(e.seq)}>
            <time>{time(e.at)}</time>
            <span className={'event-pill ' + eventTone(e)}>
              <i />
              {eventName(e)}
            </span>
            <span className="event-message">{eventText(e)}</span>
            <ChevronRight size={13}/>
          </button>))) : (<p className="empty-line">{tr("Waiting for run events.")}</p>)}
    </section>);
}
export function Overview({ r, events, inspect, all, openMembers, replay, chat, }: {
    r: Run;
    events: Entry[];
    inspect: Inspect;
    all: () => void;
    openMembers: (s: string) => void;
    replay: (seq: number) => void;
    chat: (channel?: string) => void;
}) {
    useLocale();
    const last = events.at(-1);
    const messages = events.filter((e) => e.kind === 'chat.message');
    return (<>
      <Metrics r={r} events={events} open={openMembers}/>
      <div className="dashboard-grid">
        <TeamChart scene={r} event={last} moving={r.status === 'running'} onSelect={(id) => inspect({ type: 'team', id })}/>
        <Diagnosis r={r} events={events} inspect={inspect} replay={replay} showBlocked={() => openMembers('issues')}/>
      </div>
      <section className="panel stream-preview">
        <div className="section-head">
          <div className="section-title">
            <span className="section-icon">
              <MessagesSquare size={17}/>
            </span>
            <h2>{tr("Swarm chat")}</h2>
          </div>
          <button className="link" onClick={() => chat('all')}>{tr("Open all-members channel")}<ArrowRight size={14}/>
          </button>
        </div>
        {messages.length ? (messages
            .slice(-2)
            .reverse()
            .map((e) => (<button key={e.seq} className="chat-peek" onClick={() => chat(String(e.data.channel))}>
                <b>{String(e.data.author)}</b>
                <span>{eventText(e)}</span>
                <time>{time(e.at)}</time>
              </button>))) : (<p className="empty-line">{tr("No group messages yet. Ask for an update in the all-members channel.")}</p>)}
      </section>
      <EventFeed events={events} all={all} replay={replay}/>
    </>);
}

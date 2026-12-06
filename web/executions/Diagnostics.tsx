import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Download, ArrowRight, CircleAlert, CheckCircle2, ScrollText, History, X } from 'lucide-react';
import { clock, reasonName, statusName, type CoreEvent, type ExecutionSnapshot } from '../conversations/model';
import { eventTitle } from './Timeline';
import { attentionTasks, businessTasks, ListPager } from './WorkDetails';
import { eventLinks, eventNames, searchableEvent } from './eventLinks';
type Activity = {
    kind?: string;
    data?: {
        tool?: string;
        errorCode?: string;
        state?: string;
    };
};
function attention(e: CoreEvent) { return /failed|lost|unknown|conflict|rejected|blocked|needs_attention/.test([e.kind, e.data.state, e.data.status, e.data.outcome, (e.data.activity as Activity)?.data?.state].join(' ')) || !!e.data.error || !!(e.data.activity as Activity)?.data?.errorCode; }
function category(e: CoreEvent) { if (e.kind === 'worker.activity')
    return 'tools'; if (/message|collaboration/.test(e.kind))
    return 'communication'; if (/scope|artifact|candidate/.test(e.kind))
    return 'deliveries'; return 'tasks'; }
function detailData(event: CoreEvent) { const { publicChanges, ...data } = event.data; return { ...data, ...(Array.isArray(publicChanges) ? { changedEntities: publicChanges.map(c => ({ kind: c.kind, id: c.id, version: c.version })) } : {}) }; }
export function Diagnostics({ snapshot, events, cursor, connection, onReplay, onTask, initialQuery = '', canReplay = true,initialEventSeq,onMessage }: {
    snapshot: ExecutionSnapshot;
    events: CoreEvent[];
    cursor: number | null;
    connection: string;
    onReplay: (seq: number) => void;
    onTask: (id: string) => void;
    initialQuery?: string;
    canReplay?: boolean;
    initialEventSeq?:number;
    onMessage?:(id:string)=>void;
}) {
    useLocale();
    const storageKey='hivescope.log-view:'+snapshot.execution.id;
    const [saved]=useState(()=>{try{return JSON.parse(sessionStorage.getItem(storageKey)||'{}');}catch{return {};}});
    const [query,setQuery]=useState<string>(initialQuery||saved.query||''),[filter,setFilter]=useState<string>(saved.filter||'all'),[selected,setSelected]=useState<number|null>(initialEventSeq??saved.selected??null),[page,setPage]=useState<number>(saved.page||0);
    useEffect(()=>{try{sessionStorage.setItem(storageKey,JSON.stringify({query,filter,selected,page}));}catch{}},[storageKey,query,filter,selected,page]);
    const detail = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null);
    useEffect(() => { if (selected !== null)
        detail.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' }); }, [selected]);
    useEffect(() => { if(initialQuery||initialEventSeq!==undefined){setQuery(initialQuery);setFilter('all');setSelected(initialEventSeq??null);setPage(0);} }, [initialQuery,initialEventSeq]);
    const records = useMemo(() => events.filter(e => cursor === null || e.seq <= cursor), [events.length, cursor, getLocale()]);
    const names = useMemo(() => eventNames(snapshot), [snapshot, getLocale()]);
    const indexed = useMemo(() => records.map(event => ({ event, text: (eventTitle(event) + ' ' + searchableEvent(event, eventLinks(event, names))).toLowerCase() })), [records, names, getLocale()]);
    const filtered = useMemo(() => indexed.filter(({ event: e, text }) => (filter === 'all' || filter === 'attention' && (attention(e) || e.kind.startsWith('control.')) || category(e) === filter) && text.includes(query.toLowerCase())).map(row => row.event).reverse(), [indexed, query, filter, getLocale()]);
    const index = Math.min(page, Math.max(0, Math.ceil(filtered.length / 50) - 1)), event = filtered.find(e => e.seq === selected) || filtered[0];
    const links = event ? eventLinks(event, names) : [], primaryTask = links.find(link => link.kind === 'task'), primaryTeam = links.find(link => link.kind === 'team'), primaryAgent = links.find(link => link.kind === 'agent');
    const problems = attentionTasks(snapshot), business = businessTasks(snapshot), pending = snapshot.controls.filter(c => c.state !== 'settled');
    const modelStarts = records.filter(e => (e.data.activity as Activity)?.kind === 'model.started').length, tools = records.filter(e => (e.data.activity as Activity)?.kind === 'tool.started').length;
    const exportLog = () => { const blob = new Blob([JSON.stringify({ executionId: snapshot.execution.id, through: cursor ?? events.at(-1)?.seq ?? 0, filter, query, events: filtered.slice().reverse() }, null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'hivescope-events-' + snapshot.execution.id + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    const name = (kind: 'team' | 'task' | 'agent', id: unknown) => typeof id === 'string' ? (kind === 'team' ? snapshot.teams.find(t => t.id === id)?.name : kind === 'task' ? snapshot.tasks.find(t => t.id === id)?.title : snapshot.agents.find(a => a.id === id)?.name) || id : '—';
    return <section className="hs-inspection-page hs-diagnostics"><div className="hs-inspection-heading"><div><ScrollText size={20}/><h3>{tr("Logs and diagnostics")}</h3></div><span>{connection === 'online' ? tr("Records synchronized") : tr("Synchronizing records")}</span></div><p className="hs-inspection-caption">{cursor === null ? tr("Current work") : tr("Committed through history #") + cursor}{tr(". Inspect events for reasons, related objects and action outcomes.")}</p>
    <div className="hs-diagnostic-metrics"><div><strong>{problems.length}</strong><span>{tr("Tasks needing attention")}</span></div><div><strong>{business.filter(t => t.status === 'done' && t.outputVerified).length}<small> / {business.length}</small></strong><span>{tr("Work accepted")}</span></div><div><strong>{modelStarts}</strong><span>{tr("Recorded model turns")}</span></div><div><strong>{tools}</strong><span>{tr("Recorded tool calls")}</span></div></div>
    <div className={'hs-diagnostic-summary ' + (problems.length || pending.length ? 'warn' : '')}><span>{problems.length || pending.length ? <CircleAlert size={18}/> : <CheckCircle2 size={18}/>}</span><div><strong>{problems.length ? tr("Some work needs further attention") : pending.length ? tr("Some control actions are not settled") : tr("No tasks are currently registered as blocked")}</strong><p>{problems.length ? tr("Inspect task reasons before adding sources, answering or revising requirements.") : pending.length ? tr("Interruption and resumption follow actual receipts. Inspect control records below.") : tr("Events, verification results and control receipts remain available.")}</p>{problems.slice(0, 5).map(t => <button key={t.id} onClick={() => onTask(t.id)}>{t.title} · {reasonName(t.reason) || statusName(t.status)}<ArrowRight size={12}/></button>)}{problems.length > 5 && <button onClick={() => onTask(problems[0].id)}>{tr("Total ")}{problems.length}{tr(" tasks need attention; open task list")}<ArrowRight size={12}/></button>}</div></div>
    <div className="hs-inspection-filters"><label className="hs-search"><Search size={14}/><input aria-label={tr("Search logs")} placeholder={tr("Search events, tasks, members or reasons")} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/></label><select aria-label={tr("Log category")} value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}><option value="all">{tr("All records")}</option><option value="attention">{tr("Exceptions and controls")}</option><option value="tools">{tr("Models and tools")}</option><option value="communication">{tr("Team communication")}</option><option value="tasks">{tr("Tasks and scheduling")}</option><option value="deliveries">{tr("Sharing and outputs")}</option></select><button className="hs-outline" aria-label={tr("Export logs")} onClick={exportLog}><Download size={14}/><span>{tr("Export")}</span></button></div>
    <div className="hs-log-layout"><div className="hs-log-list" ref={list} aria-label={tr("Event list")}>{filtered.slice(index * 50, index * 50 + 50).map(e => <button data-log-row={e.seq} key={e.seq} className={'hs-log-row ' + (event?.seq === e.seq ? 'selected' : '')} onClick={() => setSelected(e.seq)}><div><time>{clock(e.at ?? e.timestamp)}</time><small>#{e.seq}</small></div><span className={'hs-log-dot ' + (attention(e) ? 'warn' : '')}/><div><strong>{eventTitle(e)}</strong><code>{e.kind}</code></div></button>)}{!filtered.length && <div className="hs-empty">{tr("No logs match these filters.")}</div>}</div>
      {event && <aside className="hs-log-detail" ref={detail} data-user-selected={selected !== null} data-event-detail={event.seq}><div><span className="hs-eyebrow">{tr("Event / #")}{event.seq}</span><button className="hs-log-close hs-icon" aria-label={tr("Close event details")} onClick={() => { setSelected(null); list.current?.scrollIntoView({ block: 'start', behavior: 'auto' }); }}><X size={14}/></button><h4>{tr("Event details")}</h4></div><strong>{eventTitle(event)}</strong><dl><dt>{tr("Occurred at")}</dt><dd>{new Date(event.at ?? event.timestamp).toLocaleString(getLocale(), { hour12: false })}</dd><dt>{tr("Event type")}</dt><dd><code>{event.kind}</code></dd><dt>{tr("Initiated by")}</dt><dd>{event.actor?.id ? name('agent', event.actor.id) : tr("Not recorded")}</dd><dt>{tr("Related team")}</dt><dd>{name('team', primaryTeam?.id)}</dd><dt>{tr("Related task")}</dt><dd>{primaryTask ? <button className="hs-inline-link" onClick={() => onTask(primaryTask.id)}>{primaryTask.label}<ArrowRight size={11}/></button> : '—'}</dd><dt>{tr("Related member")}</dt><dd>{name('agent', primaryAgent?.id)}</dd><dt>{tr("Reason or outcome")}</dt><dd>{reasonName(String(event.data.reason || event.data.error || event.data.state || event.data.status || (event.data.activity as Activity)?.data?.errorCode || '')) || tr("No additional details recorded")}</dd></dl><div className="hs-event-links">{links.map(link => <span key={link.kind + link.id} title={link.id}>{link.label}</span>)}</div>{onMessage&&links.filter(link=>link.kind==="message").map(link=><button key={link.id} className="hs-event-replay" onClick={()=>onMessage(link.id)}>{tr("Open original message")}<ArrowRight size={13}/></button>)}<button className="hs-event-replay" disabled={!canReplay} title={canReplay ? undefined : tr("This record has no reconstructable history")} onClick={() => onReplay(event.seq)}><History size={14}/>{tr("Replay this event")}<ArrowRight size={13}/></button><details className="hs-public-log"><summary>{tr("View public record fields")}</summary><pre>{JSON.stringify(detailData(event), null, 2)}</pre></details><p className="hs-log-note">{tr("Public logs do not show private conversations or credentials.")}</p></aside>}
    </div><ListPager page={index} count={filtered.length} size={50} onPage={setPage}/><p className="hs-log-note">{tr("Model turns count recorded activity. HTTP requests, tokens and cost are not estimated without observations. Internal events retain only public relationship information.")}</p>
  </section>;
}

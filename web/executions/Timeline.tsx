import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useMemo, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, Radio, List, SlidersHorizontal } from 'lucide-react';
import { clock, type CoreEvent } from '../conversations/model';
const titles: Record<string, string> = { get 'execution.started'() {
        return tr("Work started");
    }, get 'team.created'() {
        return tr("Team created");
    }, get 'agent.created'() {
        return tr("Member joined");
    }, get 'task.delegated'() {
        return tr("Work delegated");
    }, get 'task.leased'() {
        return tr("Worker started");
    }, get 'scheduler.dispatched'() {
        return tr("Added to scheduling queue");
    }, get 'worker.activity'() {
        return tr("Worker activity");
    }, get 'task.turn_settled'() {
        return tr("Turn finished");
    }, get 'team.message'() {
        return tr("Channel message");
    }, get 'collaboration.requested'() {
        return tr("Collaboration requested");
    }, get 'collaboration.responded'() {
        return tr("Collaboration response received");
    }, get 'scope.shared'() {
        return tr("Source shared");
    }, get 'scope.delivery_returned'() {
        return tr("Delivery returned");
    }, get 'candidate.staged'() {
        return tr("Candidate files registered");
    }, get 'candidate.verified'() {
        return tr("Independent check finished");
    }, get 'artifact.published'() {
        return tr("Output published");
    }, get 'candidate.unpublished'() {
        return tr("Candidate not published");
    }, get 'execution.revised'() {
        return tr("Requirements updated");
    }, get 'execution.completed'() {
        return tr("Work finished");
    }, get 'event.private'() {
        return tr("Internal state saved");
    }, get 'control.requested'() {
        return tr("Interruption requested");
    }, get 'control.settled'() {
        return tr("Scope control settled");
    }, get 'agent.lost'() {
        return tr("Member lost contact");
    }, get 'agent.retired'() {
        return tr("Member retired normally");
    } };
export function eventTitle(event: CoreEvent) { const activity = event.data.activity as {
    kind?: string;
    data?: {
        tool?: string;
    };
} | undefined; if (activity)
    return activity.kind === 'model.started' ? tr("Model turn started") : activity.kind === 'model.finished' ? tr("Model turn finished") : activity.kind === 'tool.started' ? tr("Using tool \u00B7 ") + (activity.data?.tool || '') : activity.kind === 'tool.finished' ? tr("Tool execution ended") : activity.kind === 'message.completed' ? tr("Model answer returned") : tr("Worker state updated"); return titles[event.kind] || (event.kind.startsWith('control.') ? tr("Scope control updated") : event.kind.startsWith('recovery.') ? tr("Execution recovery") : event.kind.startsWith('scope.') ? tr("Source scope updated") : tr("Collaboration state updated")); }
export function Timeline({ events, liveHead, cursor, seek, followLive, showEvents, onShowEvents }: {
    events: CoreEvent[];
    liveHead: number;
    cursor: number | null;
    seek: (seq: number) => void;
    followLive: () => void;
    showEvents: boolean;
    onShowEvents: () => void;
}) {
    useLocale();
    const [playing, setPlaying] = useState(false), [speed, setSpeed] = useState(1), [compress, setCompress] = useState(true), [scrollTop, setScrollTop] = useState(0), [filter, setFilter] = useState('all');
    const position = cursor ?? liveHead;
    useEffect(() => {
        if (!playing)
            return;
        if (position >= liveHead) {
            setPlaying(false);
            return;
        }
        const current = events[position - 1], next = events[position], gap = next ? Math.max(16, (next.at ?? next.timestamp) - (current?.at ?? current?.timestamp ?? next.timestamp)) : 50;
        const delay = Math.max(50, Math.min(compress ? 350 : 10000, gap) / speed);
        const timer = setTimeout(() => { let target = position + 1; if (gap < 50 * speed) {
            const start = current?.at ?? current?.timestamp ?? 0;
            while (target < liveHead && (events[target]?.at ?? events[target]?.timestamp ?? Infinity) - start <= 50 * speed)
                target++;
        } seek(target); }, delay);
        return () => clearTimeout(timer);
    }, [playing, position, liveHead, events, seek, speed, compress]);
    const rows = useMemo(() => [...events].reverse().filter(e => filter === 'all' || filter === 'messages' ? filter === 'all' || e.kind.includes('message') || e.kind.includes('collaboration') : filter === 'tools' ? e.kind === 'worker.activity' : /lost|fail|blocked|unknown|reject|control/.test(e.kind + ' ' + JSON.stringify(e.data.status || e.data.error || e.data.state))), [events.length, filter, getLocale()]);
    const start = Math.max(0, Math.floor(scrollTop / 34) - 20), visible = rows.slice(start, start + 140);
    return <section className="hs-timeline" aria-label={tr("Event replay")}><div className="hs-timeline-head"><strong>{tr("Follow collaboration through events")}</strong><span>{cursor === null ? tr("Live") : tr("History")}{tr("\u00B7 Item ")}{position}{tr(" /")}{liveHead}</span><button aria-label={tr("Event records")} onClick={onShowEvents} className={showEvents ? 'active' : ''}><List size={14}/>{tr("Event records")}</button></div><div className="hs-playback"><button className="hs-icon" aria-label={playing ? tr("Pause playback") : tr("Play replay")} disabled={!liveHead} onClick={() => { if (position >= liveHead)
        seek(0); setPlaying(v => !v); }}>{playing ? <Pause size={15}/> : <Play size={15}/>}</button><button className="hs-icon" aria-label={tr("Previous recorded event")} disabled={!position} onClick={() => { setPlaying(false); seek(position - 1); }}><SkipBack size={13}/></button><input type="range" min={0} max={liveHead} value={position} aria-label={tr("Replay position")} onInput={e => { setPlaying(false); seek(Number(e.currentTarget.value)); }} onChange={e => { setPlaying(false); seek(Number(e.target.value)); }}/><button className="hs-icon" aria-label={tr("Next recorded event")} disabled={position >= liveHead} onClick={() => { setPlaying(false); seek(position + 1); }}><SkipForward size={13}/></button><button className="hs-follow" aria-label={tr("Return to live")} onClick={() => { setPlaying(false); followLive(); }}><Radio size={13}/>{tr("Return to live")}</button></div><div className="hs-playback-meta"><span>{clock(events[0]?.at ?? events[0]?.timestamp)}</span><div><label>{tr("Speed")}<select aria-label={tr("Playback speed")} value={speed} onChange={e => setSpeed(Number(e.target.value))}>{[.5, 1, 2, 4, 8].map(s => <option key={s} value={s}>{s}×</option>)}</select></label><label><input type="checkbox" checked={compress} onChange={e => setCompress(e.target.checked)}/>{tr("Compress idle gaps")}</label></div><span>{clock(events[position - 1]?.at ?? events[position - 1]?.timestamp)}</span></div>
    {showEvents && <><div className="hs-event-filter"><SlidersHorizontal size={13}/><select aria-label={tr("Event type")} value={filter} onChange={e => { setFilter(e.target.value); setScrollTop(0); }}><option value="all">{tr("All records \u00B7")}{events.length}</option><option value="messages">{tr("Communication and collaboration")}</option><option value="tools">{tr("Workers and tools")}</option><option value="alerts">{tr("Exceptions and controls")}</option></select><span>{tr("Select an event to see its recorded scene")}</span></div><div className="hs-event-window" onScroll={e => setScrollTop(e.currentTarget.scrollTop)}><div style={{ height: rows.length * 34, position: 'relative' }}>{visible.map((event, i) => <button data-timeline-row key={event.eventId || event.seq} className={'hs-event-row ' + (event.seq === position ? 'selected' : '') + (event.seq > position ? ' future' : '')} style={{ top: (start + i) * 34 }} onClick={() => { setPlaying(false); seek(event.seq); }}><time>{clock(event.at ?? event.timestamp)}</time><i /><span>{eventTitle(event)}</span><small>#{event.seq}</small></button>)}</div></div></>}
  </section>;
}

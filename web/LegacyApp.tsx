import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock3, History, UsersRound, X } from 'lucide-react';
import { useHive } from './useHive';
import { BeeList, Chip, Connection, Overview } from './Overview';
import { Details, Records, Tasks } from './Details';
import { ChatRoom } from './ChatRoom';
import { Replay } from './Replay';
import { Coordination, RequestBanner } from './Coordination';
import { RunMetrics } from './RunMetrics';
import { Delivery } from './Delivery';
import { modeName, span, time, type Selection } from './model';
import { WorkTabs, readWorkTab, type WorkTab } from './workspace/WorkTabs';
import { WorkSummary } from './workspace/WorkSummary';
import baseStyle from './style.css?inline';
import swarmStyle from './swarm.css?inline';
import coordinationStyle from './coordination.css?inline';
const styles = '@scope (.hs-historical) {' + baseStyle + swarmStyle + coordinationStyle + '}';
const fromHash = () => { const match = /^#replay=(\d+)$/.exec(location.hash); return match ? Number(match[1]) : null; };
const initialTab = (): WorkTab => fromHash() !== null ? 'replay' : location.hash.startsWith('#requests') ? 'requests' : location.hash.startsWith('#chat') ? 'chat' : readWorkTab();
function writeCursor(seq: number | null) { const url = new URL(location.href); url.hash = seq === null ? '' : 'replay=' + seq; if (url.href !== location.href)
    history.replaceState({}, '', url); }
// Historical execution semantics are adapted inside the sole product shell.
export default function HistoricalWork({ runId }: {
    runId: string;
}) {
    useLocale();
    const h = useHive(runId), r = h.run;
    const [tab, setTab] = useState<WorkTab>(initialTab), [trail, setTrail] = useState<Selection[]>([]), [channel, setChannel] = useState(() => location.hash.startsWith('#chat=') ? location.hash.slice(6) : 'all');
    const [taskFilter, setTaskFilter] = useState('all'), [beeFilter, setBeeFilter] = useState('all'), [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [replaySeq, setReplaySeq] = useState<number | null>(fromHash);
    const top = trail.at(-1);
    const content = useRef<HTMLDivElement>(null);
    const seek = useCallback((seq: number, persist = true) => { setReplaySeq(seq); if (persist)
        writeCursor(seq); }, []);
    useEffect(() => { const update = () => { setTab(initialTab()); setReplaySeq(fromHash()); setTrail([]); setChannel(location.hash.startsWith('#chat=') ? location.hash.slice(6) : 'all'); }; window.addEventListener('hashchange', update); return () => window.removeEventListener('hashchange', update); }, []);
    function nav(next: WorkTab) { setTab(next); setTrail([]); setNotice(''); content.current?.scrollTo(0, 0); const url = new URL(location.href); url.searchParams.set('panel', next); url.hash = ''; if (next === 'replay') {
        const seq = h.events[0]?.seq || 0;
        setReplaySeq(seq);
        url.hash = 'replay=' + seq;
    }
    else
        setReplaySeq(null); history.replaceState({}, '', url); }
    function followLive() { nav('scene'); }
    function setChatChannel(id: string) { setChannel(id); const url = new URL(location.href); url.hash = 'chat=' + id; history.replaceState({}, '', url); }
    function openChat(id = 'all') { nav('chat'); setChatChannel(id); }
    function openRequests(id?: string) { nav('requests'); if (id) {
        const url = new URL(location.href);
        url.hash = 'requests=' + id;
        history.replaceState({}, '', url);
    } }
    function openReplay(seq: number) { nav('replay'); seek(seq); }
    function visit(sel: Selection) { setTrail(v => [...v, sel]); content.current?.scrollTo(0, 0); }
    function filterBy(value: string) { if (['blocked', 'done', 'issues'].includes(value)) {
        setTaskFilter(value);
        nav('tasks');
    }
    else {
        setBeeFilter(value);
        nav('members');
    } }
    async function act(op: string, id: string) { setBusy(true); try {
        await h.control(op, id);
        setNotice(tr("Action recorded. Its outcome remains in the event log."));
    }
    catch (e) {
        setNotice((e as Error).message);
    }
    finally {
        setBusy(false);
    } }
    return <section className="hs-historical hs-work-surface" aria-label={tr("Work details")} data-run-id={runId}>
    <style>{styles}</style>
    <div className="hs-record-scroll" ref={content}>
    <WorkSummary title={r?.name || tr("Loading work")} goal={r?.goal || ''}>{r && <Chip status={r.status}/>}<Connection value={h.connection}/></WorkSummary>
    {replaySeq !== null && <div className="hs-history-banner"><History size={14}/><span>{tr("Replaying history #")}{replaySeq}{tr(". This record only reconstructs the collaboration scene. Return to live mode for other records and controls.")}</span><button onClick={followLive}>{tr("Return to live")}</button></div>}
    <WorkTabs value={tab} onChange={nav} historicalRecord={replaySeq !== null}/>
    <div className="hs-record-content">{(h.error || notice) && <div className="notice" role="alert">{notice || h.error}{notice && <button aria-label={tr("Dismiss notice")} onClick={() => setNotice('')}><X size={15}/></button>}</div>}
      {!r ? <div className="hs-empty">{h.error ? tr("Unable to load this work. Retrying.") : tr("Loading work records\u2026")}</div> : top ? <Details r={r} events={h.events} sel={top} chat={openChat} back={() => setTrail(v => v.slice(0, -1))} inspect={visit} act={act} busy={busy} replay={openReplay}/> : tab === 'replay' ? <Replay key={r.id} r={r} events={h.events} seq={replaySeq ?? 0} onSeek={seek} persist={writeCursor} back={followLive}/> : <>
        {tab === 'scene' && <><RequestBanner r={r} open={openRequests}/><RunMetrics value={r.telemetry} mode={r.mode}/><Overview r={r} events={h.events} inspect={visit} all={() => nav('logs')} openMembers={filterBy} replay={openReplay} chat={openChat}/></>}
        {tab === 'chat' && <ChatRoom key={r.id} r={r} events={h.events} openRequests={openRequests} channel={channel} select={setChatChannel} replay={openReplay}/>}
        {tab === 'requests' && <Coordination r={r} events={h.events} inspect={visit} chat={openChat} replay={openReplay} initialId={location.hash.startsWith('#requests=') ? location.hash.slice(10) : undefined}/>}
        {tab === 'tasks' && <Tasks r={r} inspect={visit} filter={taskFilter} setFilter={setTaskFilter}/>}
        {tab === 'logs' && <><RunMetrics value={r.telemetry} mode={r.mode}/><Records events={h.events} replay={openReplay}/></>}
        {tab === 'members' && <section className="panel registry"><div className="section-head"><div className="section-title"><UsersRound size={17}/><h2>{tr("Members")}</h2></div><span className="muted">{r.bees.length}{tr(" members total")}</span></div><div className="filters"><select aria-label={tr("Member status")} value={beeFilter} onChange={e => setBeeFilter(e.target.value)}><option value="all">{tr("All roster members")}</option><option value="online">{tr("Online")}</option><option value="lost">{tr("Unexpected exit")}</option><option value="retired">{tr("Finished normally")}</option></select></div><BeeList bees={r.bees.filter(b => beeFilter === 'all' || b.status === beeFilter)} inspect={visit} r={r}/></section>}
        {tab === 'files' && <div className="hs-historical-results"><h2>{tr("Sources and outputs")}</h2><p>{tr("Showing delivery and review outcomes from the original record.")}</p>{r.tasks.filter(t => t.status === 'done' && t.result !== null).map(task => <div key={task.id}><h3>{task.name}</h3><Delivery task={task} r={r} inspect={visit}/></div>)}{!r.tasks.some(t => t.status === 'done') && <div className="hs-empty">{tr("No accepted deliverables yet.")}</div>}</div>}
      </>}
      {r && <footer className="run-footer"><span><Clock3 size={13}/>{tr("Started")}{time(r.createdAt)}{tr("\u00B7 Duration")}{span((r.finishedAt || Date.now()) - r.createdAt)}</span><span>{modeName(r.mode)}{r.model ? ' · ' + r.model : ''}</span></footer>}
    </div>
    </div>
  </section>;
}

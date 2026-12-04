import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Clock3, Flag, History, ListTree, Pause, Play, } from 'lucide-react';
import { eventText, eventName, eventTone, time, type Entry, type Run } from './model';
import { makeSceneReader, teamTree } from './scene';
import { Transport } from './Transport';
import { TeamChart, type TeamMoment } from './TeamChart';
const labelSeq = (s: number) => '#' + String(s).padStart(3, '0');
export function Replay({ r, events, seq, onSeek, persist, back, }: {
    r: Run;
    events: Entry[];
    seq: number;
    onSeek: (seq: number, persist?: boolean) => void;
    persist: (seq: number) => void;
    back: () => void;
}) {
    useLocale();
    const [playing, setPlaying] = useState(false);
    const latestSeq = useRef(seq);
    latestSeq.current = seq;
    useEffect(() => {
        if (!playing)
            persist(seq);
    }, [playing, seq, persist]);
    useEffect(() => {
        if (!playing)
            return;
        const timer = window.setInterval(() => persist(latestSeq.current), 200);
        return () => clearInterval(timer);
    }, [playing, persist]);
    const [pin, setPin] = useState<{
        id: string;
        seq: number;
    } | null>(null);
    const index = useMemo(() => {
        const first = events.findIndex((e) => e.seq >= seq);
        return first < 0 ? Math.max(0, events.length - 1) : first;
    }, [events, seq, getLocale()]);
    const e = events[index];
    const readScene = useMemo(() => makeSceneReader(), [r.id, getLocale()]);
    const scene = useMemo(() => readScene(r, events, e?.seq ?? 0), [readScene, r.teams, events, e?.seq, getLocale()]);
    const tree = useMemo(() => teamTree(scene), [scene, getLocale()]);
    const selected = pin?.seq === e?.seq ? pin?.id : e?.teamId;
    const team = selected ? tree.byId.get(selected) : undefined;
    const task = e?.taskId ? r.tasks.find((t) => t.id === e.taskId) : undefined;
    const loss = e?.kind === 'bee.lost';
    const moment: TeamMoment | undefined = e?.teamId &&
        e.beeId &&
        (loss || e.kind === 'task.reassigned' || e.kind === 'team.succeeded')
        ? {
            teamId: e.teamId,
            tone: loss ? 'loss' : 'handoff',
            label: e.beeId +
                ' · ' +
                (loss
                    ? tr("Unexpected exit") : e.kind === 'task.reassigned'
                    ? tr("Took over task") : tr("Took over leadership")),
        }
        : undefined;
    return (<>
      <section className="replay-heading">
        <button className="link back" onClick={back}>
          <ArrowLeft size={15}/>{tr("Return to run overview")}</button>
        <div className="title-row">
          <span className="replay-heading-mark">
            <History size={24}/>
          </span>
          <div>
            <h1>{tr("Collaboration replay")}</h1>
            <p>
              {r.name} <span className="mid-dot">·</span> {events.length}{' '}{tr(" run events")}</p>
          </div>
        </div>
      </section>
      {!e ? (<section className="panel empty-state">
          <Clock3 />
          <h2>{tr("Loading event records")}</h2>
        </section>) : (<>
          <div className="replay-grid">
            <TeamChart scene={scene} event={e} moving={playing} selected={selected} moment={moment} onSelect={(id) => setPin({ id, seq: e.seq })}/>
            <section className="panel replay-inspector" data-event-seq={e.seq}>
              <div className="section-head">
                <div className="section-title">
                  <span className="section-icon">
                    <Clock3 size={17}/>
                  </span>
                  <h2>{tr("What happened at this moment")}</h2>
                </div>
              </div>
              <div className="inspector-body">
                <div className="inspector-meta">
                  <span className={'event-pill ' + eventTone(e)}>
                    <i />
                    {eventName(e)}
                  </span>
                  <span className="mono">{labelSeq(e.seq)}</span>
                </div>
                <strong className="event-description">{eventText(e)}</strong>
                <time className="inspector-time">
                  <Clock3 size={13}/>
                  {time(e.at)}
                </time>
                {e.kind === 'chat.message' &&
                typeof e.data.fromTeamId === 'string' && (<div className="channel-route">
                      <b>
                        {tree.byId.get(e.data.fromTeamId)?.name ||
                    e.data.fromTeamId}
                      </b>
                      <span>→</span>
                      <b>{tree.byId.get(e.teamId || '')?.name || tr("All members")}</b>
                    </div>)}
                <dl className="event-facts">
                  {e.kind === 'chat.message' && (<>
                      <dt>{tr("Speaker")}</dt>
                      <dd>{String(e.data.author || tr("swarm"))}</dd>
                    </>)}
                  {e.beeId && (<>
                      <dt>{loss ? tr("Exited member") : tr("Related member")}</dt>
                      <dd className="mono">{e.beeId}</dd>
                    </>)}
                  {task && (<>
                      <dt>{tr("Related tasks")}</dt>
                      <dd>{task.name}</dd>
                    </>)}
                  {e.teamId && (<>
                      <dt>{tr("Event team")}</dt>
                      <dd>{tree.byId.get(e.teamId)?.name || e.teamId}</dd>
                    </>)}
                </dl>
                <div className="historical-counts">
                  <div>
                    <b data-stat="online">
                      {scene.bees.filter((b) => b.status === 'online').length}
                    </b>
                    <span>{tr("Online at this moment")}</span>
                  </div>
                  <div>
                    <b data-stat="blocked">
                      {scene.tasks.filter((t) => t.status === 'blocked').length}
                    </b>
                    <span>{tr("Blocked at this moment")}</span>
                  </div>
                  <div>
                    <b data-stat="done">
                      {scene.tasks.filter((t) => t.status === 'done').length}
                    </b>
                    <span>{tr("Delivered")}</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
          <Transport events={events} index={index} onSeek={onSeek} playing={playing} setPlaying={setPlaying}/>
          <section className="panel near-events">
            <div className="section-head">
              <h2>{tr("Event context")}</h2>
              <time>{time(e.at)}</time>
            </div>
            {events.slice(Math.max(0, index - 2), index + 3).map((row) => (<button key={row.seq} aria-current={row.seq === e.seq ? 'step' : undefined} onClick={() => {
                    setPlaying(false);
                    onSeek(row.seq);
                }}>
                <code>#{row.seq}</code>
                <b>{eventName(row)}</b>
                <span>{eventText(row)}</span>
              </button>))}
          </section>
          {team && (<section className="panel selected-team">
              <span className="section-icon">
                <ListTree size={17}/>
              </span>
              <div>
                <h2>{team.name}</h2>
                <p>
                  {team.children.length ? tr("Including child teams: ") : ''}
                  {team.online}{tr(" online \u00B7 ")}{team.done} / {team.total}{tr(" deliveries")}{team.lost ? tr(" \u00B7 Cumulative ") + team.lost + tr(" exits") : ''}
                </p>
              </div>
              <span className="selected-seq">{labelSeq(e.seq)}</span>
            </section>)}
        </>)}
    </>);
}

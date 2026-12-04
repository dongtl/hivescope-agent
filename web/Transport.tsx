import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Flag, Pause, Play, SlidersHorizontal, } from 'lucide-react';
import { checkpoints } from './scene';
import { atClock, buildClock, clockOf, laneOf } from './playback';
import { eventName, time, type Entry } from './model';
export function Transport({ events, index, onSeek, playing, setPlaying, }: {
    events: Entry[];
    index: number;
    onSeek: (n: number, persist?: boolean) => void;
    playing: boolean;
    setPlaying: (v: boolean) => void;
}) {
    useLocale();
    const lanes = [
        ['team', tr("Team")],
        ['work', tr("Task")],
        ['chat', tr("Communication")],
        ['human', tr("Human")],
    ] as const;
    const e = events[index];
    const [compact, setCompact] = useState(true), [speed, setSpeed] = useState(1);
    const frames = useMemo(() => buildClock(events, compact), [events, compact, getLocale()]);
    const total = frames.at(-1)?.at || 0;
    const marks = useMemo(() => checkpoints(events), [events, getLocale()]);
    const track = useRef<HTMLDivElement>(null), head = useRef(0), sent = useRef(0), latest = useRef({ frames, total });
    latest.current = { frames, total };
    function paint(value: number, t: number) {
        track.current?.style.setProperty('--head', (t ? (100 * value) / t : 0) + '%');
    }
    useLayoutEffect(() => {
        if (!e)
            return;
        if (e.seq !== sent.current || (!playing && head.current > total)) {
            head.current = clockOf(frames, e);
            sent.current = e.seq;
        }
        paint(head.current, total);
    }, [e?.seq, frames, total, playing]);
    useEffect(() => {
        if (!playing)
            return;
        let raf = 0, last = performance.now();
        function step(now: number) {
            const { frames, total } = latest.current;
            if (!frames.length) {
                setPlaying(false);
                return;
            }
            head.current = Math.min(total, head.current + (now - last) * speed);
            last = now;
            paint(head.current, total);
            const at = atClock(frames, head.current);
            if (at.e.seq !== sent.current) {
                sent.current = at.e.seq;
                onSeek(at.e.seq, false);
            }
            if (head.current >= total) {
                setPlaying(false);
                return;
            }
            raf = requestAnimationFrame(step);
        }
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [playing, speed, onSeek, setPlaying]);
    const choose = useCallback((row: Entry) => {
        setPlaying(false);
        head.current = clockOf(frames, row);
        sent.current = row.seq;
        paint(head.current, total);
        onSeek(row.seq);
    }, [frames, onSeek, setPlaying]);
    function toggle() {
        if (playing) {
            setPlaying(false);
            return;
        }
        if (head.current >= total) {
            head.current = 0;
            sent.current = events[0].seq;
            onSeek(events[0].seq);
        }
        setPlaying(true);
    }
    const buckets = useMemo(() => {
        const bins = new Map<string, {
            row: Entry;
            percent: number;
            count: number;
            lane: string;
        }>();
        for (const row of events) {
            const lane = laneOf(row), percent = total ? (clockOf(frames, row) * 100) / total : 0, key = lane + ':' + Math.floor(percent * 0.85);
            const b = bins.get(key);
            if (b) {
                b.count++;
                if (row.level !== 'info')
                    b.row = row;
            }
            else
                bins.set(key, { lane, percent, row, count: 1 });
        }
        return [...bins.values()];
    }, [events, frames, total, getLocale()]);
    const raster = useMemo(() => lanes.map(([id]) => (<div key={id} className={'lane lane-' + id}>
          {buckets
            .filter((b) => b.lane === id)
            .map((b) => (<button key={b.row.seq} title={time(b.row.at) +
                ' ' +
                eventName(b.row) +
                (b.count > 1 ? tr(" \u00B7 Nearby ") + b.count + tr(" links") : '')} aria-label={tr("Locate ") + eventName(b.row) + ' #' + b.row.seq} onClick={() => choose(b.row)} style={{
                left: b.percent + '%',
                width: Math.min(11, 4 + Math.log2(b.count) * 2) + 'px',
            }}/>))}
        </div>)), [buckets, choose, getLocale()]);
    if (!e)
        return null;
    return (<section className="panel clock-panel" aria-label={tr("Replay timeline")}>
      <div className="clock-top">
        <div className="section-title">
          <span className="section-icon">
            <Clock3 size={17}/>
          </span>
          <h2>{tr("Event timeline")}</h2>
        </div>
        <div className="clock-mode">
          <label>
            <SlidersHorizontal size={13}/>
            <select aria-label={tr("Replay scope")} value={compact ? 'key' : 'all'} onChange={(ev) => {
            setPlaying(false);
            sent.current = 0;
            setCompact(ev.target.value === 'key');
        }}>
              <option value="key">{tr("Key events \u00B7 Compressed gaps")}</option>
              <option value="all">{tr("All events \u00B7 Actual timing")}</option>
            </select>
          </label>
          <select aria-label={tr("Playback speed")} value={speed} onChange={(ev) => setSpeed(Number(ev.target.value))}>
            {[0.5, 1, 2, 4].map((n) => (<option key={n} value={n}>
                {n}×
              </option>))}
          </select>
        </div>
      </div>
      <div className="clock-raster">
        <div className="lane-labels">
          {lanes.map(([id, label]) => (<span key={id} className={'lane-' + id}>
              <i />
              {label}
            </span>))}
        </div>
        <div className="raster-inner" ref={track}>
          {raster}
          <div className="time-needle"/>
        </div>
      </div>
      <div className="clock-transport">
        <div className="transport-buttons">
          <button className="step" aria-label={tr("Previous event")} disabled={index === 0} onClick={() => choose(events[index - 1])}>
            <ChevronLeft size={16}/>
          </button>
          <button className="play" aria-label={playing ? tr("Pause playback") : compact ? tr("Play key events") : tr("Play all events")} onClick={toggle} disabled={events.length < 2}>
            {playing ? <Pause size={14}/> : <Play size={14}/>}{' '}
            {playing ? tr("Pause") : compact ? tr("Play key events") : tr("Play all events")}
          </button>
          <button className="step" aria-label={tr("Next event")} disabled={index >= events.length - 1} onClick={() => choose(events[index + 1])}>
            <ChevronRight size={16}/>
          </button>
        </div>
        <div className="seek">
          <input aria-label={tr("Choose replay event")} aria-valuetext={'#' + e.seq + ' ' + eventName(e)} type="range" min={0} max={events.length - 1} value={index} onChange={(ev) => choose(events[Number(ev.target.value)])}/>
          <div className="seek-label">
            <time>{time(events[0].at)}</time>
            <span>
              #{e.seq} / {events.length}
            </span>
            <time>{time(events[events.length - 1].at)}</time>
          </div>
        </div>
      </div>
      <div className="milestones">
        <span>
          <Flag size={13}/>{tr("Locate")}</span>
        {marks.map((m) => (<button key={m.label} aria-pressed={m.event.seq === e.seq} onClick={() => choose(m.event)}>
            {m.label}
          </button>))}
      </div>
    </section>);
}

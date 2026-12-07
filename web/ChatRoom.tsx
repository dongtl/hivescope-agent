import {Markdown} from './Markdown';
import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, CheckCheck, CirclePause, Crown, Hash, History, MessagesSquare, Radio, Send, UsersRound, } from 'lucide-react';
import { api, post, states, time, type Entry, type Run } from './model';
import { Chip } from './Overview';
import { RequestBanner } from './Coordination';
const labels: Record<string, string> = {
    get say() {
        return tr("Group message");
    },
    get status() {
        return tr("Ask for an update");
    },
    get guidance() {
        return tr("Add requirements");
    },
    get hold() {
        return tr("Interrupt task");
    },
    get release() {
        return tr("Resume task");
    },
    get pause() {
        return tr("Pause swarm");
    },
    get resume() {
        return tr("Resume swarm");
    },
};
const kinds: Record<string, string> = {
    get coordination() {
        return tr("Team negotiation");
    },
    get goal() {
        return tr("Run objective");
    },
    get handoff() {
        return tr("Cross-team handoff");
    },
    get review() {
        return tr("Awaiting confirmation");
    },
    get question() {
        return tr("Member question");
    },
    get guidance() {
        return tr("Execution requirements");
    },
    get control() {
        return tr("Human action");
    },
    get delivery() {
        return tr("Task delivery");
    },
    get plan() {
        return tr("Queen delegation");
    },
    get result() {
        return tr("Final delivery");
    },
};
export function ChatRoom({ r, events, openRequests, channel, select, replay, }: {
    r: Run;
    events: Entry[];
    openRequests: (id?: string) => void;
    channel: string;
    select: (s: string) => void;
    replay: (seq: number) => void;
}) {
    useLocale();
    const room = r.teams.some((g) => g.id === channel) ? channel : 'all';
    const rooms = [{ id: 'all', name: tr("All members") }, ...r.teams];
    const active = r.status === 'running' || r.status === 'paused';
    const [draft, setDraft] = useState(''), [action, setAction] = useState('say'), [task, setTask] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [away, setAway] = useState(false);
    const list = useRef<HTMLDivElement>(null), follow = useRef(true), attempt = useRef({ key: '', id: '' });
    const groupName = rooms.find((g) => g.id === room)!.name;
    const messages = useMemo(() => events.filter((e) => e.kind === 'chat.message'), [events, getLocale()]);
    const visible = useMemo(() => messages.filter((e) => e.data.channel === room), [messages, room, getLocale()]);
    const replies = useMemo(() => new Set(messages.map((e) => Number(e.data.replyTo)).filter(Boolean)), [messages, getLocale()]);
    const perChannel = useMemo(() => {
        const m = new Map<string, number>();
        for (const e of messages) {
            const id = String(e.data.channel);
            m.set(id, (m.get(id) || 0) + 1);
        }
        return m;
    }, [messages, getLocale()]);
    const jobs = r.tasks.filter((t) => (room === 'all' || room === t.teamId) &&
        !['done', 'failed', 'stopped'].includes(t.status));
    const available = action === 'hold'
        ? jobs.filter((t) => !t.held)
        : action === 'release'
            ? jobs.filter((t) => t.held)
            : jobs;
    const target = available.some((t) => t.id === task) ? task : '';
    const needsTask = action === 'hold' || action === 'release';
    const waiting = jobs.find((t) => t.awaitingHuman) ||
        jobs.find((t) => t.reviewGate &&
            t.held &&
            t.deps.every((id) => r.tasks.find((d) => d.id === id)?.status === 'done'));
    const chosen = available.find((t) => t.id === target);
    const answerRequired = action === 'release' && !!chosen?.awaitingHuman;
    const actions = [
        'say',
        'status',
        ...(active
            ? [
                'guidance',
                ...(jobs.some((t) => !t.held) ? ['hold'] : []),
                ...(jobs.some((t) => t.held) ? ['release'] : []),
                ...(room === 'all'
                    ? [r.status === 'paused' ? 'resume' : 'pause']
                    : []),
            ]
            : []),
    ];
    useEffect(() => {
        if (!actions.includes(action))
            setAction('say');
    }, [action, actions.join('|')]);
    function change(id: string) {
        select(id);
        setAction('say');
        setTask('');
        setError('');
        setDraft('');
        follow.current = true;
        setAway(false);
    }
    useLayoutEffect(() => {
        if (follow.current && list.current)
            list.current.scrollTop = list.current.scrollHeight;
    }, [room, visible.at(-1)?.seq]);
    async function send(ev: React.FormEvent) {
        ev.preventDefault();
        if (busy)
            return;
        const text = draft.trim();
        if ((!text && (answerRequired || ['say', 'guidance'].includes(action))) ||
            (needsTask && !target))
            return;
        const payload = {
            channel: room,
            action,
            text,
            taskId: needsTask ? target : '',
        };
        const key = JSON.stringify(payload);
        if (attempt.current.key !== key)
            attempt.current = { key, id: crypto.randomUUID() };
        setBusy(true);
        setError('');
        try {
            await api('runs/' + r.id + '/messages', post({ ...payload, clientId: attempt.current.id }));
            setDraft('');
            setAction('say');
            attempt.current = { key: '', id: '' };
            follow.current = true;
            setAway(false);
            if (list.current)
                list.current.scrollTop = list.current.scrollHeight;
        }
        catch (ex) {
            setError((ex as Error).message);
        }
        finally {
            setBusy(false);
        }
    }
    return (<>
      <div className="room-title">
        <div>
          <div className="meta-line">
            <MessagesSquare size={14}/>{tr("Collaboration space")}</div>
          <h1>{tr("Swarm chat")}</h1>
          <p>{r.name}</p>
        </div>
        <Chip status={r.status}/>
      </div>
      <section className="room-layout">
        <aside className="room-channels">
          <h2>{tr("Channel")}<span>{rooms.length}</span>
          </h2>
          <div aria-label={tr("Chat channel")}>
            {rooms.map((g) => (<button key={g.id} aria-pressed={g.id === room} onClick={() => change(g.id)}>
                {g.id === 'all' ? <UsersRound size={15}/> : <Hash size={14}/>}
                <strong>{g.name}</strong>
                <small>{perChannel.get(g.id) || 0}</small>
              </button>))}
          </div>
        </aside>
        <div className="room-main">
          <header className="room-head">
            <span className="room-avatar">
              {room === 'all' ? (<MessagesSquare size={20}/>) : (<Hash size={20}/>)}
            </span>
            <div>
              <h2>{groupName}</h2>
              <p>
                {room === 'all'
            ? tr("Shared with all teams") : tr("Team channel \u00B7 members and operator")}{' '}
                <span>
                  ·{' '}
                  {r.mode === 'local'
            ? tr("Scheduler rehearsal \u00B7 preset rules") : (r.model || 'Harness') + tr(" \u00B7 Model reply")}
                </span>
              </p>
            </div>
            <Radio size={15}/>
          </header>
          <RequestBanner r={r} channel={room} open={openRequests}/>
          {(r.status === 'paused' || waiting) && (<div className="room-intervention">
              <CirclePause size={15}/>
              <div>
                <b>
                  {r.status === 'paused'
                ? tr("Swarm paused") : waiting?.awaitingHuman
                ? tr("A member is waiting for your answer") : tr("Delivery awaits confirmation")}
                </b>
                <span>
                  {r.status === 'paused'
                ? tr("Resume to continue scheduling unfinished tasks.") : waiting?.awaitingHuman || waiting?.name}
                </span>
              </div>
              <button onClick={() => {
                if (r.status === 'paused') {
                    if (room !== 'all')
                        change('all');
                    setAction('resume');
                }
                else if (waiting) {
                    if (room !== waiting.teamId)
                        change(waiting.teamId);
                    setTask(waiting.id);
                    setAction('release');
                }
                requestAnimationFrame(() => document
                    .querySelector<HTMLTextAreaElement>('.chat-compose textarea')
                    ?.focus());
            }}>
                {r.status === 'paused' ? tr("Resolve pause") : tr("Review now")}{' '}
                <ArrowRight size={12}/>
              </button>
            </div>)}
          <div ref={list} className="chat-transcript" role="log" aria-label={groupName + tr("Chat history")} aria-live="off" onScroll={() => {
            const el = list.current;
            if (el) {
                follow.current =
                    el.scrollHeight - el.clientHeight - el.scrollTop < 48;
                setAway(!follow.current);
            }
        }}>
            {!visible.length && (<div className="room-empty">
                <MessagesSquare size={26}/>
                <strong>{tr("No messages in this channel yet")}</strong>
                <span>{tr("Message the swarm or choose \u201CAsk for an update\u201D.")}</span>
              </div>)}
            {visible.map((e) => {
            const d = e.data, human = d.sender === 'human', source = d.source === 'harness'
                ? tr("Model") : d.source === 'local'
                ? tr("Rule-based reply") : d.source === 'error'
                ? tr("Reply failed") : d.source === 'worker'
                ? tr("Worker") : d.source === 'control'
                ? tr("Scheduler") : '';
            return (<article key={e.seq} className={'chat-line ' + (human ? 'human' : 'agent')} data-message-seq={e.seq}>
                  <div className="speaker-icon">
                    {human ? (tr("Me")) : d.author === tr("Queen") ? (<Crown size={15}/>) : (String(d.author || tr("agent")).slice(0, 1))}
                  </div>
                  <div className="balloon">
                    <div className="speaker">
                      <b>{String(d.author || tr("swarm"))}</b>
                      <span>{source}</span>
                      <time>{time(e.at)}</time>
                    </div>
                    <div className="chat-text">
                      {kinds[String(d.purpose)] && (<small>{kinds[String(d.purpose)]}</small>)}
                      {human?String(d.text ?? e.message):<Markdown text={String(d.text ?? e.message)}/>}
                    </div>
                    <div className="message-foot">
                      {typeof d.requestId === 'string' && (<button onClick={() => openRequests(d.requestId as string)}>{tr("View collaboration request")}<ArrowRight size={11}/>
                        </button>)}
                      {!!d.fromTeamId && (<span>
                          {r.teams.find((g) => g.id === d.fromTeamId)?.name}{' '}
                          <ArrowRight size={10}/> {groupName}
                        </span>)}
                      {d.awaitReply === true && !replies.has(e.seq) && (<span>{tr("Waiting for the model\u2026")}</span>)}
                      <button aria-label={tr("Earlier messages ") + e.seq} onClick={() => replay(e.seq)}>
                        <History size={11}/>#{e.seq}
                      </button>
                    </div>
                  </div>
                </article>);
        })}
          </div>
          {away && (<button className="jump-latest" onClick={() => {
                if (list.current)
                    list.current.scrollTop = list.current.scrollHeight;
                follow.current = true;
                setAway(false);
            }}>
              <ArrowDown size={13}/>{tr("Latest messages")}</button>)}
          <form className="chat-compose" onSubmit={send}>
            <div className="compose-settings">
              <label>{tr("Action")}<select aria-label={tr("Message action")} value={action} onChange={(e) => {
            const a = e.target.value;
            setAction(a);
            setTask(a === 'hold'
                ? jobs.find((t) => !t.held)?.id || ''
                : a === 'release'
                    ? jobs.find((t) => t.held)?.id || ''
                    : '');
        }}>
                  {actions.map((k) => (<option key={k} value={k}>
                      {labels[k]}
                    </option>))}
                </select>
              </label>
              {needsTask && (<label>{tr("Target task")}<select aria-label={tr("Chat target task")} value={target} onChange={(e) => setTask(e.target.value)}>
                    {!target && <option value="">{tr("Select the current task")}</option>}
                    {available.map((t) => (<option key={t.id} value={t.id}>
                        {t.name} · {states[t.status]}
                      </option>))}
                  </select>
                </label>)}
              {r.status === 'paused' && (<span>
                  <CirclePause size={13}/>{tr("Scheduling paused")}</span>)}
            </div>
            <textarea aria-label={tr("Group message text")} rows={2} maxLength={1800} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={answerRequired
            ? tr("Answer the member's question to continue this task\u2026") : action === 'say'
            ? tr("To ") + groupName + tr(" \u00B7 Write a message\u2026")
            : action === 'hold'
                ? tr("Describe why to interrupt and what should change on retry\u2026") : action === 'guidance'
                ? tr("Add requirements for subsequent execution\u2026") : tr("Add an optional reason\u2026")} onKeyDown={(e) => {
            if (e.key === 'Enter' &&
                (e.ctrlKey || e.metaKey) &&
                !e.nativeEvent.isComposing)
                e.currentTarget.form?.requestSubmit();
        }}/>
            <div className="compose-bottom">
              <span>
                <CheckCheck size={13}/>{tr("Messages are saved with this run")}</span>
              <button className="primary" disabled={busy ||
            (['say', 'guidance'].includes(action) && !draft.trim()) ||
            (answerRequired && !draft.trim()) ||
            (needsTask && !target)}>
                <Send size={13}/>
                {busy ? tr("Sending") : action === 'say' ? tr("Send") : labels[action]}
              </button>
            </div>
            {error && (<p className="error" role="alert">
                {systemText(error)}
              </p>)}
          </form>
        </div>
      </section>
    </>);
}

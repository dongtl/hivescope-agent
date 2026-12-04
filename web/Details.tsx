import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { ArrowLeft, ArrowRight, History, Link2, ListChecks, ScrollText, Waypoints, } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Delivery } from './Delivery';
import { type Run, type Entry, type Selection, states, time, span, eventText, eventName, eventTone, } from './model';
import { Chip, BeeList, HandoffPath, handoffElapsed, type Inspect, } from './Overview';
function Pager({ count, page, change, label, }: {
    count: number;
    page: number;
    change: (n: number) => void;
    label: string;
}) {
    useLocale();
    const pages = Math.max(1, Math.ceil(count / 100));
    if (count <= 100)
        return null;
    return (<div className="list-pager" role="group" aria-label={label + tr("Pages")}>
      <span>{tr("Version ")}{page * 100 + 1}–{Math.min(count, page * 100 + 100)}{tr(" rows; total ")}{count}{' '}{tr(" rows")}</span>
      <div>
        <button disabled={page === 0} onClick={() => change(page - 1)}>{tr("Previous page")}</button>
        <span>
          {page + 1} / {pages}
        </span>
        <button disabled={page + 1 >= pages} onClick={() => change(page + 1)}>{tr("Next page")}</button>
      </div>
    </div>);
}
export function Records({ events, replay, }: {
    events: Entry[];
    replay: (seq: number) => void;
}) {
    useLocale();
    const [filter, setFilter] = useState('all'), [text, setText] = useState(''), [page, setPage] = useState(0);
    useEffect(() => setPage(0), [filter, text]);
    const selection = events
        .filter((e) => (filter === 'all' ||
        (filter === 'issues'
            ? e.level !== 'info'
            : filter === 'handoff'
                ? [
                    'task.reassigned',
                    'team.succeeded',
                    'bee.lost',
                    'run.recovered',
                ].includes(e.kind)
                : e.kind.startsWith(filter))) &&
        [e.message, e.kind, eventName(e), e.beeId, e.taskId, e.teamId, e.seq]
            .join(' ')
            .toLowerCase()
            .includes(text.toLowerCase()))
        .reverse();
    const currentPage = Math.min(page, Math.max(0, Math.ceil(selection.length / 100) - 1));
    return (<section className="panel">
      <div className="section-head">
        <div className="section-title">
          <span className="section-icon">
            <ScrollText size={17}/>
          </span>
          <h2>{tr("Event records")}</h2>
        </div>
        <span className="muted">{selection.length}{tr(" rows")}</span>
      </div>
      <div className="filters">
        <input aria-label={tr("Search events")} placeholder={tr("Search messages, members or task IDs")} value={text} onChange={(e) => setText(e.target.value)}/>
        <select aria-label={tr("Event category")} value={filter} onChange={(e) => setFilter(e.target.value)}>
          {Object.entries({
            all: tr("All events"),
            issues: tr("Exceptions only"),
            handoff: tr("Exits and handoffs"),
            'team.': tr("Team"),
            'task.': tr("Task"),
            'model.': tr("Model"),
            'fact.': tr("Shared contract"),
            'request.': tr("Team negotiation"),
        }).map(([k, v]) => (<option key={k} value={k}>
              {v}
            </option>))}
        </select>
      </div>
      {selection.length ? (selection.slice(currentPage * 100, currentPage * 100 + 100).map((e) => (<details className="raw-event" key={e.seq}>
            <summary>
              <time>{time(e.at)}</time>
              <span className={'event-pill ' + eventTone(e)}>
                <i />
                {eventName(e)}
              </span>
              <span>{eventText(e)}</span>
              <span className="seq">#{e.seq}</span>
            </summary>
            <div className="raw-actions">
              <button className="link" onClick={() => replay(e.seq)}>
                <History size={13}/>{tr("Replay this moment")}</button>
            </div>
            <pre>{JSON.stringify(e, null, 2)}</pre>
          </details>))) : (<p className="empty-line">{tr("No events match these filters.")}</p>)}
      <Pager count={selection.length} page={currentPage} change={setPage} label={tr("Events")}/>
    </section>);
}
export function Tasks({ r, inspect, filter, setFilter, }: {
    r: Run;
    inspect: Inspect;
    filter: string;
    setFilter: (s: string) => void;
}) {
    useLocale();
    const [query, setQuery] = useState(''), [page, setPage] = useState(0);
    useEffect(() => setPage(0), [filter, query, r.id]);
    const items = r.tasks.filter((t) => (filter === 'all' ||
        t.status === filter ||
        (filter === 'issues' &&
            (t.status === 'blocked' || t.status === 'failed'))) &&
        (t.name + ' ' + t.id).includes(query));
    const currentPage = Math.min(page, Math.max(0, Math.ceil(items.length / 100) - 1));
    return (<section className="panel">
      <div className="section-head">
        <div className="section-title">
          <span className="section-icon">
            <ListChecks size={17}/>
          </span>
          <h2>{tr("Task list")}</h2>
        </div>
        <span className="muted">{items.length}{tr(" items")}</span>
      </div>
      <div className="filters">
        <input aria-label={tr("Search tasks")} placeholder={tr("Search names or task IDs")} value={query} onChange={(e) => setQuery(e.target.value)}/>
        <select aria-label={tr("Task status")} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">{tr("All statuses")}</option>
          <option value="issues">{tr("Blocked or failed")}</option>
          {[
            'running',
            'reviewing',
            'blocked',
            'waiting',
            'ready',
            'done',
            'failed',
            'stopped',
        ].map((s) => (<option key={s} value={s}>
              {states[s]}
            </option>))}
        </select>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{tr("Task")}</th>
              <th>{tr("Team")}</th>
              <th>{tr("Status")}</th>
              <th>{tr("Owner")}</th>
              <th>{tr("Current situation")}</th>
            </tr>
          </thead>
          <tbody>
            {items
            .slice(currentPage * 100, currentPage * 100 + 100)
            .map((t) => (<tr key={t.id}>
                  <td>
                    <button className="text-button" onClick={() => inspect({ type: 'task', id: t.id })}>
                      {t.name} <ArrowRight size={12}/>
                    </button>
                  </td>
                  <td>{r.teams.find((g) => g.id === t.teamId)?.name}</td>
                  <td>
                    <Chip status={t.status}/>
                  </td>
                  <td className="mono">{t.owner || '—'}</td>
                  <td className="muted">
                    {t.reason ||
                (t.status === 'done'
                    ? tr("Checks passed") : tr("Round ") + t.attempt + tr(" attempts"))}
                  </td>
                </tr>))}
          </tbody>
        </table>
      </div>
      <Pager count={items.length} page={currentPage} change={setPage} label={tr("Task")}/>
      {!items.length && <p className="empty-line">{tr("No tasks match these filters.")}</p>}
    </section>);
}
export function Details({ r, events, sel, back, inspect, act, busy, replay, chat, }: {
    r: Run;
    events: Entry[];
    sel: Selection;
    back: () => void;
    inspect: Inspect;
    act: (op: string, id: string) => void;
    busy: boolean;
    replay: (seq: number) => void;
    chat: (channel: string) => void;
}) {
    useLocale();
    const task = sel.type === 'task' ? r.tasks.find((t) => t.id === sel.id) : undefined;
    const bee = sel.type === 'bee' ? r.bees.find((b) => b.id === sel.id) : undefined;
    const team = sel.type === 'team' ? r.teams.find((g) => g.id === sel.id) : undefined;
    const obj = task || bee || team;
    if (!obj)
        return <button onClick={back}>{tr("Return to run overview")}</button>;
    const history = events
        .filter((e) => sel.type === 'task'
        ? e.taskId === sel.id
        : sel.type === 'bee'
            ? e.beeId === sel.id ||
                e.data.previousBeeId === sel.id ||
                e.data.predecessor === sel.id
            : e.teamId === sel.id)
        .slice()
        .reverse();
    const handoff = task
        ? history.find((e) => e.kind === 'task.reassigned' &&
            typeof e.data.previousBeeId === 'string')
        : undefined;
    const priorLoss = handoff &&
        history.find((e) => e.kind === 'bee.lost' &&
            e.beeId === handoff.data.previousBeeId &&
            e.seq < handoff.seq);
    const owner = task?.owner && r.bees.find((b) => b.id === task.owner);
    const teamOf = (task || bee) && r.teams.find((t) => t.id === (task || bee)?.teamId);
    return (<>
      <button className="link back" onClick={back}>
        <ArrowLeft size={16}/>{tr("Back")}</button>
      <div className="detail-heading">
        <div className="meta-line">
          <span>
            <Waypoints size={13}/>
            {task ? tr("Task details") : bee ? tr("Member details") : tr("Team details")}
          </span>
          <i />
          <code>{obj.id}</code>
        </div>
        <div className="detail-title">
          <h1>{obj.name}</h1>
          <Chip status={obj.status}/>
        </div>
      </div>
      {handoff && priorLoss && (<section className="handoff-banner">
          <span className="banner-mark">
            <History size={20}/>
          </span>
          <div>
            <h2>{tr("This task changed owners")}</h2>
            <p>{tr("After the previous member exited")}{handoffElapsed(handoff.at - priorLoss.at)}{tr(", the new owner started work.")}</p>
          </div>
          <HandoffPath from={priorLoss.beeId!} to={handoff.beeId}/>
          <button className="link" onClick={() => replay(priorLoss.seq)}>{tr("Replay handoff")}<ArrowRight size={13}/>
          </button>
        </section>)}
      {team &&
            team.id !== 'hive' &&
            ['running', 'paused'].includes(r.status) && (<div className="team-control panel">
            <span>
              {team.paused ? tr("Team paused") : tr("Team can coordinate autonomously")}{tr("\u00B7 Capacity ")}{' '}
              {team.memberLimit ?? '—'}{tr("/ autonomous limit ")}{team.memberMax ?? '—'}
            </span>
            <button className="secondary" disabled={busy} onClick={() => act(team.paused ? 'resume-team' : 'pause-team', team.id)}>
              {team.paused ? tr("Resume this team") : tr("Pause this team")}
            </button>
          </div>)}
      {task?.history?.length ? (<details className="version-history panel">
          <summary>{tr("View")}{task.history.length}{tr(" previous versions \u00B7 Current v")}{task.revision ?? 1}
          </summary>
          {task.history.map((v, i) => (<div key={i}>
              <b>{tr("Version ")}{v.revision}{tr(" \u00B7")}{time(v.at)}
              </b>
              <p>{v.reason}</p>
              <pre>{JSON.stringify(v.result, null, 2)}</pre>
            </div>))}
        </details>) : null}
      <div className="detail-grid">
        <section className="panel">
          <div className="section-head">
            <h2>{tr("What happened")}</h2>
            <span className="muted">{history.length}{tr(" records")}</span>
          </div>
          <ol className="trace">
            {history.map((e) => (<li key={e.seq} className={'level-' + e.level}>
                <div>
                  <time>{time(e.at)}</time>
                  <strong>{eventName(e)}</strong>
                  <span className="seq">#{e.seq}</span>
                </div>
                <p>{eventText(e)}</p>
              </li>))}
          </ol>
          {!history.length && <p className="empty-line">{tr("No events recorded yet.")}</p>}
        </section>
        <div className="detail-side">
          <aside className="panel facts">
            <h2>{task ? tr("Task details") : bee ? tr("Member details") : tr("Team details")}</h2>
            <dl>
              <dt>{tr("Identifier")}</dt>
              <dd className="mono">{obj.id}</dd>
              {teamOf && (<>
                  <dt>{tr("Team membership")}</dt>
                  <dd>
                    <button className="link" onClick={() => inspect({ type: 'team', id: teamOf.id })}>
                      {teamOf.name}
                      <ArrowRight size={13}/>
                    </button>
                  </dd>
                </>)}
              {task && (<>
                  <dt>{tr("Owner")}</dt>
                  <dd>
                    {owner ? (<button className="link" onClick={() => inspect({ type: 'bee', id: owner.id })}>
                        {owner.name}
                        <ArrowRight size={13}/>
                      </button>) : (tr("Awaiting assignment"))}
                  </dd>
                  {task.previousOwner && (<>
                      <dt>{tr("Previous owner")}</dt>
                      <dd>
                        <button className="link" onClick={() => inspect({ type: 'bee', id: task.previousOwner! })}>
                          {task.previousOwner}
                        </button>
                      </dd>
                    </>)}
                  <dt>{tr("Task version")}</dt>
                  <dd>v{task.revision ?? 1}</dd>
                  {task.waitingOn && (<>
                      <dt>{tr("Collaboration requests")}</dt>
                      <dd>
                        {task.waitingOn.startsWith('R-') ? <a href={'#requests=' + task.waitingOn}>{task.waitingOn}</a> : tr("Awaiting coordination capacity")}
                      </dd>
                    </>)}
                  <dt>{tr("Attempt count")}</dt>
                  <dd>{task.attempt}</dd>
                  {task.reason && (<>
                      <dt>{tr("Current reason")}</dt>
                      <dd>{task.reason}</dd>
                    </>)}
                  {(task.blockedAt || task.status === 'waiting') && (<>
                      <dt>{tr("Waiting for")}</dt>
                      <dd>
                        {span((r.finishedAt || Date.now()) -
                    (task.blockedAt || task.createdAt))}
                      </dd>
                    </>)}
                  <dt>{tr("Required deliverables")}</dt>
                  <dd>
                    {task.deps.length
                ? task.deps.map((d) => (<button key={d} className="dep" onClick={() => inspect({ type: 'task', id: d })}>
                            <Link2 size={13}/>
                            {r.tasks.find((t) => t.id === d)?.name || d}
                          </button>))
                : tr("Can run independently")}
                  </dd>
                </>)}
              {bee && (<>
                  <dt>{tr("Last heartbeat")}</dt>
                  <dd>{time(bee.lastSeen)}</dd>
                  <dt>{tr("Joined at")}</dt>
                  <dd>{time(bee.bornAt)}</dd>
                  {bee.endedAt && (<>
                      <dt>{tr("Exited at")}</dt>
                      <dd>{time(bee.endedAt)}</dd>
                    </>)}
                  {bee.reason && (<>
                      <dt>{tr("Exit reason")}</dt>
                      <dd>{bee.reason}</dd>
                    </>)}
                  {bee.successor && (<>
                      <dt>{tr("Successor")}</dt>
                      <dd>
                        <button className="link" onClick={() => inspect({ type: 'bee', id: bee.successor! })}>
                          {bee.successor}
                          <ArrowRight size={13}/>
                        </button>
                      </dd>
                    </>)}
                  {bee.taskId && (<>
                      <dt>{tr("Current task")}</dt>
                      <dd>
                        <button className="link" onClick={() => inspect({ type: 'task', id: bee.taskId! })}>
                          {r.tasks.find((t) => t.id === bee.taskId)?.name}
                        </button>
                      </dd>
                    </>)}
                </>)}
              {team && (<>
                  <dt>{tr("Owner")}</dt>
                  <dd>
                    {team.leadId ? (<button className="link" onClick={() => inspect({ type: 'bee', id: team.leadId! })}>
                        {team.leadId}
                        <ArrowRight size={13}/>
                      </button>) : (tr("Awaiting assignment"))}
                  </dd>
                  <dt>{tr("Team tasks")}</dt>
                  <dd>
                    {r.tasks
                .filter((t) => t.teamId === team.id)
                .map((t) => (<button className="dep" key={t.id} onClick={() => inspect({ type: 'task', id: t.id })}>
                          {t.name} · {states[t.status]}
                        </button>))}
                  </dd>
                </>)}
            </dl>
            {r.status === 'running' &&
            task &&
            !['done', 'failed', 'stopped'].includes(task.status) && (<button disabled={busy} className="secondary" onClick={() => task.awaitingHuman
                ? chat(task.teamId)
                : act(task.held ? 'release' : 'hold', task.id)}>
                  {task.awaitingHuman
                ? tr("Answer in chat") : task.held
                ? tr("Release hold") : r.workflow === 'brief'
                ? tr("Interrupt task") : tr("Simulate blocked task")}
                </button>)}
            {r.status === 'running' && bee?.status === 'online' && (<button disabled={busy} className="danger-button" onClick={() => act('exit', bee.id)}>{tr("Simulate unexpected exit")}</button>)}
          </aside>
          {task?.status === 'done' && (<Delivery key={task.id} task={task} r={r} inspect={inspect}/>)}
        </div>
      </div>
      {team && (<section className="panel">
          <div className="section-head">
            <h2>{tr("Team members")}</h2>
          </div>
          <BeeList bees={r.bees.filter((b) => b.teamId === team.id)} r={r} inspect={inspect}/>
        </section>)}
      {history[0] && (<details className="panel raw-detail">
          <summary>{tr("View latest raw event")}</summary>
          <pre>{JSON.stringify(history[0], null, 2)}</pre>
        </details>)}
    </>);
}

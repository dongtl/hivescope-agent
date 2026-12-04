import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useEffect, useLayoutEffect, useState } from 'react';
import { ArrowRight, Check, GitBranch, History, MessageSquare, Plus, ShieldQuestion, X, } from 'lucide-react';
import { api, post, span, time, type Run, type Entry, type Selection, type CoordinationRequest, } from './model';
export const requestKinds: Record<string, string> = {
    get help() {
        return tr("Request help");
    },
    get revision() {
        return tr("Request rework");
    },
    get split() {
        return tr("Split task");
    },
    get staff() {
        return tr("Request members");
    },
    get transfer() {
        return tr("Transfer task");
    },
    get conflict() {
        return tr("Collaboration disagreement");
    },
    get review() {
        return tr("Delivery review");
    },
    get goal() {
        return tr("Change objective");
    },
};
export const requestStates: Record<string, string> = {
    get pending() {
        return tr("Pending");
    },
    get negotiating() {
        return tr("Negotiating");
    },
    get working() {
        return tr("Follow-up in progress");
    },
    get human() {
        return tr("Awaiting your decision");
    },
    get completed() {
        return tr("Implemented");
    },
    get rejected() {
        return tr("Declined");
    },
    get cancelled() {
        return tr("Withdrawn");
    },
    get superseded() {
        return tr("Previous version invalidated");
    },
};
const closed = (q: CoordinationRequest) => ['completed', 'rejected', 'cancelled', 'superseded'].includes(q.status);
export function RequestBanner({ r, channel, open, }: {
    r: Run;
    channel?: string;
    open: (id?: string) => void;
}) {
    useLocale();
    const qs = (r.requests || []).filter((q) => !closed(q) &&
        (!channel ||
            channel === 'all' ||
            q.fromTeamId === channel ||
            q.toTeamId === channel));
    if (!qs.length)
        return null;
    const human = qs.find((q) => q.status === 'human');
    return (<button className={'coord-banner ' + (human ? 'needs-human' : '')} onClick={() => open(human?.id || qs[0].id)}>
      <ShieldQuestion size={18}/>
      <span>
        <b>{human ? tr("A collaboration request needs your decision") : qs.length + tr(" collaborations in progress")}</b>
        <small>{human?.question || qs[0].reason}</small>
      </span>
      <span className="coord-banner-link">{tr("View requests")}<ArrowRight size={14}/>
      </span>
    </button>);
}
export function Coordination({ r, events, inspect, chat, replay, initialId, }: {
    r: Run;
    events: Entry[];
    inspect: (s: Selection) => void;
    chat: (id: string) => void;
    replay: (n: number) => void;
    initialId?: string;
}) {
    useLocale();
    const [queuePage, setQueuePage] = useState(0);
    const [selection, choose] = useState(initialId || ''), [filter, setFilter] = useState('open'), [query, setQuery] = useState('');
    const [answer, setAnswer] = useState(''), [decision, setDecision] = useState('approve'), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
    const [create, setCreate] = useState(false), [goalEdit, setGoalEdit] = useState(false);
    useEffect(() => {
        if (initialId) {
            choose(initialId);
            setFilter('all');
        }
    }, [initialId]);
    const requests = r.requests || [], open = requests.filter((q) => !closed(q));
    const matches = requests
        .filter((q) => (filter === 'all' ||
        (filter === 'open' ? !closed(q) : q.status === filter)) &&
        [q.reason, q.id, requestKinds[q.kind]].join(' ').includes(query))
        .slice()
        .reverse();
    useEffect(() => setQueuePage(0), [filter, query]);
    const currentQueuePage = Math.min(queuePage, Math.max(0, Math.ceil(matches.length / 100) - 1));
    const q = requests.find((q) => q.id === selection) || matches[0], name = (id: string) => r.teams.find((g) => g.id === id)?.name || id;
    const requestEvents = q
        ? events.filter((e) => e.requestId === q.id || e.data.requestId === q.id)
        : [];
    useLayoutEffect(() => {
        const row = document.querySelector<HTMLElement>('.coord-row.selected'), list = document.querySelector<HTMLElement>('.coord-queue-list');
        if (row && list) {
            const a = row.getBoundingClientRect(), b = list.getBoundingClientRect();
            if (a.bottom > b.bottom)
                list.scrollTop += a.bottom - b.bottom;
            else if (a.top < b.top)
                list.scrollTop += a.top - b.top;
        }
    }, [q?.id, filter]);
    const active = ['running', 'paused'].includes(r.status), enabled = r.autonomy?.enabled;
    useEffect(() => {
        setAnswer('');
        setError('');
        setNotice('');
        setDecision(q?.kind === 'help' ? 'answer' : 'approve');
    }, [q?.id]);
    async function respond(e: React.FormEvent) {
        e.preventDefault();
        if (!q || !answer.trim())
            return;
        setBusy(true);
        setError('');
        try {
            await api('runs/' + r.id + '/requests/' + q.id, post({
                version: q.version,
                clientId: crypto.randomUUID(),
                decision,
                message: answer.trim(),
            }));
            setNotice(tr("Decision recorded. The scheduler will continue accordingly."));
            setAnswer('');
        }
        catch (ex) {
            setError((ex as Error).message);
        }
        finally {
            setBusy(false);
        }
    }
    return (<section className="coordination">
      <div className="coord-intro">
        <div>
          <span className="eyebrow">{tr("TEAM COORDINATION")}</span>
          <h2>{tr("Turn coordination into progress")}</h2>
          <p>{tr("Every request, assignment change and decision has a reason, owner and outcome.")}</p>
        </div>
        {active && enabled && (<div className="coord-intro-actions">
            <button className="secondary" onClick={() => setGoalEdit(true)}>{tr("Revise objective")}</button>
            <button className="primary" onClick={() => setCreate(true)}>
              <Plus size={15}/>{tr("Start collaboration")}</button>
          </div>)}
      </div>
      <div className="coord-counts">
        <span>
          <b>{open.length}</b>{tr("Collaborating")}</span>
        <span>
          <b>{open.filter((q) => q.status === 'human').length}</b>{tr("Your decision needed")}</span>
        <span>
          <b>{requests.filter((q) => q.status === 'completed').length}</b>{' '}{tr("Implemented")}</span>
        <span>
          <b>{r.telemetry?.coordination?.reworks || 0}</b>{tr(" task revisions")}</span>
      </div>
      {!enabled && (<p className="coord-legacy">{tr("Autonomous collaboration is disabled for this historical run. It can be enabled for custom work to support help requests, review and local scheduling.")}</p>)}
      <div className="coord-layout">
        <aside className="coord-queue panel">
          <div className="coord-queue-tools">
            <input aria-label={tr("Search collaboration requests")} placeholder={tr("Search requests or reasons")} value={query} onChange={(e) => setQuery(e.target.value)}/>
            <select aria-label={tr("Collaboration request status")} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="open">{tr("Pending")}</option>
              <option value="all">{tr("All records")}</option>
              <option value="human">{tr("Awaiting human input")}</option>
              <option value="completed">{tr("Implemented")}</option>
              <option value="superseded">{tr("Invalidated")}</option>
            </select>
          </div>
          <div className="coord-queue-list">
            {matches.slice(currentQueuePage * 100, currentQueuePage * 100 + 100).map((it) => (<button key={it.id} className={'coord-row ' + (it.id === q?.id ? 'selected' : '')} onClick={() => {
                choose(it.id);
                const u = new URL(location.href);
                u.hash = 'requests=' + it.id;
                history.replaceState({}, '', u);
            }}>
                <div>
                  <b>{requestKinds[it.kind] || it.kind}</b>
                  <small className={'coord-state ' + it.status}>
                    {requestStates[it.status] || it.status}
                  </small>
                </div>
                <span className="coord-route">
                  {name(it.fromTeamId)} <ArrowRight size={11}/>{' '}
                  {name(it.toTeamId)}
                </span>
                <strong>{it.reason}</strong>
                <footer>
                  <code>{it.id}</code>
                  <span>
                    {it.round ? tr("Round ") + it.round + tr(" \u00B7 ") : ''}
                    {time(it.createdAt)}
                  </span>
                </footer>
              </button>))}
          </div>
          {matches.length > 100 && <div className="list-pager"><span>{currentQueuePage * 100 + 1}–{Math.min(matches.length, currentQueuePage * 100 + 100)} / {matches.length}{tr(" items")}</span><div><button disabled={currentQueuePage === 0} onClick={() => setQueuePage(currentQueuePage - 1)}>{tr("Previous page")}</button><button disabled={(currentQueuePage + 1) * 100 >= matches.length} onClick={() => setQueuePage(currentQueuePage + 1)}>{tr("Next page")}</button></div></div>}
          {!matches.length && (<div className="coord-empty">
              <MessageSquare size={26}/>
              <b>{tr("No ")}{filter === 'open' ? tr("pending ") : ''}{tr("requests")}</b>
              <span>
                {requests.length
                ? tr("Switch to all records to inspect the negotiation history.") : tr("Teams leave requests here when they need help, resolve disagreements or submit work for review.")}
              </span>
            </div>)}
        </aside>
        <article className="coord-detail panel" aria-label={tr("Collaboration request details")}>
          {q ? (<>
              <div className="coord-detail-top">
                <code>{q.id.toUpperCase()}</code>
                <span className={'coord-state ' + q.status}>
                  {requestStates[q.status]}
                </span>
              </div>
              <h2>
                {requestKinds[q.kind]} <span>{tr("Version ")}{q.sourceRevision}{tr(" task")}</span>
              </h2>
              <div className="coord-parties">
                <button onClick={() => chat(q.fromTeamId)}>
                  {name(q.fromTeamId)}
                </button>
                <ArrowRight size={16}/>
                <button onClick={() => chat(q.toTeamId)}>
                  {name(q.toTeamId)}
                </button>
              </div>
              <div className="coord-reason">
                <h3>{tr("Why this was requested")}</h3>
                <p>{q.reason}</p>
                {q.evidence && <blockquote>{q.evidence}</blockquote>}
                <h3>{tr("Acceptance conditions")}</h3>
                <p>{q.acceptance}</p>
              </div>
              <div className="coord-targets">
                <button className="secondary" onClick={() => inspect({ type: 'task', id: q.sourceTaskId })}>
                  <GitBranch size={14}/>{tr("Source task")}</button>
                {q.targetTaskId && (<button className="secondary" onClick={() => inspect({ type: 'task', id: q.targetTaskId! })}>{tr("View target task \u00B7 v")}{q.targetRevision}
                  </button>)}
              </div>
              {!!q.responses.length && (<div className="coord-decisions">
                  <h3>{tr("Team decision")}</h3>
                  {q.responses.map((d, i) => (<div className="coord-decision" key={i}>
                      <span className="decision-dot"/>
                      <header>
                        <b>{name(d.teamId)}</b>
                        <small>
                          {d.source === 'control'
                        ? tr("Human") : d.source === 'harness'
                        ? tr("Model") : tr("Rules")}{' '}
                          · {time(d.at)}
                        </small>
                      </header>
                      <p>{d.message}</p>
                    </div>))}
                </div>)}
              {!q.workIds.length && !!q.plan?.length && (<div className="coord-work coord-proposal">
                  <h3>{tr("Planned assignments")}{q.count ? tr(" \u00B7 Requested members: ") + q.count + tr(" members") : ''}
                  </h3>
                  {q.plan.map((p, i) => (<div key={i}>
                      <b>
                        {i + 1}. {p.title}
                      </b>
                      <small>
                        {p.team.join(' / ')}
                        {p.after.length
                        ? tr(" \u00B7 Waiting for item ") + p.after.join('、') + tr(" items ")
                        : ''}
                      </small>
                      {p.acceptance && <p>{p.acceptance}</p>}
                    </div>))}
                </div>)}
              {q.count && !q.plan?.length && !closed(q) ? (<p className="coord-impact">{tr("Additional members requested: ")}{q.count}{tr(" people")}{q.donorTeamId
                    ? tr(" \u00B7 Requesting a loan from ") + name(q.donorTeamId) + tr(" \u00B7 Members: ")
                    : ''}{tr("; shared resource budgets still apply.")}</p>) : null}
              {!!q.workIds.length && (<div className="coord-work">
                  <h3>{tr("Work actually created")}</h3>
                  {q.workIds.map((id) => {
                    const t = r.tasks.find((t) => t.id === id);
                    return (<button key={id} onClick={() => inspect({ type: 'task', id })}>
                        <span>{t?.name || id}</span>
                        <small>
                          {t?.status === 'done'
                            ? tr("Delivered") : t?.reason || tr("In progress")}
                        </small>
                        <ArrowRight size={14}/>
                      </button>);
                })}
                </div>)}
              {!!q.memberIds?.length && (<p className="coord-result">
                  <Check size={15}/>{tr("Member assigned")}{q.memberIds.join('、')}
                </p>)}
              {q.outcome && (<div className="coord-outcome">
                  <Check size={18}/>
                  <div>
                    <b>{requestStates[q.status]}</b>
                    <p>{q.outcome}</p>
                  </div>
                </div>)}
              {q.status === 'human' && active && (<form className="coord-human" onSubmit={respond}>
                  <div>
                    <ShieldQuestion size={18}/>
                    <h3>{tr("Your decision is needed to continue")}</h3>
                  </div>
                  <p>{q.question}</p>
                  <label>{tr("Resolution")}<select aria-label={tr("Human decision type")} value={decision} onChange={(e) => setDecision(e.target.value)}>
                      <option value="approve">{tr("Approve and execute")}</option>
                      <option value="answer">{tr("Provide an explicit answer")}</option>
                      {!['review', 'revision'].includes(q.kind) && (<option value="decline">{tr("Decline this request")}</option>)}
                    </select>
                  </label>
                  <label>{tr("Decision and rationale")}<textarea aria-label={tr("Human decision text")} required maxLength={12000} rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder={tr("Write a clear decision that allows work to continue\u2026")}/>
                  </label>
                  <button className="primary" disabled={busy || !answer.trim()}>
                    {busy ? tr("Recording\u2026") : tr("Submit decision")}
                  </button>
                </form>)}
              {error && (<p role="alert" className="error">
                  {systemText(error)}
                </p>)}
              {notice && (<p role="status" className="coord-result">
                  {systemText(notice)}
                </p>)}
              <footer className="coord-detail-footer">
                <span>
                  {q.finishedAt
                ? tr("Time to resolve: ") + span(q.finishedAt - q.createdAt)
                : q.deadline
                    ? tr("Escalates to the queen after timeout") : tr("Waiting for a human decision")}
                </span>
                {requestEvents[0] && (<button className="link" onClick={() => replay(requestEvents[0].seq)}>
                    <History size={13}/>{tr("Replay from this request")}</button>)}
              </footer>
            </>) : (<div className="coord-empty detail-empty">
              <GitBranch size={40}/>
              <h2>{tr("Every collaboration is traceable")}</h2>
              <p>{tr("Select a request to inspect decisions, task changes and execution results.")}</p>
            </div>)}
        </article>
      </div>
      {create && (<RequestForm r={r} close={() => setCreate(false)} created={(id) => {
                choose(id);
                setFilter('all');
                setCreate(false);
            }}/>)}
      {goalEdit && <GoalForm r={r} close={() => setGoalEdit(false)}/>}
    </section>);
}
function RequestForm({ r, close, created, }: {
    r: Run;
    close: () => void;
    created: (id: string) => void;
}) {
    useLocale();
    const jobs = r.tasks.filter((t) => t.kind === 'brief-work' &&
        !['done', 'stopped', 'failed'].includes(t.status) &&
        !t.waitingOn);
    const [source, setSource] = useState(jobs[0]?.id || ''), [kind, setKind] = useState('help'), [to, setTo] = useState(r.teams.find((g) => g.id !== 'hive')?.id || 'hive'), [target, setTarget] = useState(''), [count, setCount] = useState(1), [reason, setReason] = useState(''), [acceptance, setAcceptance] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const data = await api<{
                request: CoordinationRequest;
            }>('runs/' + r.id + '/requests', post({
                sourceTaskId: source,
                sourceRevision: r.tasks.find(t => t.id === source)?.revision ?? 1,
                kind,
                targetTeamId: to,
                targetTaskId: target || undefined,
                targetRevision: r.tasks.find((t) => t.id === target)?.revision ?? 1,
                count,
                reason,
                acceptance,
                clientId: crypto.randomUUID(),
            }));
            created(data.request.id);
        }
        catch (ex) {
            setError((ex as Error).message);
            setBusy(false);
        }
    }
    return (<div className="coord-modal-backdrop">
      <section className="coord-modal" role="dialog" aria-modal="true" aria-label={tr("Start collaboration")}>
        <header>
          <h2>{tr("Create an actionable collaboration")}</h2>
          <button aria-label={tr("Close collaboration form")} onClick={close} disabled={busy}>
            <X size={18}/>
          </button>
        </header>
        <form onSubmit={submit}>
          <label>{tr("Source task")}<select value={source} onChange={(e) => setSource(e.target.value)} required>
              <option value="">{tr("Select an unfinished task")}</option>
              {jobs.map((t) => (<option key={t.id} value={t.id}>
                  {t.name}
                </option>))}
            </select>
          </label>
          <div className="form-row">
            <label>{tr("Request type")}<select value={kind} onChange={(e) => setKind(e.target.value)}>
                {['help', 'revision', 'staff', 'transfer', 'conflict'].map((k) => (<option key={k} value={k}>
                      {requestKinds[k]}
                    </option>))}
              </select>
            </label>
            <label>{tr("Receiving team")}<select value={to} onChange={(e) => setTo(e.target.value)}>
                {r.teams.map((g) => (<option key={g.id} value={g.id}>
                    {g.name}
                  </option>))}
              </select>
            </label>
          </div>
          {['revision', 'transfer'].includes(kind) && (<label>{tr("Task to adjust")}<select required value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">{tr("Select a task")}</option>
                {r.tasks
                .filter((t) => t.kind === 'brief-work')
                .map((t) => (<option key={t.id} value={t.id}>
                      {t.name} · v{t.revision ?? 1}
                    </option>))}
              </select>
            </label>)}
          {kind === 'staff' && (<label>{tr("Requested additional members")}<input type="number" min={1} max={128} value={count} onChange={(e) => setCount(+e.target.value)}/>
            </label>)}
          <label>{tr("Reason and evidence")}<textarea required rows={3} maxLength={1800} value={reason} onChange={(e) => setReason(e.target.value)}/>
          </label>
          <label>{tr("What counts as complete")}<textarea required rows={2} maxLength={1800} value={acceptance} onChange={(e) => setAcceptance(e.target.value)}/>
          </label>
          {error && (<p className="error" role="alert">
              {systemText(error)}
            </p>)}
          <button className="primary" disabled={busy || !source}>
            {busy ? tr("Creating\u2026") : tr("Send to the relevant team")}
          </button>
        </form>
      </section>
    </div>);
}
function GoalForm({ r, close }: {
    r: Run;
    close: () => void;
}) {
    useLocale();
    const [goal, setGoal] = useState(r.goal), [ids, setIds] = useState<string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const jobs = r.tasks.filter((t) => t.kind === 'brief-work' && !t.id.startsWith('work-R'));
    const affected = new Set(ids);
    let growing = true;
    while (growing) {
        growing = false;
        for (const t of r.tasks)
            if (!affected.has(t.id) && t.deps.some((id) => affected.has(id))) {
                affected.add(t.id);
                growing = true;
            }
    }
    async function submit(e: React.FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            await api('runs/' + r.id + '/goal', post({
                goal,
                expectedVersion: r.goalVersion ?? 1,
                affectedTaskIds: ids,
                clientId: crypto.randomUUID(),
            }));
            close();
        }
        catch (ex) {
            setError((ex as Error).message);
            setBusy(false);
        }
    }
    return (<div className="coord-modal-backdrop">
      <section className="coord-modal" role="dialog" aria-modal="true" aria-label={tr("Revise objective")}>
        <header>
          <h2>{tr("Change run objective")}</h2>
          <button onClick={close} aria-label={tr("Close objective editor")} disabled={busy}>
            <X size={18}/>
          </button>
        </header>
        <form onSubmit={submit}>
          <label>{tr("New objective")}<textarea required rows={3} maxLength={3000} value={goal} onChange={(e) => setGoal(e.target.value)}/>
          </label>
          <fieldset className="goal-affected">
            <legend>{tr("Work to redo for the new objective")}</legend>
            {jobs.map((t) => (<label className="check" key={t.id}>
                <input type="checkbox" checked={ids.includes(t.id)} onChange={(e) => setIds((v) => e.target.checked
                ? [...v, t.id]
                : v.filter((id) => id !== t.id))}/>
                {t.name}
              </label>))}
          </fieldset>
          <p className="coord-impact">{tr("This will update ")}{affected.size}{' '}{tr(" tasks and their downstream results. Previous outputs remain in version history; affected running attempts will be interrupted.")}</p>
          {error && (<p role="alert" className="error">
              {systemText(error)}
            </p>)}
          <button className="primary" disabled={busy || !ids.length || !goal.trim()}>
            {busy ? tr("Updating\u2026") : tr("Save objective for queen review")}
          </button>
        </form>
      </section>
    </div>);
}

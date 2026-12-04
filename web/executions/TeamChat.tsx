import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { Send, MessagesSquare, Pause, Play, ArrowRight, RotateCcw } from 'lucide-react';
import { api, clock, statusName, reasonName, uid, type ExecutionSnapshot } from '../conversations/model';
export function TeamChat({ executionId, snapshot, refresh, historical = false, initialTeamId = 'all' }: {
    executionId: string;
    snapshot: ExecutionSnapshot;
    refresh: () => Promise<void>;
    historical?: boolean;
    initialTeamId?: string;
}) {
    useLocale();
    const [channel, setChannel] = useState('all'), [text, setText] = useState(''), [error, setError] = useState(''), [sending, setSending] = useState(false), [retrying, setRetrying] = useState('');
    const draft = useRef(0);
    const pendingSend=useRef<{draft:number;executionId:string;payload:{clientId:string;channel:string;teamId?:string;text:string;locale:string}}|null>(null);
    useEffect(() => { draft.current++; setChannel(initialTeamId); setText(''); setError(''); }, [executionId, initialTeamId]);
    const team = snapshot.teams.find(t => t.id === channel), messages = snapshot.messages.filter(m => m.channel === 'all' || channel !== 'all' && m.teamId === channel), requests = snapshot.requests.filter(r => channel === 'all' || r.fromTeamId === channel || r.toTeamId === channel);
    const control = [...snapshot.controls].reverse().find(c => c.target.kind === 'team' && c.target.id === team?.id);
    const send = async () => { if (!text.trim() || sending || historical)
        return; const submitted = draft.current; setSending(true); setError(''); try {
        if(!pendingSend.current||pendingSend.current.draft!==submitted||pendingSend.current.executionId!==executionId)
            pendingSend.current={draft:submitted,executionId,payload:{clientId:uid(),channel:channel==='all'?'all':'team',teamId:team?.id,text,locale:getLocale()}};
        const attempt=pendingSend.current;
        await api('/executions/' + attempt.executionId + '/messages', attempt.payload);
        if(pendingSend.current===attempt)pendingSend.current=null;
        if (draft.current === submitted)
            setText('');
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setSending(false);
    } };
    const retry = async (messageId: string) => { setRetrying(messageId); setError(''); try {
        await api('/executions/' + executionId + '/messages/' + messageId + '/retry', { clientId: uid() });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setRetrying('');
    } };
    const adjust = async () => { if (!team || historical)
        return; setError(''); try {
        await api('/executions/' + executionId + '/control', { clientId: uid(), action: control?.action === 'pause' && control.state === 'settled' ? 'resume' : 'pause', target: { kind: 'team', id: team.id } });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    return <div className="hs-team-chat"><div className="hs-channel-header"><MessagesSquare size={18}/><label><span>{tr("Communication channel")}</span><select aria-label={tr("Communication channel")} value={channel} onChange={e => { draft.current++; setChannel(e.target.value); setText(''); }}><option value="all">{tr("Everyone \u00B7 Shared notices")}</option>{snapshot.teams.map(t => <option key={t.id} value={t.id}>{t.name}{tr("\u00B7 Team-only")}</option>)}</select></label>{team && <button className="hs-icon" disabled={historical || !!control && ['requested', 'quiescing'].includes(control.state)} aria-label={control?.action === 'pause' && control.state === 'settled' ? tr("Resume current team") : tr("Pause current team")} onClick={() => void adjust()}>{control?.action === 'pause' && control.state === 'settled' ? <Play size={16}/> : <Pause size={16}/>}</button>}</div>
 <p className="hs-channel-scope">{channel === 'all' ? tr("Send to all teams. Private team communication stays in each team.") : tr("Send only to \u201C{0}\u201D; all-members notices remain visible.", [team?.name])}{tr("Register business requirement changes in the main conversation.")}</p>
 {control && <div className={'hs-notice ' + (control.state === 'settled' ? '' : 'warn')}>{control.state === 'settled' ? control.action === 'pause' ? tr("Selected scope paused") : tr("Selected scope resumed") : statusName(control.state)}<small>{tr("Receipt")}{control.id.slice(-8)}</small></div>}
 <div className="hs-team-messages">{!messages.length && <div className="hs-empty"><MessagesSquare size={30}/><strong>{tr("Ask the current channel")}</strong><p>{tr("Ask about progress or exchange evidence. Reply states are retained.")}</p></div>}
 {messages.map(m => { const task = snapshot.tasks.find(t => t.chatMessageId === m.id), awaiting = m.sender.kind === 'human' && m.replyRequested && !m.replyHandled && !messages.some(reply => reply.replyTo === m.id), failed = task && ['blocked', 'failed', 'unknown', 'paused'].includes(task.status); return <article key={m.id} className={'hs-group-message ' + m.sender.kind}><div><strong>{m.sender.kind === 'human' ? tr("You") : snapshot.agents.find(a => a.id === m.sender.id)?.name || tr("Team member")}</strong><span>{m.channel === 'all' ? tr("Everyone") : tr("Within team")}</span><time>{clock(m.createdAt)}</time></div><p>{m.text}</p>{m.replyTo && <small>{tr("Reply registered")}</small>}{awaiting && <div className={'hs-reply-state ' + (failed ? 'warn' : '')} role="status"><span>{task?.status === 'running' ? tr("Team is replying") : failed ? task.status === 'unknown' ? tr("Reply outcome needs reconciliation") : tr("Team reply incomplete") : tr("Awaiting team reply")}</span>{failed && <small>{reasonName(task.reason) || statusName(task.status)}</small>}{failed && task.nativeStopConfirmed && task.status !== 'unknown' && <button aria-label={tr("Retry team reply")} disabled={historical || task.held || retrying === m.id} onClick={() => void retry(m.id)}><RotateCcw size={12}/>{tr("Retry reply")}</button>}</div>}</article>; })}
 {requests.map(r => <div className="hs-request" key={r.id}><div>{snapshot.teams.find(t => t.id === r.fromTeamId)?.name}<ArrowRight size={12}/>{snapshot.teams.find(t => t.id === r.toTeamId)?.name}<span>{statusName(r.status)}</span></div><p>{r.message}</p>{['blocked', 'escalated'].includes(r.status) && <RequestAnswer executionId={executionId} requestId={r.id} historical={historical} refresh={refresh}/>}</div>)}
 </div>{error && <p role="alert" className="hs-error">{systemText(error)}</p>}<div className="hs-group-compose"><textarea aria-label={tr("Message the current channel")} placeholder={historical ? tr("Return to live mode to continue communicating") : channel === 'all' ? tr("Message all teams\u2026") : tr("Message {0}\u2026", [team?.name])} value={text} disabled={historical} onChange={e => { draft.current++; setText(e.target.value); }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        void send();
    } }}/><button aria-label={tr("Send to current channel")} disabled={!text.trim() || sending || historical} onClick={() => void send()}><Send size={16}/></button></div></div>;
}
export function RequestAnswer({ executionId, requestId, historical, refresh }: {
    executionId: string;
    requestId: string;
    historical: boolean;
    refresh: () => Promise<void>;
}) {
    useLocale();
    const [text, setText] = useState(''), [pending, setPending] = useState(false), [error, setError] = useState('');
    const answer = async () => { setPending(true); setError(''); try {
        await api('/executions/' + executionId + '/answer', { clientId: uid(), requestId, text });
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setPending(false);
    } };
    return <div className="hs-request-answer"><label>{tr("Your answer is needed")}<textarea aria-label={tr("Answer ") + requestId} value={text} disabled={historical || pending} onChange={e => setText(e.target.value)}/></label><button disabled={historical || pending || !text.trim()} onClick={() => void answer()}>{tr("Submit answer")}</button>{error && <p role="alert">{systemText(error)}</p>}</div>;
}

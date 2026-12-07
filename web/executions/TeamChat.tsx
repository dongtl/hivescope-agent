import {Markdown} from '../Markdown';
import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { Send, MessagesSquare, Pause, Play, ArrowRight, RotateCcw } from 'lucide-react';
import {useDraft} from '../projects/useDraft';
import {MessageAddress,type MessageMaterial} from './MessageAddress';
import type {MaterialRef} from '../projects/model';
import type {ConversationSnapshot} from '../conversations/model';
import { api, clock, statusName, reasonName, uid, type ExecutionSnapshot } from '../conversations/model';
export function TeamChat({ executionId, snapshot, refresh, historical = false, initialTeamId = 'all',initialMessageId,onInspect }: {
    executionId: string;
    snapshot: ExecutionSnapshot;
    refresh: () => Promise<void>;
    historical?: boolean;
    initialTeamId?: string;
    initialMessageId?:string;
    onInspect?:(value:{messageId:string})=>void;
}) {
    useLocale();
    const [channel, setChannel] = useState(initialTeamId),[recipientIds,setRecipientIds]=useState<string[]>([]),[materialRefs,setMaterialRefs]=useState<MaterialRef[]>([]),[replyTo,setReplyTo]=useState(''),[materials,setMaterials]=useState<MessageMaterial[]>([]), [error, setError] = useState(''), [sending, setSending] = useState(false), [retrying, setRetrying] = useState('');
    const [text,setText]=useDraft('execution:'+executionId,'channel:'+channel+':'+[...recipientIds].sort().join(','),0);
    const materialTicket=useRef(0);
    const refreshMaterials=async()=>{const ticket=++materialTicket.current;try{const s=await api<ConversationSnapshot>('/conversations/'+snapshot.execution.conversationId);if(ticket===materialTicket.current)setMaterials(s.attachments.filter(a=>a.parseStatus==='ready'&&!a.workspaceManifest).map(a=>({name:a.name,ref:{kind:'attachment',id:a.id,version:a.materialVersion||1,digest:a.digest}})));}catch{}};
    const draft = useRef(0),cancelIds=useRef(new Map<string,string>());
    useEffect(()=>{let disposed=false;void api<ConversationSnapshot>('/conversations/'+snapshot.execution.conversationId).then(s=>{if(!disposed)setMaterials(s.attachments.filter(a=>a.parseStatus==='ready'&&!a.workspaceManifest).map(a=>({name:a.name,ref:{kind:'attachment',id:a.id,version:a.materialVersion||1,digest:a.digest}})));}).catch(()=>{});return()=>{disposed=true;};},[executionId,snapshot.execution.conversationId]);
    useEffect(()=>{if(initialMessageId)document.getElementById('group-message-'+initialMessageId)?.scrollIntoView({block:'nearest',behavior:'auto'});},[initialMessageId,snapshot.messages.length]);
    const pendingSend=useRef<{draft:number;executionId:string;payload:{clientId:string;channel:string;teamId?:string;text:string;locale:string;replyTo?:string;recipientIds?:string[];materialRefs?:MaterialRef[]}}|null>(null);
    useEffect(() => { draft.current++;if(channel!==initialTeamId){setChannel(initialTeamId);setRecipientIds([]);setMaterialRefs([]);setReplyTo('');}setError(''); }, [executionId, initialTeamId]);
    const team = snapshot.teams.find(t => t.id === channel), messages = snapshot.messages.filter(m => m.channel === 'all' || channel !== 'all' && m.teamId === channel), requests = snapshot.requests.filter(r => channel === 'all' || r.fromTeamId === channel || r.toTeamId === channel);
    const control = [...snapshot.controls].reverse().find(c => c.target.kind === 'team' && c.target.id === team?.id);
    const send = async () => { if (!text.trim() || sending || historical)
        return; const submitted = draft.current; setSending(true); setError(''); try {
        if(!pendingSend.current||pendingSend.current.draft!==submitted||pendingSend.current.executionId!==executionId)
            pendingSend.current={draft:submitted,executionId,payload:{clientId:uid(),channel:channel==='all'?'all':'team',teamId:team?.id,text,locale:getLocale(),...(replyTo?{replyTo}:{}),...(recipientIds.length?{recipientIds}:{}),...(materialRefs.length?{materialRefs}:{})}};
        const attempt=pendingSend.current;
        await api('/executions/' + attempt.executionId + '/messages', attempt.payload);
        if(pendingSend.current===attempt)pendingSend.current=null;
        if (draft.current === submitted){setText('');setReplyTo('');setMaterialRefs([]);}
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
    return <div className="hs-team-chat"><div className="hs-channel-header"><MessagesSquare size={18}/><label><span>{tr("Communication channel")}</span><select aria-label={tr("Communication channel")} value={channel} onChange={e => { draft.current++; setChannel(e.target.value);setRecipientIds([]);setMaterialRefs([]);setReplyTo(''); }}><option value="all">{tr("Everyone \u00B7 Shared notices")}</option>{snapshot.teams.map(t => <option key={t.id} value={t.id}>{t.name}{tr("\u00B7 Team-only")}</option>)}</select></label>{team && <button className="hs-icon" disabled={historical || !!control && ['requested', 'quiescing'].includes(control.state)} aria-label={control?.action === 'pause' && control.state === 'settled' ? tr("Resume current team") : tr("Pause current team")} onClick={() => void adjust()}>{control?.action === 'pause' && control.state === 'settled' ? <Play size={16}/> : <Pause size={16}/>}</button>}</div>
 <p className="hs-channel-scope">{channel === 'all' ? tr("Send to all teams. Private team communication stays in each team.") : tr("Send only to \u201C{0}\u201D; all-members notices remain visible.", [team?.name])}{tr("Register business requirement changes in the main conversation.")}</p>
 {control && <div className={'hs-notice ' + (control.state === 'settled' ? '' : 'warn')}>{control.state === 'settled' ? control.action === 'pause' ? tr("Selected scope paused") : tr("Selected scope resumed") : statusName(control.state)}<small>{tr("Receipt")}{control.id.slice(-8)}</small></div>}
 <div className="hs-team-messages">{!messages.length && <div className="hs-empty"><MessagesSquare size={30}/><strong>{tr("Ask the current channel")}</strong><p>{tr("Ask about progress or exchange evidence. Reply states are retained.")}</p></div>}
 {messages.map(m => { const replyTasks=snapshot.tasks.filter(t=>t.chatMessageId===m.id),pending=replyTasks.filter(t=>t.status!=='done'),awaiting=m.sender.kind==='human'&&m.replyRequested&&!m.replyHandled&&!m.replyCancelled,failures=pending.filter(t=>['blocked','failed','unknown','paused','awaiting_submission'].includes(t.status)),failed=failures.length>0,running=pending.some(t=>['running','quiescing'].includes(t.status)),retryable=failed&&!pending.some(t=>['ready','queued','running','quiescing'].includes(t.status))&&pending.every(t=>t.nativeStopConfirmed&&t.status!=='unknown'&&!t.held); return <article id={"group-message-"+m.id} data-group-message={m.id} data-selected={m.id===initialMessageId} key={m.id} className={'hs-group-message ' + m.sender.kind}><div><strong>{m.sender.kind === 'human' ? tr("You") : snapshot.agents.find(a => a.id === m.sender.id)?.name || tr("Team member")}</strong><span>{m.channel === 'all' ? tr("Everyone") : tr("Within team")}</span><time>{clock(m.createdAt)}</time></div>{m.sender.kind==='human'?<p>{m.text}</p>:<Markdown text={m.text}/>}{m.replyTo && <small>{tr("Reply registered")}</small>}{!!m.recipientIds?.length&&<small>@ {m.recipientIds.map(id=>snapshot.agents.find(a=>a.id===id)?.name||id).join(', ')}</small>}{!!m.materialRefs?.length&&<small>{tr('{0} fixed source versions',[m.materialRefs.length])}</small>}{m.replyCancelled&&<small>{tr('Reply cancelled; the sent message remains recorded.')}</small>}{!historical&&<button className="hu-message-evidence" aria-label={tr('Reply to message')} onClick={()=>{draft.current++;setReplyTo(m.id);}}>{tr('Reply')}</button>}{onInspect&&<button className="hu-message-evidence" aria-label={tr("Inspect message evidence")} onClick={()=>onInspect({messageId:m.id})}>{tr("Related logs")} ↗</button>}{awaiting&&!historical&&<button className="hu-message-evidence" aria-label={tr('Cancel team reply')} onClick={()=>{let clientId=cancelIds.current.get(m.id);if(!clientId){clientId=uid();cancelIds.current.set(m.id,clientId);}void api('/executions/'+executionId+'/messages/'+m.id+'/cancel',{clientId}).then(refresh).catch(e=>setError(e.message));}}>{running?tr('Stop this reply'):tr('Cancel queued reply')}</button>}{awaiting && <div className={'hs-reply-state ' + (failed ? 'warn' : '')} role="status"><span>{running?tr("Team is replying"):failed?pending.some(t=>t.status==='unknown')?tr("Reply outcome needs reconciliation"):tr("Team reply incomplete"):tr("Awaiting team reply")}</span>{replyTasks.length>1&&<small>{tr("{0} of {1} replies received",[replyTasks.length-pending.length,replyTasks.length])}</small>}{pending.map(task=><small className="hs-recipient-reply" key={task.id}>{snapshot.agents.find(a=>a.id===task.preferredAgentId)?.name||tr("Team member")} · {statusName(task.status)}{task.reason?' · '+reasonName(task.reason):''}</small>)}{failed&&<button aria-label={tr("Retry team reply")} disabled={historical||!retryable||retrying===m.id} onClick={()=>void retry(m.id)}><RotateCcw size={12}/>{tr("Retry reply")}</button>}</div>}</article>; })}
 {requests.map(r => <div className="hs-request" key={r.id}><div>{snapshot.teams.find(t => t.id === r.fromTeamId)?.name}<ArrowRight size={12}/>{snapshot.teams.find(t => t.id === r.toTeamId)?.name}<span>{statusName(r.status)}</span></div><Markdown text={r.message}/>{['blocked', 'escalated'].includes(r.status) && <RequestAnswer executionId={executionId} requestId={r.id} historical={historical} refresh={refresh}/>}</div>)}
 </div>{error && <p role="alert" className="hs-error">{systemText(error)}</p>}<MessageAddress onMaterialOpen={()=>void refreshMaterials()} members={snapshot.agents.filter(a=>!a.observedNative&&a.teamId===(team?.id||snapshot.teams.find(t=>!t.parentId)?.id)&&!['lost','retired','quarantined','unknown'].includes(a.status))} materials={[...materials,...snapshot.artifacts.filter(a=>a.verified&&!a.workspaceDelta).map(a=>({name:a.path,ref:{kind:'artifact' as const,id:a.id,version:a.version,digest:a.digest}}))]} recipientIds={recipientIds} materialRefs={materialRefs} reply={snapshot.messages.find(m=>m.id===replyTo)} onRecipients={ids=>{draft.current++;setRecipientIds(ids);}} onMaterials={refs=>{draft.current++;setMaterialRefs(refs);}} onClearReply={()=>{draft.current++;setReplyTo('');}} disabled={historical||sending}/><div className="hs-group-compose"><textarea aria-label={tr("Message the current channel")} placeholder={historical ? tr("Return to live mode to continue communicating") : channel === 'all' ? tr("Message all teams\u2026") : tr("Message {0}\u2026", [team?.name])} value={text} disabled={historical} onChange={e => { draft.current++; setText(e.target.value); }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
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

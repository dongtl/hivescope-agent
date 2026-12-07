import {Markdown} from '../Markdown';
import { tr, useLocale, getLocale, systemText, formatClock, LanguageSelector } from "../i18n";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Hexagon, Plus, MessageSquare, ArrowUpRight, PanelRightClose, Network, Menu, X, RotateCcw, CircleHelp, ChevronDown, Sparkles, Files, ArrowRight, Radio, FolderClock, ListChecks, ScrollText, History, Trash2, HardDrive } from 'lucide-react';
import { useConversation } from './useConversation';
import {MainActivity} from '../executions/WorkProgress';
import { Composer } from './Composer';
import {PermissionMenu,ApprovalInbox,NativeEffects} from './Permissions';
import { Attachments } from './Attachments';
import { api, clock, uid, statusName, type Capability, type Message,type ConversationSnapshot } from './model';
import {useProject} from '../projects/useProject';
import {ProjectPicker} from '../projects/ProjectPicker';
import {ProcessPanel} from '../projects/ProcessPanel';
import {useDraft} from '../projects/useDraft';
import type {ProjectWork} from '../projects/model';
import { WorkHistory, type WorkItem } from '../workspace/WorkHistory';
import { readWorkTab, type WorkTab } from '../workspace/WorkTabs';
import {useWorkNavigation} from '../workspace/useWorkNavigation';
import { ItemMenu, shortTitle, type ManagedItem, type ManagementAction } from '../workspace/ItemMenu';
import { ManagementDialog } from '../workspace/ManagementDialog';
import { Trash } from '../workspace/Trash';
import { FileSettings } from '../workspace/FileSettings';
import { LocalWorkspace } from '../workspace/LocalWorkspace';
import './style.css';
import '../workspace/style.css';
import '../workspace/management.css';
import '../workspace/unified.css';
const HistoricalWork = lazy(() => import('../LegacyApp'));
export default function ConversationApp() {
    useLocale();
    const [storageOpen, setStorageOpen] = useState(false),[viewingHistory,setViewingHistory]=useState(new URLSearchParams(location.search).has('cursor'));
    useEffect(()=>{const read=()=>setViewingHistory(new URLSearchParams(location.search).has('cursor'));window.addEventListener('hivescope:inspection',read);window.addEventListener('popstate',read);return()=>{window.removeEventListener('hivescope:inspection',read);window.removeEventListener('popstate',read);};},[]);
    const [localTarget,setLocalTarget]=useState<ConversationSnapshot|null>(null),[localConnectionTarget,setLocalConnectionTarget]=useState<string>();
    const [localOpen, setLocalOpen] = useState(false), [localKind, setLocalKind] = useState<'file' | 'project' | 'manage'>('project');
    const project=useProject();
    const chat = useConversation(new URLSearchParams(location.search).get('conversation'),project.id);
    const [recordId, setRecordId] = useState(new URLSearchParams(location.search).get('run') || ''), [historyOpen, setHistoryOpen] = useState(() => ['history', 'legacy', 'trash'].includes(new URLSearchParams(location.search).get('view') || '') && !new URLSearchParams(location.search).has('run'));
    const [historyMode, setHistoryMode] = useState(new URLSearchParams(location.search).get('view') === 'trash' ? 'trash' : 'active'), [management, setManagement] = useState<{
        item: ManagedItem;
        action: ManagementAction;
    } | null>(null), [removedWorkIds, setRemovedWorkIds] = useState<string[]>([]);
    const [records, setRecords] = useState<WorkItem[]>([]), [recordLoading, setRecordLoading] = useState(true), [recordError, setRecordError] = useState(''), [routeNotice, setRouteNotice] = useState('');
    const indexTicket = useRef(0), indexFlight = useRef<Promise<void> | null>(null);
    const refreshRecords = useCallback((force = false) => { if (indexFlight.current && !force)
        return indexFlight.current; const ticket = ++indexTicket.current; setRecordLoading(true); const pending = (async () => { try {
        const result = await api<{
            works: WorkItem[];
        }>('/workspace/works');
        if (ticket === indexTicket.current) {
            setRecords(result.works);
            setRecordError('');
        }
    }
    catch (e) {
        if (ticket === indexTicket.current)
            setRecordError((e as Error).message);
    }
    finally {
        if (ticket === indexTicket.current)
            setRecordLoading(false);
    } })().finally(() => { if (indexFlight.current === pending)
        indexFlight.current = null; }); indexFlight.current = pending; return pending; }, []);
    useEffect(() => { void refreshRecords(); const timer = setInterval(() => void refreshRecords(), 7000); return () => { clearInterval(timer); indexTicket.current++; }; }, [refreshRecords]);
    const [text,setText]=useDraft(project.id,chat.id,chat.navigationGeneration);
    const [clientId, setClientId] = useState(uid), [selectedFiles, setSelectedFiles] = useState<string[]>([]), [sidebar, setSidebar] = useState(false), [sending, setSending] = useState(false), [capability, setCapability] = useState<Capability | null>(null);
    const {inspectFor,executionId,setExecutionId,expanded,setExpanded,overviewSelected,setOverviewSelected,workTab,setWorkTab,targetExecutionId,setTargetExecutionId}=useWorkNavigation(project.id,chat.id,project.overview?.works.filter(w=>!removedWorkIds.includes(w.id)));
    const messagePane=useRef<HTMLDivElement>(null),nearBottom=useRef(true),messageCount=useRef(0),readingChat=useRef(chat.id),[unread,setUnread]=useState(0);
    const end = useRef<HTMLDivElement>(null), seenFiles = useRef(new Set<string>()), initialKey = useRef(chat.id);
    const draftClient = useRef(clientId), sendingTicket = useRef(0);
    const removedDrafts = useRef(new Map<string, string>());
    if (chat.unavailable && chat.id)
        removedDrafts.current.set(chat.id, text);
    const [questionId, setQuestionId] = useState('');
    const navigation = useRef(chat.navigationGeneration);
    const nextDraft = () => { const next = uid(); draftClient.current = next; setClientId(next); };
    useEffect(() => { if (navigation.current !== chat.navigationGeneration) {
        navigation.current = chat.navigationGeneration;
        sendingTicket.current++;
        setSending(false);
        setLocalOpen(false);
        setLocalTarget(null);

        nextDraft();
        setQuestionId('');
    } }, [chat.navigationGeneration]);
    useEffect(() => { if (chat.workspaceVersion > 0)
        void refreshRecords(true); }, [chat.workspaceVersion, refreshRecords]);
    useEffect(() => { if (chat.unavailable) {
        setExpanded(false);
        setExecutionId('');
        setTargetExecutionId('');
        setQuestionId('');
    } }, [chat.unavailable]);
    const snapshot = chat.snapshot?.conversation.id === chat.id ? chat.snapshot : null, works = snapshot?.conversation.executionIds.filter(id => !removedWorkIds.includes(id)) || [], busy = sending || ['running', 'queued'].includes(snapshot?.activity || ''), readiness = snapshot?.capability || capability;
    const activeLocal = snapshot?.connections?.find(c => c.id === snapshot.conversation.localConnectionId && c.status === 'active');
    const selectedContext = useRef({ chatId: chat.id, recordId, executionId, works, projectId:project.id, navigation:chat.navigationGeneration });
    selectedContext.current = { chatId: chat.id, recordId, executionId, works, projectId:project.id, navigation:chat.navigationGeneration };
    useEffect(() => { if (snapshot)
        setRemovedWorkIds(ids => ids.filter(id => snapshot.conversation.executionIds.includes(id))); }, [snapshot?.workspaceVersion]);
    useEffect(()=>{if(!snapshot||!project.overview||snapshot.conversation.projectId!==project.id)return;const url=new URL(location.href),requested=url.searchParams.get('execution');if(requested&&!project.overview.works.some(w=>w.id===requested)){for(const key of ['execution','cursor','panel','teamId','agentId','taskId','messageId','eventSeq'])url.searchParams.delete(key);history.replaceState({},'',url);window.dispatchEvent(new Event('hivescope:inspection'));setRouteNotice(tr('The linked work does not belong to this conversation. Open the relevant work from Work history.'));}},[snapshot?.conversation.id,project.id,project.overview]);
    useEffect(() => { void refreshRecords(); }, [works.join(','), refreshRecords]);
    useEffect(() => { if (questionId && snapshot?.questions.some(q => q.id === questionId && q.status !== 'pending'))
        setQuestionId(''); }, [questionId, snapshot?.questions]);
    const title = historyOpen ? (historyMode === 'trash' ? tr("Trash") : tr("Work history")) : recordId ? records.find(r => r.kind === 'run' && r.id === recordId)?.title || tr("Work details") : chat.unavailable ? tr("Deleted conversation") : snapshot?.conversation.title || tr("New chat");
    useEffect(() => { document.title = title + ' · HiveScope Agent'; }, [title]);
    useEffect(() => { void api<{
        v2: Capability;
    }>('/config').then(c => setCapability(c.v2)).catch(() => { }); }, []);
    useEffect(() => { if(readingChat.current!==chat.id){readingChat.current=chat.id;nearBottom.current=true;messageCount.current=0;setUnread(0);}const added=Math.max(0,chat.messages.length-messageCount.current);messageCount.current=chat.messages.length;if(nearBottom.current){end.current?.scrollIntoView({block:'end',behavior:'auto'});}else if(added)setUnread(value=>value+added); }, [chat.id,chat.messages.length,snapshot?.activity]);
    useEffect(() => { if (initialKey.current !== chat.id) {
        initialKey.current = chat.id;
        seenFiles.current = new Set();
        setSelectedFiles([]);
    } }, [chat.id]);
    useEffect(() => { const ready = snapshot?.attachments.filter(a => a.parseStatus === 'ready' && !a.workspaceManifest) || []; const added = ready.filter(a => !seenFiles.current.has(a.id)); ready.forEach(a => seenFiles.current.add(a.id)); if (added.length)
        setSelectedFiles(ids => [...new Set([...ids, ...added.map(a => a.id)])]); }, [snapshot?.attachments]);
    useEffect(() => { if (!snapshot || recordId || historyOpen)
        return; if (project.overview && executionId && !works.includes(executionId) && !project.overview.works.some(w=>w.id===executionId)) {
        setExecutionId(works.at(-1) || '');
        setExpanded(false);
        setRouteNotice(tr("The linked work does not belong to this conversation. Open the relevant work from Work history."));
        const url = new URL(location.href);
        for (const key of ['execution', 'cursor', 'panel'])
            url.searchParams.delete(key);
        history.replaceState({}, '', url);
    }
    }, [snapshot?.conversation.id, works.join(','), executionId, recordId, historyOpen,project.overview,overviewSelected]);
    useEffect(() => { if (recordId || historyOpen || !executionId || !project.overview?.works.some(w=>w.id===executionId))
        return; const url = new URL(location.href); if (expanded) {
        url.searchParams.set('execution', executionId);
        url.searchParams.set('panel', workTab);
    }
    else {
        url.searchParams.delete('execution');
        url.searchParams.delete('cursor');
        url.searchParams.delete('panel');
    } history.replaceState({}, '', url); }, [expanded, executionId, workTab, recordId, historyOpen,project.overview]);
    useEffect(() => { const url = new URL(location.href); if (url.searchParams.get('view') === 'legacy') {
        if (url.searchParams.has('run'))
            url.searchParams.delete('view');
        else
            url.searchParams.set('view', 'history');
        history.replaceState({}, '', url);
    } const pop = () => { const p = new URLSearchParams(location.search); setRecordId(p.get('run') || ''); setHistoryOpen(['history', 'trash'].includes(p.get('view') || '')); setHistoryMode(p.get('view') === 'trash' ? 'trash' : 'active'); setExecutionId(p.get('execution') || ''); setExpanded(p.has('execution')); setWorkTab(readWorkTab()); setSidebar(false); }; window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);
    const changeText = (next: string) => { setText(next); nextDraft(); };
    const send = async () => {
        if (chat.unavailable || busy || (snapshot?.permissions?.state==='changing'||snapshot?.permissions?.state==='blocked') || (!text.trim() && !selectedFiles.length))
            return;
        const ticket = ++sendingTicket.current, submitted = clientId;
        setSending(true);
        try {
            if (await chat.send({ text, attachmentIds: selectedFiles, clientId, ...(targetExecutionId ? { executionId: targetExecutionId } : {}), ...(questionId ? { questionId } : {}) }) && draftClient.current === submitted) {
                setText('');
                if (chat.id)
                    removedDrafts.current.delete(chat.id);
                nextDraft();
                setSelectedFiles([]);
                setQuestionId('');
            }
        }
        catch (error) {
            if (sendingTicket.current === ticket)
                chat.setError((error as Error).message);
        }
        finally {
            if (sendingTicket.current === ticket)
                setSending(false);
        }
    };
    const choose = (id: string | null) => { setOverviewSelected(false); setRouteNotice(''); sendingTicket.current++; setSending(false); chat.select(id); setRecordId(''); setHistoryOpen(false); setSidebar(false);  nextDraft(); };
    const openHistory = () => { setHistoryMode('active'); setRouteNotice(''); sendingTicket.current++; setSending(false); chat.select(null, false); setRecordId(''); setHistoryOpen(true); setExpanded(false); setExecutionId(''); setSidebar(false); const url = new URL(location.href); url.search = '?view=history'; url.hash = ''; history.pushState({}, '', url); void refreshRecords(); };
    const openWork = (item: WorkItem) => { setRouteNotice(''); sendingTicket.current++; setSending(false); setSidebar(false); setHistoryOpen(false); nextDraft(); const url = new URL(location.href); url.search = ''; url.hash = ''; if (item.kind === 'run') {
        chat.select(null, false);
        setRecordId(item.id);
        setExecutionId('');
        setExpanded(false);
        url.searchParams.set('run', item.id);
    }
    else {
        chat.select(item.conversationId!, false);
        setRecordId('');
        inspectFor(item.conversationId!,item.id,'scene');
        url.searchParams.set('conversation', item.conversationId!);
        url.searchParams.set('execution', item.id);
        url.searchParams.set('panel', 'scene');
    } history.pushState({}, '', url); };
    const openTrash = () => { openHistory(); setHistoryMode('trash'); const url = new URL(location.href); url.searchParams.set('view', 'trash'); history.replaceState({}, '', url); };
    const manage = (item: ManagedItem, action: ManagementAction) => setManagement({ item, action });
    const managementDone = async (item: ManagedItem, action: ManagementAction) => {
        const current = selectedContext.current;
        if (action === 'delete') {
            if (item.kind === 'conversation' && current.chatId === item.id)
                choose(null);
            if (item.kind === 'run' && current.recordId === item.id)
                openHistory();
            if (item.kind === 'execution') {
                setRemovedWorkIds(ids => [...ids, item.id]);
                setTargetExecutionId(id => id === item.id ? '' : id);
                if (current.executionId === item.id) {
                    setExecutionId(current.works.filter(id => id !== item.id).at(-1) || '');
                    setExpanded(false);
                    const url = new URL(location.href);
                    for (const key of ['execution', 'cursor', 'panel'])
                        url.searchParams.delete(key);
                    history.replaceState({}, '', url);
                }
            }
        }
        await Promise.all([refreshRecords(true), chat.refreshList(), project.refresh()]);
        const selected = selectedContext.current.chatId;
        if (selected && !(action === 'delete' && item.kind === 'conversation' && selected === item.id))
            await chat.refresh(selected).catch(() => { });
    };
    const restored = async (item: ManagedItem) => { setRemovedWorkIds(ids => ids.filter(id => id !== item.id)); await Promise.all([refreshRecords(true), chat.refreshList(),project.refreshList(),project.refresh()]); };
    const inspectWork = (tab: WorkTab) => { setOverviewSelected(false);if(!executionId)setExecutionId(works.at(-1)||'');setWorkTab(tab); setExpanded(true); };
    const inspectProjectWork=(work:ProjectWork)=>{setOverviewSelected(false);if(work.kind==='run'){openWork({...work,status:work.status} as WorkItem);return;}setExecutionId(work.id);setWorkTab('scene');setExpanded(true);};
    const selectProject=(id:string)=>{choose(null);project.select(id);};
    useEffect(()=>{if(snapshot?.conversation.projectId&&snapshot.conversation.projectId!==project.id)project.select(snapshot.conversation.projectId,false);},[snapshot?.conversation.id]);
    const scopedRecords=project.overview?records.filter(r=>project.overview!.works.some(w=>w.kind===r.kind&&w.id===r.id)):records;
    const conversationList=project.overview?.conversations||chat.list;

    const retryMessage = async (message: Message) => { const submitted = draftClient.current; if (await chat.retry(message) && draftClient.current === submitted && text === message.text) {
        setText('');
        nextDraft();
    } };
    const stop = async () => { if (!chat.id)
        return; try {
        await api('/conversations/' + chat.id + '/interrupt', {});
        await chat.refresh();
    }
    catch (e) {
        chat.setError((e as Error).message);
    } };
    return <div className={'hs-app ' + (expanded && !recordId && !historyOpen ? 'hs-expanded' : '')}>
    {sidebar && <button className="hs-backdrop" aria-label={tr("Close conversation list")} onClick={() => setSidebar(false)}/>}
    <aside className={'hs-sidebar ' + (sidebar ? 'is-open' : '')}><a className="hs-brand" href="/"><Hexagon size={27}/><strong>HiveScope Agent<span>{tr("Turn ideas into results, together")}</span></strong></a><ProjectPicker id={project.id} projects={project.projects} onSelect={selectProject} onCreate={project.create} onManage={async(action,title)=>{const current=await api<import('../projects/model').ProjectOverview>('/projects/'+project.id+'/overview');await api('/projects/'+project.id+'/'+action,{clientId:uid(),projectVersion:current.project.version,title});await project.refreshList();if(action==='delete')selectProject('project_personal');else await project.refresh();}}/><button className="hs-new" onClick={() => choose(null)}><Plus size={17}/>{tr("New chat")}</button><button className={'hs-history-nav ' + (historyOpen || recordId ? 'active' : '')} aria-label={tr("Work history")} onClick={openHistory}><FolderClock size={17}/><span>{tr("Work history")}</span>{records.length > 0 && <small>{records.length}</small>}</button><div className="hs-side-label">{tr("Recent chats")}<span>{conversationList.length || ''}</span></div><nav aria-label={tr("Recent chats")}>{conversationList.map(c => <div key={c.id} data-conversation-id={c.id} className={'hs-conversation-row ' + (!recordId && !historyOpen && chat.id === c.id ? 'active' : '')}><button className="hs-conversation-link" aria-label={c.title} onClick={() => choose(c.id)}><MessageSquare size={15}/><span className="hs-conversation-title" title={c.title}>{shortTitle(c.title)}</span>{c.executionIds.length > 0 && <i />}</button><ItemMenu item={{ kind: 'conversation', id: c.id, title: c.title }} onAction={manage}/></div>)}</nav><footer><button className="hs-storage-nav" aria-label={tr("Files and storage")} onClick={() => { setStorageOpen(true); setSidebar(false); }}><HardDrive size={14}/>{tr("Files and storage")}</button><button className="hs-trash-nav" aria-label={tr("Trash")} onClick={openTrash}><Trash2 size={14}/>{tr("Trash")}</button><div><i className={chat.connection === 'online' ? 'online' : 'warn'}/>{chat.connection === 'online' ? tr("Local service connected") : chat.connection === 'reconnecting' ? tr("Reconnecting") : tr("Connection needs recovery")}</div><span>{tr("Conversations, collaboration and records together")}</span></footer></aside>
    <div className="hs-workspace"><header className="hs-header"><button className="hs-mobile-menu hs-icon" aria-label={tr("Open conversation list")} onClick={() => setSidebar(true)}><Menu size={20}/></button><div className="hs-breadcrumb"><span>{tr("Workspace")}</span><b>/</b><strong>{title}</strong></div><div className="hs-header-right"><LanguageSelector/><span className={'hs-model ' + (readiness?.ready ? '' : 'warn')}><i />{readiness?.model || tr("Checking model")}</span>{!recordId && !historyOpen && <button className="hs-outline hs-expand-button" aria-label={expanded ? tr("Collapse collaboration") : tr("Expand collaboration")} onClick={() => setExpanded(v => !v)}>{expanded ? <PanelRightClose size={16}/> : <Network size={16}/>}{expanded ? tr("Collapse collaboration") : tr("Expand collaboration")}<span>{works.length||''}</span></button>}</div></header>
      {!recordId && !historyOpen && !!works.length && <section className="hs-work-context" aria-label={tr("Work in this conversation")}><div><Network size={16}/><label>{tr("Inspect work")}<select aria-label={tr("Inspect work")} value={executionId} onChange={e => { setExecutionId(e.target.value); const url = new URL(location.href); url.searchParams.delete('cursor'); history.replaceState({}, '', url); }}>{works.map((id, i) => <option key={id} value={id}>{records.find(r => r.kind === 'execution' && r.id === id)?.title || tr("Work ") + (i + 1) + ' · ' + id.slice(-6)}</option>)}</select></label></div><div className="hs-work-shortcuts"><button aria-label={tr("View task list")} onClick={() => inspectWork('tasks')}><ListChecks size={14}/><span>{tr("Task")}</span></button><button aria-label={tr("View logs and diagnostics")} onClick={() => inspectWork('logs')}><ScrollText size={14}/><span>{tr("Logs and diagnostics")}</span></button><button aria-label={tr("View collaboration replay")} onClick={() => inspectWork('replay')}><History size={14}/><span>{tr("Replay")}</span></button></div></section>}
      <main className="hs-main">{historyOpen ? (historyMode === 'trash' ? <Trash onRestore={restored}/> : <WorkHistory works={scopedRecords} loading={recordLoading} error={systemText(recordError)} onRetry={() => void refreshRecords()} onOpen={openWork} onNew={() => choose(null)} onManage={manage}/>) : recordId ? <Suspense fallback={<div className="hs-empty">{tr("Loading work records\u2026")}</div>}><HistoricalWork key={recordId} runId={recordId}/></Suspense> : <><section className="hs-conversation" aria-label={tr("Main conversation")}><div className="hs-messages" ref={messagePane} onScroll={e=>{const el=e.currentTarget;nearBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<70;if(nearBottom.current)setUnread(0);}}>{routeNotice && <div className="hs-notice warn" role="status">{systemText(routeNotice)}</div>}
        {chat.unavailable && <div className="hs-removed-conversation" role="status"><Trash2 size={27}/><h2>{tr("This conversation is in Trash")}</h2><p>{tr("Previous content is hidden. Your unsent draft is retained below and can be edited or sent after restoring the conversation.")}</p></div>}
        {!chat.messages.length && !chat.unavailable && <div className="hs-welcome"><div className="hs-welcome-art" aria-hidden="true"><div /><Hexagon size={42} strokeWidth={1.2}/><span /><i /></div><p className="hs-eyebrow">{tr("YOUR IDEAS. A SHARED EFFORT.")}</p><h1>{tr("Start collaborating with a message.")}</h1><p>{tr("Discuss an idea or hand it to the swarm.")}<br />{tr("It organizes teams as needed, and you can join at any time.")}</p><div className="hs-suggestions"><button onClick={() => changeText(tr("Help me assess whether this idea is feasible"))}><Sparkles size={19}/><strong>{tr("Think it through")}</strong><span>{tr("Discuss ideas and approaches")}</span><ArrowRight size={15}/></button><button onClick={() => document.querySelector<HTMLInputElement>('[data-upload-input]')?.click()}><Files size={19}/><strong>{tr("Start with sources")}</strong><span>{tr("Read code, data or documents")}</span><ArrowRight size={15}/></button></div></div>}
        {chat.messages.map(m => <article className={'hs-message ' + m.role} key={m.id}><div className="hs-avatar">{m.role === 'assistant' ? <Hexagon size={18}/> : tr("You")}</div><div className="hs-message-body"><div className="hs-message-meta"><strong>{m.role === 'assistant' ? m.discussionSummary?tr("Discussion summary"):m.displayName||tr("Main assistant") : tr("You")}</strong><time>{clock(m.createdAt)}</time>{m.status && !['completed'].includes(m.status) && <span className={'hs-badge ' + m.status}>{statusName(m.status)}</span>}</div><div className="hs-message-text">{m.role==='assistant'?<Markdown text={m.text || tr("Files added. Please review them first.")}/>:m.text || tr("Files added. Please review them first.")}</div>{m.workDelivery&&m.executionId&&<button className="hp-back" onClick={()=>{setExecutionId(m.executionId!);setExpanded(true);setWorkTab('files');}}>{tr('View outputs and delivery evidence')}</button>}{m.supersedesMessageId&&<small>{tr("Replaces an earlier discussion summary")}</small>}{m.discussionSummary&&m.executionId&&<button className="hp-back" onClick={()=>{setExecutionId(m.executionId!);setExpanded(true);setWorkTab("chat");}}>{tr("View this discussion")}</button>}{!!m.attachmentIds?.length && <div className="hs-message-files"><Files size={12}/>{tr("Citing")}{m.attachmentIds.length}{tr(" sources")}</div>}{m.error && <div className="hs-message-error"><span>{systemText(m.error.message)}</span>{['failed', 'interrupted'].includes(m.status || '') && <button aria-label={tr("Retry this message")} onClick={() => void retryMessage(m)}><RotateCcw size={13}/>{tr("Retry")}</button>}{m.status === 'unknown' && <button onClick={() => chat.reconcile()}>{tr("Reconcile operation results")}</button>}</div>}</div></article>)}
        {(busy||snapshot?.activityDetail?.phase==='failed'&&!!snapshot.activityDetail.continuingWorkCount) && <MainActivity detail={snapshot?.activityDetail}/>}
        {!!works.length && !expanded && <button className="hs-work-card" onClick={() => setExpanded(true)}><div className="hs-work-card-icon"><Network size={22}/></div><div><strong>{tr("Collaboration registered")}</strong><span>{works.length}{tr(" works \u00B7 Inspect real assignments, communication and delivery")}</span></div><ArrowUpRight size={18}/></button>}
        {chat.id&&!chat.unavailable&&<><ApprovalInbox key={'approvals-'+chat.id} conversationId={chat.id} rows={snapshot?.approvals||[]} refresh={id=>chat.refresh(id)} onInspect={id=>{setExecutionId(id);setWorkTab('logs');setExpanded(true);}}/><NativeEffects key={'effects-'+chat.id} conversationId={chat.id} headSeq={snapshot?.headSeq||0} refresh={id=>chat.refresh(id)} onInspect={id=>{setExecutionId(id);setWorkTab('logs');setExpanded(true);}}/></>}
        {snapshot?.questions.filter(q => q.status === 'pending').map(q => <div className="hs-question" key={q.id}><CircleHelp size={18}/><div><Markdown className="hs-question-text" text={q.question}/><span>{tr("Choose a question to answer, then reply below.")}</span><button onClick={() => setQuestionId(q.id)}>{tr("Answer this question")}</button>{q.options.map(option => <button key={option} onClick={() => { setQuestionId(q.id); changeText(option); }}>{option}</button>)}</div></div>)}
        <div ref={end}/></div>
        {!!unread&&<button className="hu-new-messages" aria-label={tr('Scroll to latest messages')} onClick={()=>{nearBottom.current=true;setUnread(0);end.current?.scrollIntoView({block:'end',behavior:'auto'});}}>{tr('{0} new messages',[unread])}<ArrowRight size={13}/></button>}<div className="hs-compose-area">{project.overview?.project.status==='archived'&&<div className="hs-notice warn" role="status">{tr('This project is archived. Restore it to continue working.')}</div>}{chat.connection === 'reconnecting' && <div className="hs-notice" role="status"><Radio size={14}/>{tr("Connection interrupted. Retrieving records; your draft is retained.")}</div>}{readiness && !readiness.ready && <div className="hs-notice warn" role="status">{systemText(readiness.issue) || tr("The model environment is not ready. Check the server configuration.")}</div>}{chat.error && <div className="hs-notice warn" role="alert">{systemText(chat.error)}<button className="hs-icon" aria-label={tr("Dismiss notice")} onClick={() => chat.setError('')}><X size={13}/></button></div>}
          {activeLocal && <button className="hs-local-chip" aria-label={tr("Manage local workspace")} onClick={() => { setLocalKind('manage'); setLocalOpen(true); }}><HardDrive size={13}/><span>{activeLocal.path.split(/[\\/]/).filter(Boolean).at(-1)}</span><small>{activeLocal.fileCount}{tr(" files \u00B7")}{activeLocal.allowCommands ? tr("Commands enabled") : tr("File copies")}</small><ChevronDown size={12}/></button>}
          <Attachments conversationId={chat.id} attachments={snapshot?.attachments.filter(a => !a.workspaceManifest) || []} onParsed={() => chat.refresh(chat.id)} onCite={citation => changeText(text + (text ? '\n' : '') + citation)} uploads={chat.uploads} selected={selectedFiles} onToggle={id => setSelectedFiles(items => items.includes(id) ? items.filter(v => v !== id) : [...items, id])} onRetry={item => void chat.upload(item.file, item.clientId).catch(e => chat.setError((e as Error).message))}/>
          {<label className="hs-work-target" aria-label={tr("Message recipient")}>{tr("Work targeted by this message")}<select aria-label={tr("Current work")} value={targetExecutionId} onChange={e => setTargetExecutionId(e.target.value)}><option value="">{tr("Main assistant · no work targeted")}</option>{works.map((id, i) => <option key={id} value={id}>{tr("Work")}{i + 1} · {id.slice(-6)}</option>)}</select><ChevronDown size={13}/></label>}
          {viewingHistory&&<p className="hu-live-recipient" role="status">{tr("You are viewing history. Messages still go to the live conversation.")}</p>}{questionId && <div className="hs-notice">{tr("Answering: ")}{snapshot?.questions.find(q => q.id === questionId)?.question}<button onClick={() => setQuestionId('')}>{tr("Cancel answer")}</button></div>}<Composer permissions={<PermissionMenu key={project.id+':'+(chat.id||'new')} conversationId={chat.id} settings={snapshot?.permissions} ensure={chat.ensure} refresh={id=>chat.refresh(id)} locked={chat.unavailable||project.overview?.project.status==='archived'} onLocal={()=>{setLocalKind('manage');setLocalOpen(true);}}/>} onLocal={kind => { setLocalKind(kind); setLocalOpen(true); }} text={text} onText={changeText} onSend={() => void send()} onFiles={files => { if (!chat.unavailable)
            void chat.addFiles(files); }} locked={chat.unavailable||project.overview?.project.status==='archived'} busy={busy} onStop={() => void stop()} disabled={chat.unavailable || project.overview?.project.status==='archived' || busy || (snapshot?.permissions?.state==='changing'||snapshot?.permissions?.state==='blocked') || (!text.trim() && !selectedFiles.length) || chat.uploads.some(u => ['uploading', 'processing'].includes(u.status))}/><p className="hs-compose-hint">{selectedFiles.length ? tr("Citing {0} sources \u00B7 ", [selectedFiles.length]) : ''}{tr("Original sources, execution and review results remain traceable.")}</p></div>
      </section>{expanded && <ProcessPanel key={project.id} projectId={project.id} conversationId={chat.id} conversationHeadSeq={snapshot?.headSeq||0} overview={project.overview} events={project.events} connection={project.connection} error={project.error} executionId={project.overview&&(!chat.id||snapshot?.conversation.projectId===project.id)&&project.overview.works.some(w=>w.id===executionId)?executionId:''} workTab={workTab} onTabChange={setWorkTab} onOpenWork={inspectProjectWork} onOverview={()=>{setOverviewSelected(true);setExecutionId('');const url=new URL(location.href);for(const key of ['execution','cursor','panel'])url.searchParams.delete(key);history.replaceState({},'',url);}} onClose={()=>setExpanded(false)} ensure={chat.ensure} onRefresh={async()=>{await Promise.all([project.refresh(),chat.refresh(chat.id),chat.refreshList()]);}} attachments={snapshot?.attachments||[]} localConnections={snapshot?.connections||[]} onOpenLocal={(id,connectionId)=>{const origin={...selectedContext.current};void api<ConversationSnapshot>('/conversations/'+id).then(next=>{if(selectedContext.current.projectId!==origin.projectId||selectedContext.current.navigation!==origin.navigation||next.conversation.projectId!==origin.projectId)return;setLocalTarget(next);setLocalConnectionTarget(connectionId&&next.connections?.some(c=>c.id===connectionId)?connectionId:undefined);setLocalKind('manage');setLocalOpen(true);}).catch(e=>{if(selectedContext.current.projectId===origin.projectId&&selectedContext.current.navigation===origin.navigation)chat.setError(e.message);});}}/>}</>}</main>
    </div>{localOpen && <LocalWorkspace conversationId={localTarget?.conversation.id||chat.id} connections={localTarget?.connections||snapshot?.connections || []} activeConnectionId={localConnectionTarget||localTarget?.conversation.localConnectionId||snapshot?.conversation.localConnectionId} initialKind={localKind} ensure={localTarget?async()=>localTarget.conversation.id:chat.ensure} onRefresh={localTarget?async(id)=>{if(id)setLocalTarget(await api<ConversationSnapshot>('/conversations/'+id));}:chat.refresh} onClose={() => {setLocalOpen(false);setLocalTarget(null);setLocalConnectionTarget(undefined);}} onInspect={id => { setLocalOpen(false); setExecutionId(id); setWorkTab('files'); setExpanded(true); }}/>}{storageOpen && <FileSettings onClose={() => setStorageOpen(false)}/>} {management && <ManagementDialog key={management.item.kind + management.item.id + management.action} item={management.item} action={management.action} onClose={() => setManagement(null)} onDone={managementDone}/>}
  </div>;
}

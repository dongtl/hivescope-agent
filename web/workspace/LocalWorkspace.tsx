import { tr, useLocale, getLocale, systemText, formatClock, LanguageSelector } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen, FilePlus2, FolderGit2, X, RefreshCw, Unplug, ShieldCheck, FileDiff, Terminal, ChevronRight, CheckCircle2, Download } from 'lucide-react';
import { api, bytes, uid, type LocalConnection } from '../conversations/model';
import './local.css';
type Change = {
    path: string;
    action: string;
    baseDigest: string | null;
    digest: string | null;
    size: number;
};
type Draft = {
    id: string;
    kind: string;
    activationId: string;
    createdAt: number;
};
type Diff = {
    id: string;
    changes: Change[];
    draftId: string;
    connectionId: string;
};
type TextPart = {
    content?: string;
    binary?: boolean;
    size: number;
    eof?: boolean;
};
type FileDiffData = {
    path: string;
    action: string;
    before: TextPart;
    after: TextPart;
};
type CommandLog = {
    id: string;
    state: string;
    command?: string;
    cwd?: string;
    startedAt?: number;
    result?: {
        stdout?: string;
        stderr?: string;
        exitCode?: number | null;
        stopConfirmed?: boolean;
        errorCode?: string;
        cancelled?: boolean;
        timedOut?: boolean;
        truncated?: boolean;
    };
};
type Candidate = {
    id: string;
    executionId: string;
    status: string;
    title: string;
    changes: Change[];
};
type Apply = {
    id: string;
    status: string;
    createdAt: number;
    changes: Change[];
    backupPaths: string[];
};
const defaultExcludes = '.git\nnode_modules\n.venv\n__pycache__\n.env\n.env.*\n.npmrc\n.pypirc\n.netrc';
const actionName: Record<string, string> = { get add() {
        return tr("Add");
    }, get modify() {
        return tr("Modify");
    }, get delete() {
        return tr("Delete");
    } };
export function LocalWorkspace({ conversationId, connections, activeConnectionId, initialKind = 'project', ensure, onRefresh, onClose, onInspect }: {
    conversationId: string | null;
    connections: LocalConnection[];
    activeConnectionId?: string;
    initialKind?: 'file' | 'project' | 'manage';
    ensure: () => Promise<string>;
    onRefresh: (id: string) => Promise<unknown>;
    onClose: () => void;
    onInspect: (executionId: string) => void;
}) {
    useLocale();
    const dialog = useRef<HTMLDialogElement>(null), controller = useRef(new AbortController()), mounted = useRef(true), lastCommand = useRef({ key: '', id: uid() });
    const [tab, setTab] = useState('connect'), [kind, setKind] = useState(initialKind === 'file' ? 'file' : 'project'), [selected, setSelected] = useState(activeConnectionId || connections.filter(c => c.status === 'active').at(-1)?.id || ''), [path, setPath] = useState(''), [files, setFiles] = useState<string[]>([]), [write, setWrite] = useState(false), [commands, setCommands] = useState(false), [autoApply, setAutoApply] = useState(false), [excludes, setExcludes] = useState(defaultExcludes), [pending, setPending] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
    const [drafts, setDrafts] = useState<Draft[]>([]), [draftId, setDraftId] = useState(''), [diff, setDiff] = useState<Diff | null>(null), [file, setFile] = useState<FileDiffData | null>(null), [logs, setLogs] = useState<CommandLog[]>([]), [candidates, setCandidates] = useState<Candidate[]>([]), [applies, setApplies] = useState<Apply[]>([]);
    const current = connections.find(c => c.id === selected), loadTicket = useRef(0), fileTicket = useRef(0), reviewTicket = useRef(0), scope = useRef({ id: selected, tab, generation: 0 }), [loadedScope, setLoadedScope] = useState('');
    if (scope.current.id !== selected || scope.current.tab !== tab)
        scope.current = { id: selected, tab, generation: scope.current.generation + 1 };
    const scoped = loadedScope === selected;
    useEffect(() => { mounted.current = true; controller.current = new AbortController(); const d = dialog.current!; d.showModal(); return () => { mounted.current = false; controller.current.abort(); d.close(); }; }, []);
    useEffect(() => { if (!selected && connections.length)
        setSelected(connections.find(c => c.status === 'active')?.id || connections[0].id); }, [connections, selected]);
    useEffect(() => { if (current && initialKind === 'manage') {
        setPath(current.path);
        setWrite(current.mode === 'write');
        setCommands(current.configuredAllowCommands ?? current.allowCommands);
        setAutoApply(current.autoApply);
        setExcludes(current.excludes.join('\n'));
    } }, [current?.id, initialKind]);
    const post = async <T,>(action: string, body: Record<string, unknown>, id?: string): Promise<T> => { const target = id || conversationId || await ensure(), key = JSON.stringify([target, action, body]); if (lastCommand.current.key !== key)
        lastCommand.current = { key, id: uid() }; return api<T>('/conversations/' + target + '/local/' + action, { ...body, clientId: lastCommand.current.id }, controller.current.signal); };
    const operate = async (label: string, work: () => Promise<void>) => { if (pending)
        return; setPending(label); setError(''); setNotice(''); try {
        await work();
    }
    catch (e) {
        if (mounted.current)
            setError((e as Error).message);
    }
    finally {
        if (mounted.current)
            setPending('');
    } };
    const choose = async () => operate(tr("Opening system picker\u2026"), async () => { const result = await post<{
        paths: string[];
    }>('pick', { kind: kind === 'file' ? 'file' : 'directory' }); if (!mounted.current || !result.paths.length)
        return; setPath(result.paths[0]); setFiles(result.paths); });
    const connect = async () => operate(kind === 'file' ? tr("Saving and parsing local sources\u2026") : tr("Creating project snapshot\u2026"), async () => { const target = conversationId || await ensure(); if (kind === 'file') {
        for (const p of files.length && files[0] === path ? files : [path])
            await post('open', { path: p }, target);
        await onRefresh(target);
        onClose();
    }
    else {
        const c = await post<LocalConnection>('connect', { path, mode: write ? 'write' : 'read', allowCommands: commands, autoApply: write && autoApply, excludes: excludes.split('\n').map(x => x.trim()).filter(Boolean) }, target);
        await onRefresh(target);
        setSelected(c.id);
        setNotice(tr("Project connected"));
    } });
    const load = async () => {
        if (!conversationId || !current)
            return;
        const ticket = ++loadTicket.current, epoch = scope.current.generation;
        try {
            if (tab === 'changes') {
                const [d, c, a] = await Promise.all([api<{
                        drafts: Draft[];
                    }>('/conversations/' + conversationId + '/local/drafts?connectionId=' + current.id), api<{
                        candidates: Candidate[];
                    }>('/conversations/' + conversationId + '/local/candidates?connectionId=' + current.id), api<{
                        applies: Apply[];
                    }>('/conversations/' + conversationId + '/local/applies?connectionId=' + current.id)]);
                if (ticket !== loadTicket.current || epoch !== scope.current.generation || !mounted.current)
                    return;
                setLoadedScope(current.id);
                setDrafts(d.drafts);
                setCandidates(c.candidates);
                setApplies(a.applies);
                const pick = d.drafts.some(x => x.id === draftId) ? draftId : d.drafts.find(x => x.kind === 'assistant')?.id || d.drafts[0]?.id || '';
                setDraftId(pick);
                if (pick && current.status === 'active')
                    await review(pick);
            }
            if (tab === 'logs') {
                const r = await api<{
                    logs: CommandLog[];
                }>('/conversations/' + conversationId + '/local/logs?connectionId=' + current.id);
                if (ticket === loadTicket.current && epoch === scope.current.generation && mounted.current) {
                    setLoadedScope(current.id);
                    setLogs(r.logs);
                }
            }
        }
        catch (e) {
            if (ticket === loadTicket.current && epoch === scope.current.generation && mounted.current)
                setError((e as Error).message);
        }
    };
    useEffect(() => { setDiff(null); setFile(null); setDrafts([]); setCandidates([]); setApplies([]); setLogs([]); setDraftId(''); reviewTicket.current++; fileTicket.current++; void load(); const timer = tab === 'logs' ? setInterval(() => void load(), 2500) : undefined; return () => { loadTicket.current++; clearInterval(timer); }; }, [tab, current?.id, current?.status]);
    const review = async (id: string) => { if (!current)
        return; const epoch = scope.current.generation, ticket = ++reviewTicket.current, connectionId = current.id; const r = await post<Diff>('diff', { connectionId: current.id, draftId: id }); if (!mounted.current || epoch !== scope.current.generation || ticket !== reviewTicket.current || scope.current.id !== connectionId)
        return; setDiff(r); setFile(null); if (r.changes.length)
        await showFile(r.id, r.changes[0].path); };
    const showFile = async (id: string, p: string) => { const ticket = ++fileTicket.current, epoch = scope.current.generation, review = reviewTicket.current; try {
        const r = await api<FileDiffData>('/conversations/' + conversationId + '/local/diff-file?diffId=' + id + '&path=' + encodeURIComponent(p), undefined, controller.current.signal);
        if (ticket === fileTicket.current && epoch === scope.current.generation && review === reviewTicket.current && mounted.current)
            setFile(r);
    }
    catch (e) {
        if (mounted.current)
            setError((e as Error).message);
    } };
    const savePermissions = () => operate(tr("Saving permissions\u2026"), async () => { if (!current)
        return; await post('permissions', { connectionId: current.id, mode: write ? 'write' : 'read', allowCommands: commands, autoApply: write && autoApply }); await onRefresh(conversationId!); setNotice(tr("Permissions updated")); });
    const selectedDraft = drafts.find(d => d.id === draftId);
    const permissions = <div className="hs-local-permissions">{current?.commandAuthority==='harness'&&<p role="status">{tr("Commands are enabled by Full access. The checkbox below applies after switching back to workspace access.")}</p>}<label><input type="checkbox" aria-label={tr("Allow writeback to original directory")} checked={write} disabled={!!pending} onChange={e => setWrite(e.target.checked)}/><span><strong>{tr("Allow writeback to original directory")}</strong><small>{tr("When off, only the project copy changes. When on, reviewed changes can be applied to the original.")}</small></span></label><label><input type="checkbox" aria-label={tr("Allow command execution")} checked={commands} disabled={!!pending} onChange={e => setCommands(e.target.checked)}/><span><strong>{tr("Allow command execution")}</strong><small>{tr("Run tests, scripts and developer tools as the current OS user. An independent copy is not an OS sandbox.")}</small></span></label><label><input type="checkbox" checked={autoApply} disabled={!write || !!pending} onChange={e => setAutoApply(e.target.checked)}/><span><strong>{tr("Automatically write back accepted outputs")}</strong><small>{tr("Apply team outputs after independent verification or human acceptance. A successful command alone does not trigger writeback.")}</small></span></label></div>;
    return createPortal(<dialog ref={dialog} className="hs-local-dialog" aria-labelledby="hs-local-title" onCancel={e => { e.preventDefault(); onClose(); }}><header><div className="hs-local-title-icon"><FolderGit2 size={23}/></div><div><h2 id="hs-local-title">{tr("Local workspace")}</h2><p>{tr("Files, projects and real execution in this conversation.")}</p></div><button className="hs-icon" aria-label={tr("Close local workspace")} onClick={onClose}><X size={20}/></button></header>
 <nav role="tablist" aria-label={tr("Local workspace views")}>{[['connect', tr("Projects and permissions"), ShieldCheck], ['changes', tr("Review changes"), FileDiff], ['logs', tr("Command logs"), Terminal]].map(([value, label, Icon]) => { const I = Icon as typeof ShieldCheck; return <button key={String(value)} role="tab" aria-selected={tab === value} onClick={() => { setTab(String(value)); setError(''); }}><I size={16}/>{String(label)}</button>; })}</nav>
 <div className="hs-local-body"><aside><p className="hs-local-eyebrow">{tr("Projects in this conversation")}</p>{!connections.length && <p className="hs-local-muted">{tr("No project connected. Add local files directly or connect an entire directory.")}</p>}{connections.map(c => <button className={'hs-local-project ' + (selected === c.id ? 'selected' : '')} key={c.id} disabled={!!pending} onClick={() => { setSelected(c.id); setPath(c.path); setWrite(c.mode === 'write'); setCommands(c.configuredAllowCommands ?? c.allowCommands); setAutoApply(c.autoApply); setExcludes(c.excludes.join('\n')); }}><FolderOpen size={17}/><span><strong title={c.path}>{c.path.split(/[\\/]/).filter(Boolean).at(-1) || c.path}</strong><small>{c.status === 'active' ? tr("{0} files \u00B7 {1}", [c.fileCount, bytes(c.totalBytes)]) : c.status === 'revoked' ? tr("Disconnected connection") : c.status === 'preparing' ? tr("Preparing snapshot") : tr("Connection incomplete")}</small></span><i className={c.status}/></button>)}<button className="hs-local-new" onClick={() => { setSelected('new'); setTab('connect'); setKind('project'); setPath(''); setFiles([]); setWrite(false); setCommands(false); setAutoApply(false); }}><FilePlus2 size={15}/>{tr("Connect another project")}</button><p className="hs-local-muted">{tr("Each team uses an independent copy. Snapshots pin input versions; writeback checks for conflicts.")}</p></aside>
 <section className="hs-local-content">{error && <div role="alert" className="hs-local-alert">{systemText(error)}</div>}{notice && <div role="status" className="hs-local-success"><CheckCircle2 size={17}/>{systemText(notice)}</div>}{pending && <div role="status" className="hs-local-pending"><RefreshCw className="spin" size={15}/>{systemText(pending)}<button onClick={() => { controller.current.abort(); controller.current = new AbortController(); setPending(''); }}>{tr("Cancel operation")}</button></div>}
 {tab === 'connect' && <><div className="hs-local-section-heading"><div><h3>{current ? tr("Project connection") : tr("Connect local sources")}</h3><p>{current ? current.path : tr("Choose local files or a project directory without uploading them first.")}</p></div>{current?.status === 'active' && <button className="hs-local-small" disabled={!!pending} onClick={() => operate(tr("Disconnecting and stopping commands\u2026"), async () => { await post('revoke', { connectionId: current.id }); await onRefresh(conversationId!); setNotice(tr("Connection closed; copies and records retained")); })}><Unplug size={14}/>{tr("Disconnect")}</button>}</div>
 <div className="hs-local-kind"><button aria-pressed={kind === 'file'} onClick={() => { setKind('file'); setPath(''); setFiles([]); }}>{tr("Local files")}</button><button aria-pressed={kind === 'project'} onClick={() => { setKind('project'); setPath(current?.path || ''); setFiles([]); }}>{tr("Project directory")}</button></div>
 <label className="hs-local-path-label">{kind === 'file' ? tr("Absolute file path") : tr("Absolute project path")}<div><input aria-label={tr("Local absolute path")} value={path} placeholder={kind === 'file' ? 'C:\\Users\\…\\document.pdf' : 'D:\\projects\\my-project'} disabled={!!pending} onChange={e => { setPath(e.target.value); setFiles([]); }}/><button className="hs-local-small" disabled={!!pending} onClick={() => void choose()}><FolderOpen size={16}/>{kind === 'file' ? tr("Choose local files") : tr("Choose project directory")}</button></div></label>{files.length > 1 && <p className="hs-local-muted">{tr("Selected ")}{files.length}{tr(" files. Each will be saved and parsed.")}</p>}
 {kind === 'project' ? <>{permissions}<details className="hs-local-excludes"><summary>{tr("Snapshot exclusions")}<span>{excludes.split('\n').filter(Boolean).length}{tr(" rows")}</span></summary><p>{tr("Directory links are not followed. Excluded files do not implicitly reach the model or writeback. Reconnect after changing rules.")}</p><textarea aria-label={tr("Project exclusion rules")} value={excludes} onChange={e => setExcludes(e.target.value)} disabled={!!pending}/>{current && <small>{tr("Excluded in the last snapshot: ")}{current.excludedCount}{tr(" items")}{current.excluded?.length ? `：${current.excluded.slice(0, 6).map(x => x.path).join('、')}` : ''}</small>}</details><div className="hs-local-form-actions">{current?.status === 'active' && <><button className="hs-local-secondary" disabled={!!pending} onClick={() => void savePermissions()}>{tr("Save permissions")}</button><button className="hs-local-secondary" disabled={!!pending} onClick={() => operate(tr("Refreshing input snapshot\u2026"), async () => { await post('refresh', { connectionId: current.id }); await onRefresh(conversationId!); setNotice(tr("Project snapshot refreshed; later messages use the new version")); })}>{tr("Refresh snapshot")}</button></>}<button className="hs-local-primary" disabled={!path.trim() || !!pending} onClick={() => void connect()}>{tr("Connect this project")}</button></div></> : <div className="hs-local-form-actions"><p>{tr("Original files are retained; PDFs use outlines and physical page numbers.")}</p><button className="hs-local-primary" disabled={!path.trim() || !!pending} onClick={() => void connect()}>{tr("Add to this conversation")}</button></div>}
 {current?.status === 'active' && <button className="hs-local-use" disabled={!!pending} onClick={() => operate(tr("Switching project\u2026"), async () => { await post('select', { connectionId: current.id }); await onRefresh(conversationId!); setNotice(tr("Later messages will use this project")); })}>{tr("Use as current conversation project")}<ChevronRight size={14}/></button>}</>}
 {tab === 'changes' && <><div className="hs-local-section-heading"><div><h3>{tr("Review changes")}</h3><p>{tr("Inspect actual additions, modifications and deletions before applying them to the original directory.")}</p></div><button className="hs-local-small" disabled={!!pending} onClick={() => operate(tr("Checking changes\u2026"), load)}><RefreshCw size={14}/>{tr("Refresh")}</button></div>{!current ? <p className="hs-local-empty">{tr("Connect a project to inspect changes in its copies.")}</p> : <><label className="hs-local-draft">{tr("Working copy")}<select aria-label={tr("Choose working copy")} value={draftId} onChange={e => { setDraftId(e.target.value); void operate(tr("Reading differences\u2026"), () => review(e.target.value)); }}><option value="">{drafts.length ? tr("Select a copy") : tr("Copies appear when an agent starts working")}</option>{drafts.map(d => <option key={d.id} value={d.id}>{d.kind === 'assistant' ? tr("Main assistant draft") : tr("Team working copy")} · {d.activationId.slice(-8)} · {new Date(d.createdAt).toLocaleString(getLocale())}</option>)}</select></label>{scoped && diff?.connectionId === current.id && diff.draftId === draftId && <><p className="hs-local-diff-count">{diff.changes.length}{tr(" changed files")}<span>{tr("Original directory stays unchanged until writeback")}</span></p>{!diff.changes.length ? <p className="hs-local-empty">{tr("This copy matches the input snapshot.")}</p> : <div className="hs-local-diff-layout"><div className="hs-local-file-list">{diff.changes.map(c => <button key={c.path} className={file?.path === c.path ? 'selected' : ''} onClick={() => void showFile(diff.id, c.path)}><em className={c.action}>{actionName[c.action]}</em><span title={c.path}>{c.path}</span></button>)}</div>{file && <div className="hs-local-code"><strong>{file.path}</strong><div className="hs-local-code-columns">{[[tr("Original version"), file.before], [tr("Reviewed copy"), file.after]].map(([label, part]) => { const p = part as TextPart; return <div key={String(label)}><small>{String(label)}</small>{p.binary ? <p>{tr("Binary file \u00B7 ")}{bytes(p.size)}</p> : <pre>{p.content || tr("(Empty)")}</pre>}{p.eof === false && <small>{tr("Preview shows the first 16 KB. Writeback uses the complete file.")}</small>}</div>; })}</div></div>}</div>}{selectedDraft?.kind === 'assistant' && <div className="hs-local-apply"><p>{tr("Writeback rechecks original file versions and retains backups.")}</p><button className="hs-local-primary" disabled={!diff.changes.length || current.mode !== 'write' || !!pending || current.status !== 'active'} onClick={() => operate(tr("Checking and applying\u2026"), async () => { const r = await post<{
                status: string;
            }>('apply', { diffId: diff.id, connectionId: current.id, draftId }); await onRefresh(conversationId!); setNotice(r.status === 'applied' ? tr("Applied to original directory") : tr("Writeback status: ") + r.status); setApplies((await api<{
                applies: Apply[];
            }>('/conversations/' + conversationId + '/local/applies?connectionId=' + current.id)).applies); })}>{tr("Apply these reviewed changes")}</button>{!write && <small>{tr("Writeback is not enabled for this connection. Enable it under Projects and permissions.")}</small>}</div>}</>}
 {selectedDraft?.kind === 'worker' && <p className="hs-local-muted">{tr("Team copies must submit and pass acceptance before writeback below. Existing collaboration views retain the full review process.")}</p>}{scoped && candidates.length > 0 && <section className="hs-local-deliveries"><h4>{tr("Team deliveries")}</h4>{candidates.map(c => <div key={c.id}><span><strong>{c.title}</strong><small>{c.status === 'published' ? tr("Accepted delivery") : c.status === 'unverified' ? tr("Awaiting verification") : c.status} · {c.changes.length}{tr(" files")}</small></span><button className="hs-local-small" onClick={() => onInspect(c.executionId)}>{tr("Inspect acceptance")}</button>{c.status === 'published' && <button className="hs-local-secondary" disabled={current.mode !== 'write' || !!pending} onClick={() => operate(tr("Applying accepted outputs\u2026"), async () => { await post('apply-candidate', { executionId: c.executionId, candidateId: c.id, connectionId: current.id }); await onRefresh(conversationId!); setNotice(tr("Applied to original directory")); })}>{tr("Apply outputs")}</button>}</div>)}</section>}{scoped && applies.length > 0 && <details className="hs-local-apply-history"><summary>{tr("Writeback history and backups \u00B7 ")}{applies.length}</summary>{applies.map(a => <div key={a.id}><strong>{a.status === 'applied' ? tr("Applied") : a.status === 'rolled_back' ? tr("Rolled back") : a.status === 'needs_reconciliation' ? tr("Reconciliation needed") : a.status}</strong><time>{new Date(a.createdAt).toLocaleString(getLocale())}</time>{a.backupPaths.map(p => <code key={p}>{p}</code>)}</div>)}</details>}</>}</>}
 {tab === 'logs' && <><div className="hs-local-section-heading"><div><h3>{tr("Command logs")}</h3><p>{tr("Actual commands for this project, refreshed while running. Stop evidence and acceptance are recorded separately.")}</p></div><button className="hs-local-small" onClick={() => void load()}><RefreshCw size={14}/></button></div>{!scoped || !logs.length ? <p className="hs-local-empty">{tr("No command records yet.")}</p> : logs.map(log => <article className="hs-local-log" key={log.id}><header><Terminal size={15}/><strong>{log.state === 'started' ? tr("In progress") : log.state === 'unknown' ? tr("Outcome needs review") : log.state === 'acknowledged' ? tr("Reviewed by you") : log.result?.cancelled ? tr("Stopped") : log.result?.timedOut ? tr("Timed out") : log.result?.exitCode === 0 ? tr("Command succeeded") : tr("Execution ended")}</strong><span>{log.cwd || 'workspace'} · {log.startedAt ? new Date(log.startedAt).toLocaleTimeString(getLocale()) : ''}</span><a href={'/api/conversations/' + conversationId + '/local/log?id=' + log.id}><Download size={13}/>{tr("Download full log")}</a></header><code>{log.command || tr("Command record")}</code><pre>{log.result?.stdout}{log.result?.stderr}</pre>{log.state === 'unknown' && !log.result?.stopConfirmed && <div className="hs-local-apply"><p>{tr("The remaining process state is unconfirmed. The original command will not be repeated.")}</p><button className="hs-local-secondary" disabled={!!pending} onClick={() => operate(tr("Checking remaining processes\u2026"), async () => { await post('reconcile-commands', { connectionId: current!.id }); await load(); })}>{tr("Recheck process stop")}</button></div>}{log.state === 'unknown' && log.result?.stopConfirmed && <div className="hs-local-apply"><p>{tr("The processes stopped. Read the full log and inspect actual changes in the copy and original directory.")}</p><button className="hs-local-secondary" disabled={!!pending} onClick={() => operate(tr("Recording reconciliation\u2026"), async () => { await post('ack-command', { logId: log.id, reviewed: true }); await onRefresh(conversationId!); await load(); setNotice(tr("Review recorded. You can continue the conversation or resume work.")); })}>{tr("I reviewed the effects; allow continuation")}</button></div>}{log.result?.truncated && <small>{tr("Preview truncated. Complete output remains in the log file.")}</small>}</article>)}</>}
 </section></div><footer><LanguageSelector/>{tr("Independent copies support coordination; original sources, execution records and writeback outcomes remain traceable.")}</footer></dialog>, document.body);
}

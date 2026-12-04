import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useMemo, useState } from 'react';
import { Search, ArrowUpRight, Network, FolderClock, RefreshCw } from 'lucide-react';
import { statusName } from '../conversations/model';
import { ItemMenu, type ManagedItem, type ManagementAction } from './ItemMenu';
export interface WorkItem {
    kind: 'execution' | 'run';
    id: string;
    conversationId?: string;
    title: string;
    goal: string;
    status: string;
    createdAt: number;
    updatedAt: number;
    mode?: string;
}
export function WorkHistory({ works, loading, error, onRetry, onOpen, onNew, onManage }: {
    works: WorkItem[];
    loading: boolean;
    error: string;
    onRetry: () => void;
    onOpen: (item: WorkItem) => void;
    onNew: () => void;
    onManage: (item: ManagedItem, action: ManagementAction) => void;
}) {
    useLocale();
    const [query, setQuery] = useState(''), [status, setStatus] = useState('all'), [page, setPage] = useState(0);
    const filtered = useMemo(() => works.filter(w => (status === 'all' || status === 'active' && !['completed', 'failed', 'cancelled'].includes(w.status) || status === w.status) && (w.title + ' ' + w.goal + ' ' + w.id).toLowerCase().includes(query.toLowerCase())), [works, query, status, getLocale()]);
    const index = Math.min(page, Math.max(0, Math.ceil(filtered.length / 30) - 1));
    return <section className="hs-work-history" aria-label={tr("Work history")}><div className="hs-history-heading"><div><span className="hs-eyebrow">{tr("YOUR WORK, IN ONE PLACE")}</span><h1>{tr("Work history")}</h1><p>{tr("Follow up and inspect every work item started from a conversation.")}</p></div><FolderClock size={32}/></div>
    <div className="hs-history-stats"><span><strong>{works.length}</strong>{tr("All work")}</span><span><strong>{works.filter(w => !['completed', 'failed', 'cancelled'].includes(w.status)).length}</strong>{tr("Active or pending")}</span><span><strong>{works.filter(w => w.status === 'completed').length}</strong>{tr("Completed")}</span></div>
    <div className="hs-work-filters"><label className="hs-search"><Search size={16}/><input aria-label={tr("Search work")} placeholder={tr("Search work names, goals or IDs")} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }}/></label><select aria-label={tr("Work status")} value={status} onChange={e => { setStatus(e.target.value); setPage(0); }}><option value="all">{tr("All statuses")}</option><option value="active">{tr("Active and pending")}</option><option value="completed">{tr("Completed")}</option><option value="failed">{tr("Failed")}</option><option value="cancelled">{tr("Cancelled")}</option></select><button className="hs-outline" aria-label={tr("Refresh work history")} onClick={onRetry}><RefreshCw size={14}/></button></div>
    {error ? <div className="hs-notice warn" role="alert">{systemText(error)}<button onClick={onRetry}>{tr("Reload")}</button></div> : loading && !works.length ? <div className="hs-empty">{tr("Loading work records\u2026")}</div> : !filtered.length ? <div className="hs-history-empty"><Network size={34}/><h2>{works.length ? tr("No matching work") : tr("No work history yet")}</h2><p>{works.length ? tr("Try another search or status filter.") : tr("Discuss requirements first. The swarm organizes teams as the work requires.")}</p>{!works.length && <button className="hs-outline" onClick={onNew}>{tr("Start a conversation")}</button>}</div> : <div className="hs-work-list">{filtered.slice(index * 30, index * 30 + 30).map(w => <article className="hs-work-list-row" key={w.kind + ':' + w.id}><button className="hs-work-item" aria-label={tr("Open work ") + w.title} onClick={() => onOpen(w)}><span className="hs-work-item-symbol"><Network size={20}/></span><div><div><strong>{w.title}</strong><span className={'hs-badge ' + w.status}>{statusName(w.status)}</span></div><p>{w.goal}</p><small>{new Date(w.createdAt).toLocaleString(getLocale(), { hour12: false })}<i />#{w.id.slice(-8)}{w.mode === 'local' && <em>{tr("Scheduling rehearsal")}</em>}</small></div><ArrowUpRight size={16}/></button><ItemMenu item={{ kind: w.kind, id: w.id, title: w.title }} onAction={onManage}/></article>)}</div>}
    {filtered.length > 30 && <div className="hs-list-pager"><span>{tr("Total {0} · Page {1}", [filtered.length, index + 1])}</span><button disabled={!index} onClick={() => setPage(index - 1)}>{tr("Previous page")}</button><button disabled={(index + 1) * 30 >= filtered.length} onClick={() => setPage(index + 1)}>{tr("Next page")}</button></div>}
  </section>;
}

import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useCallback, useEffect, useRef, useState } from 'react';
import { Trash2, RotateCcw, RefreshCw, MessageSquare, Network } from 'lucide-react';
import { api, uid } from '../conversations/model';
import { itemName, type ManagedItem } from './ItemMenu';
interface TrashItem extends ManagedItem {
    deletedAt: number;
    deletionId: string;
    parentDeleted?: boolean;
    parentKind?: string;
}
export function Trash({ onRestore }: {
    onRestore: (item: ManagedItem) => Promise<void>;
}) {
    useLocale();
    const [items, setItems] = useState<TrashItem[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(''), [pending, setPending] = useState('');
    const operations = useRef(new Map<string, string>());
    const load = useCallback(async () => { setLoading(true); try {
        setItems((await api<{
            items: TrashItem[];
        }>('/workspace/trash')).items);
        setError('');
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setLoading(false);
    } }, []);
    useEffect(() => { void load(); }, [load]);
    const restore = async (item: TrashItem) => { const key = item.kind + ':' + item.id + ':' + item.deletionId; if (!operations.current.has(key))
        operations.current.set(key, uid()); setPending(item.kind + item.id); setError(''); try {
        await api('/workspace/items/' + item.kind + '/' + item.id + '/restore', { clientId: operations.current.get(key), deletionId: item.deletionId });
        await onRestore(item);
        await load();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setPending('');
    } };
    return <section className="hs-work-history hs-trash"><div className="hs-history-heading"><div><span className="hs-eyebrow">{tr("RECENTLY REMOVED")}</span><h1>{tr("Trash")}</h1><p>{tr("Restored items return to the original conversation or work history. Sources and logs are retained.")}</p></div><button className="hs-outline" aria-label={tr("Refresh Trash")} onClick={() => void load()}><RefreshCw size={15}/></button></div>{error && <div className="hs-notice warn" role="alert">{systemText(error)}</div>}{loading && !items.length ? <div className="hs-empty">{tr("Loading Trash\u2026")}</div> : !items.length ? <div className="hs-history-empty"><Trash2 size={32}/><h2>{tr("Trash is empty")}</h2><p>{tr("Deleted conversations and work records appear here.")}</p></div> : <div className="hs-trash-list">{items.map(item => <article key={item.kind + item.id}><span>{item.kind === 'conversation' ? <MessageSquare size={19}/> : <Network size={19}/>}</span><div><h2>{item.title}</h2><p>{itemName(item)} · {new Date(item.deletedAt).toLocaleString(getLocale(), { hour12: false })}</p>{item.parentDeleted && <small>{item.parentKind==='project'?tr('Restore the parent project before restoring this record.'):tr("Restore the parent conversation before restoring this work.")}</small>}</div><button aria-label={tr("Restore") + itemName(item) + ' ' + item.title} disabled={!!pending || item.parentDeleted} onClick={() => void restore(item)}><RotateCcw size={14}/><span>{pending === item.kind + item.id ? tr("Restoring") : tr("Restore")}</span></button></article>)}</div>}</section>;
}

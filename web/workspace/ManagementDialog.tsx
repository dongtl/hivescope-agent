import { tr, useLocale, getLocale, systemText, formatClock, LanguageSelector } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Trash2, Pencil } from 'lucide-react';
import { api, uid } from '../conversations/model';
import { itemName, type ManagedItem, type ManagementAction } from './ItemMenu';
export function ManagementDialog({ item, action, onClose, onDone }: {
    item: ManagedItem;
    action: ManagementAction;
    onClose: () => void;
    onDone: (item: ManagedItem, action: ManagementAction) => Promise<void>;
}) {
    useLocale();
    const [title, setTitle] = useState(item.title), [clientId, setClientId] = useState(uid), [pending, setPending] = useState(false), [error, setError] = useState('');
    const dialog = useRef<HTMLDialogElement>(null);
    const normalized = title.replace(/\s+/gu, ' ').trim(), length = [...normalized].length;
    useEffect(() => { const d = dialog.current!; d.showModal(); return () => d.close(); }, []);
    const submit = async () => { if (pending)
        return; setPending(true); setError(''); try {
        await api('/workspace/items/' + item.kind + '/' + item.id + '/' + action, { clientId, ...(action === 'rename' ? { title } : {}) });
        await onDone(item, action);
        onClose();
    }
    catch (e) {
        setError((e as Error).message);
    }
    finally {
        setPending(false);
    } };
    return createPortal(<dialog className="hs-management-dialog" ref={dialog} aria-labelledby="hs-management-title" onCancel={e => { e.preventDefault(); if (!pending)
        onClose(); }}><form onSubmit={e => { e.preventDefault(); void submit(); }}><header><span>{action === 'rename' ? <Pencil size={19}/> : <Trash2 size={19}/>}</span><h2 id="hs-management-title">{action === 'rename' ? tr("Rename conversation") : tr("Delete") + itemName(item)}</h2><button type="button" className="hs-icon" aria-label={tr("Close management dialog")} disabled={pending} onClick={onClose}><X size={17}/></button></header>{action === 'rename' ? <label className="hs-title-editor">{tr("Conversation title")}<input autoFocus aria-label={tr("Conversation title")} value={title} onChange={e => { setTitle(e.target.value); setClientId(uid()); }}/><span className={length > 80 ? 'invalid' : ''}>{length}{tr("/ 80 characters")}</span></label> : <><p className="hs-management-item-title">{item.title}</p><p>{item.kind === 'conversation' ? tr("This conversation and its linked work will be hidden from normal lists and can be restored from Trash.") : tr("This work record will move to Trash. Its conversation and other work are retained.")}</p><p className="hs-management-hint">{tr("Stop or pause running work and uploads, then wait for operations to settle.")}</p></>}{error && <p className="hs-management-error" role="alert">{systemText(error)}</p>}<footer><LanguageSelector/><button type="button" disabled={pending} onClick={onClose}>{tr("Cancel")}</button><button className={action === 'delete' ? 'danger' : 'confirm'} type="submit" disabled={pending || action === 'rename' && (!length || length > 80)}>{pending ? tr("Processing\u2026") : action === 'rename' ? tr("Save title") : tr("Move to Trash")}</button></footer></form></dialog>, document.body);
}

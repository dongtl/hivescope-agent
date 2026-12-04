import { tr, useLocale, getLocale, systemText, formatClock, LanguageSelector } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HardDrive, LockKeyhole, RefreshCw, X } from 'lucide-react';
import { api, ApiError, bytes, uid } from '../conversations/model';
import './files.css';
export interface FilePolicy {
    maxFileBytes: number | null;
    maxConversationBytes: number | null;
    maxArtifactFileBytes: number | null;
    maxCandidateBytes: number | null;
    minFreeBytes: number;
    maxBatchFiles: number;
    maxAttachments: number;
    maxTransfers: number;
    [key: string]: number | null;
}
export interface FileSettingsSnapshot {
    version: number;
    policy: FilePolicy;
    lockedFields: string[];
    storage: {
        availableBytes: number;
        reservedBytes: number;
        usableBytes: number;
        activeWrites: number;
        queuedWrites: number;
    };
}
export function FileSettings({ onClose }: {
    onClose: () => void;
}) {
    useLocale();
    const fields = [['maxFileBytes', tr("Per-file upload limit"), tr("Size of each uploaded source")], ['maxConversationBytes', tr("Sources per conversation"), tr("Total size of original sources in one conversation")], ['maxArtifactFileBytes', tr("Per-output file limit"), tr("Size of each output written and submitted by a worker")], ['maxCandidateBytes', tr("Total output per submission"), tr("Combined size of all files in one submission")], ['minFreeBytes', tr("Reserved disk space"), tr("Keep space available for the system and other work")]] as const;
    const dialog = useRef<HTMLDialogElement>(null), [snapshot, setSnapshot] = useState<FileSettingsSnapshot | null>(null), [values, setValues] = useState<Record<string, string>>({}), [pending, setPending] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(''), [conflict, setConflict] = useState(false), command = useRef(uid()), loadTicket = useRef(0);
    const load = async () => { const ticket = ++loadTicket.current; setLoading(true); setError(''); try {
        const value = await api<FileSettingsSnapshot>('/settings/files');
        if (ticket !== loadTicket.current)
            return;
        setSnapshot(value);
        setValues(Object.fromEntries(fields.map(([key]) => [key, value.policy[key] === null ? '' : String(value.policy[key]! / 1024 ** 2)])));
        setConflict(false);
        command.current = uid();
    }
    catch (e) {
        if (ticket === loadTicket.current)
            setError((e as Error).message);
    }
    finally {
        if (ticket === loadTicket.current)
            setLoading(false);
    } };
    useEffect(() => { const d = dialog.current!; d.showModal(); void load(); return () => { loadTicket.current++; d.close(); }; }, []);
    const save = async () => {
        if (!snapshot || pending || loading)
            return;
        setError('');
        let policy: Record<string, number | null>;
        try {
            policy = Object.fromEntries(fields.map(([key, label]) => { const text = values[key].trim(); if (!text && key !== 'minFreeBytes')
                return [key, null]; if (!/^\d+(?:\.\d+)?$/.test(text))
                throw Error(label + tr("Enter a nonnegative number")); const size = Math.round(Number(text) * 1024 ** 2); if (!Number.isSafeInteger(size) || size < 0)
                throw Error(label + tr("Outside the available range")); return [key, size]; }));
        }
        catch (e) {
            setError((e as Error).message);
            return;
        }
        setPending(true);
        try {
            await api('/settings/files', { version: snapshot.version, clientId: command.current, policy });
            onClose();
        }
        catch (e) {
            setError((e as Error).message);
            setConflict(e instanceof ApiError && e.code === 'POLICY_CHANGED');
        }
        finally {
            setPending(false);
        }
    };
    return createPortal(<dialog className="hs-file-settings" ref={dialog} aria-labelledby="hs-file-settings-title" onCancel={e => { e.preventDefault(); if (!pending)
        onClose(); }}><form onSubmit={e => { e.preventDefault(); void save(); }}><header><HardDrive size={23}/><h2 id="hs-file-settings-title">{tr("Files and storage")}</h2><button type="button" className="hs-icon" aria-label={tr("Close storage settings")} disabled={pending} onClick={onClose}><X size={19}/></button></header><div className="hs-file-settings-body"><p className="hs-storage-description">{tr("Original sources are retained. Leave limits blank to use available space without estimating file sizes in advance.")}</p>{loading ? <p role="status">{tr("Loading storage settings\u2026")}</p> : snapshot && <><section className="hs-storage-space" aria-label={tr("Current disk space")}><span>{tr("Available for new sources")}</span><strong>{bytes(snapshot.storage.usableBytes)}</strong><p>{tr("Free space")}{bytes(snapshot.storage.availableBytes)}{tr("\u00B7 Reserved for transfers")}{bytes(snapshot.storage.reservedBytes)}</p><small>{snapshot.storage.activeWrites}{tr(" transferring \u00B7 ")}{snapshot.storage.queuedWrites}{tr(" queued")}</small></section><div className="hs-storage-fields">{fields.map(([key, label, hint]) => <label className="hs-storage-field" key={key}><span><strong>{label}</strong><small>{hint}</small></span><div><input aria-label={label + tr(" (MB)")} inputMode="decimal" placeholder={key === 'minFreeBytes' ? '512' : tr("Use available space")} value={values[key] ?? ''} readOnly={snapshot.lockedFields.includes(key)} disabled={pending} onChange={e => { setValues(v => ({ ...v, [key]: e.target.value })); command.current = uid(); }}/><span>MB</span>{snapshot.lockedFields.includes(key) && <LockKeyhole size={13} aria-label={tr("Managed by startup configuration")}/>}</div></label>)}</div><p className="hs-storage-hint">{tr("Changes apply to future files; existing sources are retained. Locked limits are managed by startup configuration.")}</p></>}{error && <p className="hs-storage-error" role="alert">{systemText(error)}</p>}{(conflict || !snapshot && !loading) && <button type="button" className="hs-storage-reload" disabled={pending || loading} onClick={() => void load()}><RefreshCw size={14}/>{tr("Reload settings")}</button>}</div><footer><LanguageSelector/><button type="button" disabled={pending} onClick={onClose}>{tr("Cancel")}</button><button type="submit" disabled={pending || loading || !snapshot || conflict}>{pending ? tr("Saving\u2026") : tr("Save settings")}</button></footer></form></dialog>, document.body);
}

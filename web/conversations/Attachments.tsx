import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useState, useRef, useEffect } from 'react';
import { DocumentPreview } from '../workspace/DocumentPreview';
import { FileText, RotateCcw, X, Check, BookOpen } from 'lucide-react';
import { api, uid, bytes, type Attachment, type Upload } from './model';
export function Attachments({ attachments, uploads, selected, onToggle, onRetry, conversationId, onCite, onParsed }: {
    attachments: Attachment[];
    uploads: Upload[];
    selected: string[];
    onToggle: (id: string) => void;
    onRetry: (upload: Upload) => void;
    conversationId: string | null;
    onCite?: (citation: string) => void;
    onParsed?: () => Promise<unknown>;
}) {
    useLocale();
    const [preview, setPreview] = useState<Attachment | null>(null), [parsing, setParsing] = useState(''), [parseError, setParseError] = useState(''), target = useRef(conversationId);
    target.current = conversationId;
    useEffect(() => { setPreview(null); setParseError(''); }, [conversationId]);
    const openPDF = async (a: Attachment) => { if (a.document && a.parseStatus === 'ready') {
        setPreview(a);
        return;
    } const id = conversationId; if (!id)
        return; setParsing(a.id); setParseError(''); try {
        const updated = await api<Attachment>('/conversations/' + id + '/attachments/' + a.id + '/parse', { clientId: uid() });
        if (target.current !== id)
            return;
        await onParsed?.();
        if (updated.parseStatus !== 'ready')
            throw Error(updated.parseError || 'PDF parsing failed');
        setPreview(updated);
    }
    catch (e) {
        if (target.current === id)
            setParseError((e as Error).message);
    }
    finally {
        if (target.current === id)
            setParsing('');
    } };
    const pending = uploads.filter(u => u.status !== 'ready' && !attachments.some(a => a.clientId === u.clientId));
    if (!attachments.length && !pending.length)
        return null;
    return <>{parseError && <div className="hs-local-alert" role="alert">{systemText(parseError)}</div>}<div className="hs-attachments" aria-label={tr("Sources in this conversation")}>{attachments.map(a => <div className={'hs-file ' + (selected.includes(a.id) ? 'selected' : '')} key={a.id}><FileText size={18}/><div className="hs-file-main"><a href={'/api/conversations/' + conversationId + '/attachments/' + a.id} title={a.name}>{a.name}</a><span>{bytes(a.size)} · <em className={a.parseStatus === 'ready' ? 'ready' : 'warn'}>{a.parseStatus === 'ready' ? a.document ? tr("Available by page") : tr("Readable") : a.parseStatus === 'unsupported' ? tr("Reading this format is not supported yet") : tr("Text parsing failed")}</em></span></div>{/\.pdf$/i.test(a.name) && <button className="hs-file-preview" aria-label={tr("Preview pages of ") + a.name} title={a.document ? a.document.pageCount + tr(" PDF pages") : tr("Parse and preview pages")} disabled={!!parsing} onClick={() => void openPDF(a)}><BookOpen size={15}/></button>}{a.parseStatus === 'ready' && <button aria-label={(selected.includes(a.id) ? tr("Remove from this message: ") : tr("Cite in this message: ")) + a.name} className="hs-file-select" aria-pressed={selected.includes(a.id)} onClick={() => onToggle(a.id)}>{selected.includes(a.id) ? <Check size={15}/> : '+'}</button>}</div>)}{pending.map(u => <div className="hs-file" key={u.clientId}><FileText size={18}/><div className="hs-file-main"><strong title={u.file.name}>{u.file.name}</strong><span>{['uploading', 'processing'].includes(u.status) ? (u.status === 'processing' ? tr("Validating and saving") : tr("Uploading {0}%", [u.progress])) : systemText(u.error)}</span>{['uploading', 'processing'].includes(u.status) && <progress max={100} value={u.status === 'processing' ? undefined : u.progress}/>}</div>{['uploading', 'processing'].includes(u.status) ? <button className="hs-quiet" aria-label={tr("Cancel upload ") + u.file.name} onClick={() => u.xhr?.abort()}><X size={15}/></button> : <button className="hs-quiet" onClick={() => onRetry(u)}><RotateCcw size={14}/>{tr("Retry")}</button>}</div>)}</div>{preview && conversationId && <DocumentPreview conversationId={conversationId} attachment={preview} onClose={() => setPreview(null)} onCite={onCite}/>}</>;
}

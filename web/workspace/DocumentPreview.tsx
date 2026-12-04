import { tr, useLocale, getLocale, systemText, formatClock, LanguageSelector } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, X, ChevronLeft, ChevronRight, Download, Quote } from 'lucide-react';
import { api, type Attachment } from '../conversations/model';
import './local.css';
type Outline = {
    title: string;
    page: number;
    level: number;
};
type Page = {
    page: number;
    label: string | null;
    text: string;
    status: string;
    offset: number;
    nextOffset: number;
    hasMore: boolean;
};
export function DocumentPreview({ conversationId, attachment, onClose, onCite }: {
    conversationId: string;
    attachment: Attachment;
    onClose: () => void;
    onCite?: (citation: string) => void;
}) {
    useLocale();
    const dialog = useRef<HTMLDialogElement>(null), controller = useRef(new AbortController()), ticket = useRef(0);
    const [outline, setOutline] = useState<Outline[]>([]), [outlineOffset, setOutlineOffset] = useState<number | null>(null), [page, setPage] = useState<Page | null>(null), [pageCount, setPageCount] = useState(attachment.document?.pageCount || 0), [number, setNumber] = useState('1'), [loading, setLoading] = useState(false), [error, setError] = useState('');
    const base = '/conversations/' + conversationId + '/attachments/' + attachment.id;
    const load = async (n: number, offset = 0, append = false) => { const current = ++ticket.current; if (!Number.isInteger(n) || n < 1 || pageCount > 0 && n > pageCount) {
        setError(tr("Page number is outside this document"));
        return;
    } setNumber(String(n)); setLoading(true); setError(''); try {
        const r = await api<{
            pageCount: number;
            pages: Page[];
        }>(base + '/document?view=pages&page=' + n + '&offset=' + offset, undefined, controller.current.signal);
        if (current === ticket.current) {
            setPageCount(r.pageCount);
            setPage(previous => append && previous?.page === n ? { ...r.pages[0], text: previous.text + r.pages[0].text } : r.pages[0]);
        }
    }
    catch (e) {
        if (current === ticket.current)
            setError((e as Error).message);
    }
    finally {
        if (current === ticket.current)
            setLoading(false);
    } };
    const loadOutline = async (offset = 0) => { try {
        const r = await api<{
            outline: Outline[];
            nextOffset: number | null;
        }>(base + '/document?view=outline&offset=' + offset, undefined, controller.current.signal);
        setOutline(items => offset ? [...items, ...r.outline] : r.outline);
        setOutlineOffset(r.nextOffset);
    }
    catch { } };
    useEffect(() => { const d = dialog.current!; d.showModal(); void load(1); void loadOutline(); return () => { ticket.current++; controller.current.abort(); d.close(); }; }, []);
    return createPortal(<dialog ref={dialog} className="hs-document-dialog" aria-labelledby="hs-document-title" onCancel={e => { e.preventDefault(); onClose(); }}><header><BookOpen size={22}/><div><h2 id="hs-document-title" title={attachment.name}>{attachment.name}</h2><p>{tr("Physical pages start at the first PDF page \u00B7 Printed labels shown separately")}</p></div><a href={'/api' + base} title={tr("Download original PDF")}><Download size={17}/></a><button className="hs-icon" aria-label={tr("Close document preview")} onClick={onClose}><X size={20}/></button></header><div className="hs-document-body"><aside><strong>{tr("Document outline")}</strong>{outline.length ? outline.map((o, i) => <button key={i} style={{ paddingLeft: 12 + Math.min(o.level, 5) * 10 }} onClick={() => void load(o.page)}><span>{o.title}</span><small>{o.page}</small></button>) : <p>{tr("No readable outline. Browse by physical page.")}</p>}{outlineOffset !== null && <button onClick={() => void loadOutline(outlineOffset)}>{tr("Continue reading outline")}</button>}</aside><section><div className="hs-document-pagination"><button className="hs-icon" aria-label={tr("Previous page")} disabled={loading || !page || page.page <= 1} onClick={() => void load(page!.page - 1)}><ChevronLeft size={17}/></button><label>{tr("Physical page ")}<input type="number" aria-label={tr("PDF physical page")} min={1} max={pageCount || undefined} value={number} onChange={e => setNumber(e.target.value)}/>{tr(" / ")}{pageCount || '…'}</label><button className="hs-local-small" onClick={() => void load(Number(number))} disabled={loading}>{tr("Go to page")}</button><button className="hs-icon" aria-label={tr("Next page")} disabled={loading || !page || page.page >= pageCount} onClick={() => void load(page!.page + 1)}><ChevronRight size={17}/></button></div>{error && <div className="hs-local-alert" role="alert">{systemText(error)}</div>}{loading && <p className="hs-local-muted" role="status">{tr("Reading page\u2026")}</p>}{page && <><div className="hs-document-page-meta"><span>{tr("PDF page {0}", [page.page])}</span><small>{tr("Printed label: ")}{page.label || tr("None")}</small>{onCite && <button onClick={() => { onCite(tr("{0} (PDF page {1}{2})", [attachment.name, page.page, page.label && page.label !== String(page.page) ? tr(", printed label ") + page.label : ''])); onClose(); }}><Quote size={13}/>{tr("Cite this page")}</button>}</div>{page.status === 'needs_ocr' ? <div className="hs-document-ocr"><BookOpen size={30}/><h3>{tr("No extractable text on this page")}</h3><p>{tr("This may be a scanned or image-only page and requires OCR for text understanding. The original file remains downloadable.")}</p></div> : <pre>{page.text || tr("(No text on this page)")}</pre>}{page.hasMore && <button className="hs-local-secondary" disabled={loading} onClick={() => void load(page.page, page.nextOffset, true)}>{tr("Continue reading this page")}</button>}</>}</section></div><footer className="hs-document-language"><LanguageSelector/></footer></dialog>, document.body);
}

import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import type { FileSettingsSnapshot } from '../workspace/FileSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, uid, ApiError, bytes, type Conversation, type ConversationSnapshot, type Message, type Upload, type Attachment, type WorkIntent } from './model';
export function useConversation(initialId: string | null, projectId = 'project_personal') {
    const [id, setId] = useState(initialId), [snapshot, setSnapshot] = useState<ConversationSnapshot | null>(null), [list, setList] = useState<Conversation[]>([]), [connection, setConnection] = useState('connecting'), [error, setError] = useState(''), [uploads, setUploads] = useState<Upload[]>([]);
    const submittedLocales = useRef(new Map<string,string|undefined>());
    const selected = useRef(id), creation = useRef<Promise<string> | null>(null), uploadsRef = useRef<Upload[]>([]);
    selected.current = id;
    uploadsRef.current = uploads;
    const generation = useRef(0), listTicket = useRef(0), snapshotTicket = useRef(0);
    const [unavailable, setUnavailable] = useState(false), [workspaceVersion, setWorkspaceVersion] = useState(0);
    const refreshList = useCallback(async () => { const ticket = ++listTicket.current; try {
        const rows = await api<Conversation[]>('/conversations?projectId='+encodeURIComponent(projectId));
        if (ticket === listTicket.current)
            setList(rows);
    }
    catch { } }, [projectId]);
    const refresh = useCallback(async (target = selected.current) => { if (!target)
        return; const epoch = generation.current, ticket = ++snapshotTicket.current; try {
        const next = await api<ConversationSnapshot>('/conversations/' + target);
        if (selected.current === target && epoch === generation.current && ticket === snapshotTicket.current) {
            setUnavailable(false);
            setSnapshot(previous => previous?.conversation.id === target && (previous.headSeq > next.headSeq || (previous.workspaceVersion || 0) > (next.workspaceVersion || 0)) ? previous : next);
        }
        void refreshList();
        return next;
    }
    catch (e) {
        if (e instanceof ApiError && e.code === 'RECORD_NOT_FOUND' && selected.current === target && epoch === generation.current && ticket === snapshotTicket.current) {
            setSnapshot(null);
            setUnavailable(true);
            setConnection('removed');
            void refreshList();
        }
        throw e;
    } }, [refreshList]);
    useEffect(() => { void refreshList(); }, [refreshList]);
    useEffect(() => { let disposed = false, inFlight = false, last = -1; const poll = async () => { if (inFlight)
        return; inFlight = true; try {
        const next = await api<{
            version: number;
        }>('/workspace/version');
        if (!disposed && next.version !== last) {
            last = next.version;
            setWorkspaceVersion(next.version);
            await refreshList();
            if (selected.current)
                await refresh(selected.current).catch(() => { });
        }
    }
    catch { }
    finally {
        inFlight = false;
    } }; void poll(); const timer = setInterval(() => void poll(), 2000); return () => { disposed = true; clearInterval(timer); }; }, [refresh, refreshList]);
    useEffect(() => {
        setSnapshot(null);
        setError('');
        if (!id) {
            setConnection('online');
            return;
        }
        if (unavailable) {
            setConnection('removed');
            return;
        }
        let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
        const load = async () => { try {
            await refresh(id);
            if (!disposed)
                setConnection('online');
        }
        catch (e) {
            if (!disposed && !(e instanceof ApiError && e.code === 'RECORD_NOT_FOUND')) {
                setConnection('offline');
                setError((e as Error).message);
            }
        } };
        void load();
        const source = new EventSource('/api/conversations/' + id + '/stream');
        const schedule = () => { if (!timer)
            timer = setTimeout(() => { timer = undefined; if (!disposed)
                void load(); }, 80); };
        source.addEventListener('core', schedule);
        source.addEventListener('event', schedule);
        source.onmessage = schedule;
        source.onopen = () => { if (!disposed) {
            setConnection('online');
            schedule();
        } };
        source.onerror = () => { if (!disposed)
            setConnection('reconnecting'); };
        return () => { disposed = true; source.close(); clearTimeout(timer); };
    }, [id, refresh, unavailable]);
    const select = useCallback((next: string | null, push = true) => { generation.current++; setUnavailable(false); for (const item of uploadsRef.current)
        if (['uploading', 'processing'].includes(item.status))
            item.xhr?.abort(); setUploads([]); creation.current = null; selected.current = next; setId(next); if (push) {
        const url = new URL(location.href);
        url.search = '';
        url.searchParams.set('project',projectId);
        url.hash = '';
        if (next)
            url.searchParams.set('conversation', next);
        history.pushState({}, '', url);
    } }, [projectId]);
    useEffect(() => { const pop = () => select(new URLSearchParams(location.search).get('conversation'), false); window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, [select]);
    const ensure = async () => {
        if (selected.current)
            return selected.current;
        if (!creation.current) {
            const epoch = generation.current;
            creation.current = api<ConversationSnapshot>('/conversations', { clientId: uid(), locale:getLocale(),projectId }).then(next => { if (epoch === generation.current) {
                selected.current = next.conversation.id;
                setId(next.conversation.id);
                setSnapshot(next);
                const url = new URL(location.href);
                url.searchParams.set('conversation', next.conversation.id);
                history.replaceState({}, '', url);
            } void refreshList(); return next.conversation.id; }).catch(e => { if (epoch === generation.current)
                creation.current = null; throw e; });
        }
        return creation.current;
    };
    const send = async (input: {
        text: string;
        attachmentIds: string[];
        clientId: string;
        executionId?: string;
        newWork?: boolean;
        workIntent?: WorkIntent;
        questionId?: string;
        locale?: string;
    }) => { const submitted={...input};if(!Object.hasOwn(input,'locale')){if(!submittedLocales.current.has(input.clientId))submittedLocales.current.set(input.clientId,getLocale());submitted.locale=submittedLocales.current.get(input.clientId);} const epoch = generation.current, target = await ensure(); if (epoch === generation.current)
        setError(''); try {
        await api('/conversations/' + target + '/messages', submitted);
        await refresh(target);
        return true;
    }
    catch (e) {
        if (epoch === generation.current)
            setError((e as Error).message);
        await refresh(target).catch(() => { });
        return false;
    } };
    const retry = (message: Message) => send({ clientId: message.clientId!, text: message.requestText ?? message.text, attachmentIds: message.attachmentIds || [], executionId: message.executionId, newWork: message.newWork, workIntent:message.workIntent, questionId: message.questionId, locale:message.locale });
    const upload = async (file: File, clientId = uid()) => {
        const epochBefore = generation.current, settings = await api<FileSettingsSnapshot>('/settings/files');
        if (epochBefore !== generation.current)
            return;
        if (settings.policy.maxFileBytes !== null && file.size > settings.policy.maxFileBytes)
            throw Error(tr("{0} exceeds the configured per-file limit of {1}", [file.name, bytes(settings.policy.maxFileBytes)]));
        const epoch = generation.current, target = await ensure();
        if (epoch !== generation.current)
            return;
        setUploads(items => [...items.filter(i => i.clientId !== clientId), { file, clientId, progress: 0, status: 'uploading' }]);
        const patch = (value: Partial<Upload>) => { if (epoch === generation.current)
            setUploads(items => items.map(i => i.clientId === clientId ? { ...i, ...value } : i)); };
        await new Promise<void>(resolve => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/api/conversations/' + target + '/attachments?clientId=' + clientId);
            xhr.setRequestHeader('content-type', 'application/octet-stream');
            xhr.setRequestHeader('accept-language',getLocale());
            xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));
            patch({ xhr });
            xhr.upload.onprogress = event => { if (event.lengthComputable)
                patch({ progress: Math.round(event.loaded / event.total * 100) }); };
            xhr.upload.onload = () => patch({ progress: 100, status: 'processing' });
            xhr.onload = () => { let value; try {
                value = JSON.parse(xhr.responseText);
            }
            catch { } if (xhr.status >= 200 && xhr.status < 300)
                patch({ progress: 100, status: 'ready', attachment: value as Attachment });
            else
                patch({ status: 'failed', error: value?.error || tr("Upload incomplete") }); void refresh(target); resolve(); };
            xhr.onerror = () => { patch({ status: 'failed', error: tr("Connection interrupted. The original file can be retried.") }); resolve(); };
            xhr.onabort = () => { patch({ status: 'cancelled', error: tr("Upload cancelled") }); void refresh(target); resolve(); };
            xhr.send(file);
        });
    };
    const addFiles = async (files: FileList | File[]) => { const epoch = generation.current, items = Array.from(files); try {
        const settings = await api<FileSettingsSnapshot>('/settings/files');
        if (epoch !== generation.current)
            return;
        if (items.length > settings.policy.maxBatchFiles) {
            setError(tr("Add up to {0} files at a time", [settings.policy.maxBatchFiles]));
            return;
        }
        for (const file of items) {
            if (epoch !== generation.current)
                break;
            await upload(file).catch(e => { if (epoch === generation.current)
                setError((e as Error).message); });
        }
    }
    catch (e) {
        if (epoch === generation.current)
            setError((e as Error).message);
    } };
    const reconcile = async () => { if (!id)
        return; try {
        await api('/conversations/' + id + '/reconcile', {});
        setError('');
        await refresh();
    }
    catch (e) {
        setError((e as Error).message);
    } };
    return { ensure, id, snapshot, messages: snapshot?.messages || [], list, connection, error, setError, select, send, retry, upload, uploads, addFiles, refresh, refreshList, reconcile, unavailable, workspaceVersion, navigationGeneration: generation.current };
}

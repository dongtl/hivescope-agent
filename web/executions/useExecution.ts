import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExecutionLog, executionSnapshot, currentExecutionView, type ProjectionEvent } from '../../shared/core-projection.mjs';
import { api, type ExecutionSnapshot } from '../conversations/model';
const completeHistory = (journal: ExecutionLog) => Array.isArray(journal.events[0]?.data.publicChanges) && (journal.events[0].data.publicChanges as {
    kind: string;
}[]).some(c => c.kind === 'execution');
export function useExecution(id: string) {
    const log = useRef(new ExecutionLog()), [version, paint] = useState(0), [connection, setConnection] = useState('connecting'), [error, setError] = useState(''), [current, setCurrent] = useState<ExecutionSnapshot | null>(null), [loaded, setLoaded] = useState(false);
    const refreshRef = useRef<() => Promise<void>>(async () => { });
    useEffect(() => {
        const journal = new ExecutionLog();
        log.current = journal;
        setCurrent(null);
        setLoaded(false);
        setError('');
        setConnection('connecting');
        paint(v => v + 1);
        let disposed = false, batch: ReturnType<typeof setTimeout> | undefined, retryTimer: ReturnType<typeof setTimeout> | undefined, syncing: Promise<void> | undefined, pending: ProjectionEvent[] = [], source: EventSource | undefined, retries = 0, streamOnline = false;
        const params = new URLSearchParams(location.search), requested = params.get('execution') === id && /^\d+$/.test(params.get('cursor') || '') ? Number(params.get('cursor')) : null;
        let restored = requested === null;
        if (requested !== null)
            journal.seek(0);
        const publish = () => { if (disposed)
            return; if (!restored && requested !== null && requested <= journal.head) {
            journal.seek(requested);
            restored = true;
        } paint(v => v + 1); };
        const schedule = (fn: () => Promise<void>) => { if (disposed || retryTimer)
            return; retryTimer = setTimeout(() => { retryTimer = undefined; void fn(); }, Math.min(5000, 250 * 2 ** Math.min(retries++, 5))); };
        const fail = (e: unknown) => { if (!disposed) {
            setError((e as Error).message);
            setConnection(journal.hasGap ? 'syncing' : 'reconnecting');
        } };
        const fill = (): Promise<void> => {
            if (syncing)
                return syncing;
            syncing = (async () => {
                try {
                    if (!disposed)
                        setConnection('syncing');
                    let head = journal.head;
                    do {
                        const page = await api<{
                            events: ProjectionEvent[];
                            headSeq: number;
                        }>('/executions/' + id + '/events?after=' + journal.head + '&limit=500');
                        if (disposed)
                            return;
                        journal.append(page.events);
                        head = page.headSeq;
                        publish();
                        if (!page.events.length) {
                            if (journal.head < head || journal.hasGap)
                                throw Error(tr("Missing events. Retrying."));
                            break;
                        }
                    } while (journal.head < head);
                    if (!completeHistory(journal)) {
                        const snapshot = await api<ExecutionSnapshot>('/executions/' + id);
                        if (disposed)
                            return;
                        if (snapshot.headSeq < journal.head)
                            throw Error(tr("Live snapshot is behind the event log. Retrying."));
                        setCurrent(previous => !previous || snapshot.headSeq >= previous.headSeq ? snapshot : previous);
                    }
                    if (disposed)
                        return;
                    setError('');
                    if (!restored) {
                        setError(tr("This historical position does not exist. Choose an available record."));
                        restored = true;
                        journal.seek(journal.head);
                    }
                    setLoaded(true);
                    setConnection(journal.hasGap ? 'syncing' : streamOnline ? 'online' : 'reconnecting');
                    publish();
                    if (journal.hasGap || !streamOnline)
                        schedule(fill);
                    else {
                        retries = 0;
                        clearTimeout(retryTimer);
                        retryTimer = undefined;
                    }
                }
                catch (e) {
                    fail(e);
                    schedule(fill);
                }
                finally {
                    syncing = undefined;
                }
            })();
            return syncing;
        };
        const connect = async () => {
            try {
                const snapshot = await api<ExecutionSnapshot>('/executions/' + id);
                if (disposed)
                    return;
                setCurrent(snapshot);
                source = new EventSource('/api/executions/' + id + '/stream?after=' + snapshot.headSeq);
                source.onmessage = event => { try {
                    pending.push(JSON.parse(event.data));
                    if (!batch)
                        batch = setTimeout(() => { batch = undefined; try {
                            journal.append(pending);
                            pending = [];
                            publish();
                            if (journal.hasGap || !completeHistory(journal)) {
                                setConnection('syncing');
                                void fill();
                            }
                        }
                        catch (e) {
                            fail(e);
                            schedule(fill);
                        } }, 50);
                }
                catch (e) {
                    fail(e);
                    schedule(fill);
                } };
                source.onopen = () => { streamOnline = true; void fill(); };
                source.onerror = () => { streamOnline = false; if (!disposed) {
                    setConnection('reconnecting');
                    schedule(fill);
                } };
                void fill();
            }
            catch (e) {
                fail(e);
                schedule(connect);
            }
        };
        refreshRef.current = fill;
        void connect();
        return () => { disposed = true; source?.close(); clearTimeout(batch); clearTimeout(retryTimer); refreshRef.current = async () => { }; };
    }, [id]);
    const url = useCallback((cursor: number | null) => { const value = new URL(location.href); value.searchParams.set('execution', id); if (cursor === null)
        value.searchParams.delete('cursor');
    else
        value.searchParams.set('cursor', String(cursor)); history.replaceState({}, '', value);window.dispatchEvent(new Event('hivescope:inspection')); }, [id]);
    const seek = useCallback((cursor: number) => { try {
        log.current.seek(Math.max(0, Math.min(log.current.head, cursor)));
        url(log.current.cursor);
        paint(v => v + 1);
    }
    catch (e) {
        setError((e as Error).message);
    } }, [url]);
    const followLive = useCallback(() => { log.current.followLive(); url(null); paint(v => v + 1); }, [url]);
    const hasHistory = completeHistory(log.current), view = useMemo(() => !hasHistory && loaded && log.current.cursor === null && current ? currentExecutionView(current) : log.current.view, [hasHistory, loaded, current, version, getLocale()]);
    const snapshot = useMemo(() => view.execution ? executionSnapshot(view) as ExecutionSnapshot : null, [view, getLocale()]);
    return { snapshot, view, events: log.current.events, connection, error, liveHead: log.current.head, cursor: log.current.cursor, seek, followLive, refresh: () => refreshRef.current(), hasHistory, version };
}

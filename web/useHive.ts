import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useCallback, useEffect, useState } from 'react';
import { api, post, type RunItem, type Run, type Entry, type Config, } from './model';
export function useHive(initialId?: string) {
    const [runs, setRuns] = useState<RunItem[]>([]);
    const [config, setConfig] = useState<Config | null>(null);
    const [id, setId] = useState(initialId ?? new URLSearchParams(location.search).get('run') ?? '');
    const [run, setRun] = useState<Run | null>(null);
    const [events, setEvents] = useState<Entry[]>([]);
    const [connection, setConnection] = useState("connecting");
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    const select = useCallback((value: string) => {
        const url = new URL(location.href);
        if (value)
            url.searchParams.set('run', value);
        else
            url.searchParams.delete('run');
        history.replaceState({}, '', url);
        setId(value);
    }, []);
    const refresh = useCallback(async () => {
        const [historyList, cfg] = await Promise.all([
            api<RunItem[]>('runs'),
            api<Config>('config'),
        ]);
        setConfig(cfg);
        setRuns(historyList);
        setLoading(false);
        return historyList;
    }, []);
    useEffect(() => {
        let valid = true;
        const load = () => refresh()
            .then((rows) => {
            if (!valid)
                return;
            if (initialId === undefined && !id && rows[0])
                select(rows[0].id);
            if (!rows.length && !id)
                setConnection("service-online");
        })
            .catch((e) => {
            if (valid) {
                setLoading(false);
                setError(e.message);
                setConnection("disconnected");
            }
        });
        void load();
        const timer = setInterval(load, 7000);
        return () => {
            valid = false;
            clearInterval(timer);
        };
    }, [id, refresh, select]);
    useEffect(() => {
        setRun(null);
        setEvents([]);
        setError('');
        if (!id)
            return;
        let alive = true;
        let source: EventSource | undefined;
        let timer: number | undefined;
        let retry: number | undefined;
        let busy = false, dirty = false;
        let revision = -1;
        let eventTimer: number | undefined;
        const incoming: Entry[] = [];
        function queueEvent(e: Entry) {
            incoming.push(e);
            if (eventTimer !== undefined)
                return;
            eventTimer = window.setTimeout(() => {
                eventTimer = undefined;
                if (!alive)
                    return;
                const batch = incoming.splice(0);
                setEvents((prev) => {
                    let cursor = prev.at(-1)?.seq || 0;
                    const fresh = batch.filter((e) => {
                        if (e.seq <= cursor)
                            return false;
                        cursor = e.seq;
                        return true;
                    });
                    return fresh.length ? prev.concat(fresh) : prev;
                });
            }, 20);
        }
        const abort = new AbortController();
        const path = 'runs/' + id;
        const snapshot = async () => {
            if (busy) {
                dirty = true;
                return;
            }
            busy = true;
            try {
                const r = await api<Run>(path, { signal: abort.signal });
                if (alive && r.seq > revision) {
                    revision = r.seq;
                    setRun(r);
                }
            }
            catch (e) {
                if (alive)
                    setConnection("disconnected");
            }
            finally {
                busy = false;
                if (dirty && alive) {
                    dirty = false;
                    schedule();
                }
            }
        };
        function schedule() {
            if (timer !== undefined || !alive)
                return;
            timer = window.setTimeout(() => {
                timer = undefined;
                void snapshot();
            }, 250);
        }
        const init = async () => {
            try {
                const first = await api<Run>(path, { signal: abort.signal });
                if (!alive)
                    return;
                revision = first.seq;
                setRun(first);
                const history: Entry[] = [];
                let cursor = 0;
                while (cursor < first.seq) {
                    const next = await api<Entry[]>(path + '/events?limit=2000&after=' + cursor, {
                        signal: abort.signal,
                    });
                    history.push(...next.filter((e) => e.seq <= first.seq));
                    if (!next.length)
                        break;
                    cursor = next[next.length - 1].seq;
                }
                if (!alive)
                    return;
                setEvents(history);
                setError('');
                source = new EventSource('/api/' + path + '/stream?after=' + first.seq);
                source.onopen = () => {
                    if (alive) {
                        setConnection("online");
                        schedule();
                    }
                };
                source.onerror = () => {
                    if (alive)
                        setConnection("reconnecting");
                };
                source.onmessage = (message) => {
                    if (!alive)
                        return;
                    const e: Entry = JSON.parse(message.data);
                    queueEvent(e);
                    schedule();
                };
            }
            catch (e) {
                if (alive) {
                    setError((e as Error).message);
                    setConnection("disconnected");
                    retry = window.setTimeout(init, 3000);
                }
            }
        };
        setConnection("connecting");
        void init();
        const pulse = setInterval(() => {
            if (source?.readyState === EventSource.OPEN)
                void snapshot();
        }, 3500);
        return () => {
            alive = false;
            abort.abort();
            clearTimeout(timer);
            clearTimeout(retry);
            clearTimeout(eventTimer);
            clearInterval(pulse);
            source?.close();
        };
    }, [id]);
    async function control(op: string, entityId: string) {
        await api('runs/' + id + '/control', post({ op, id: entityId }));
    }
    return {
        runs,
        run,
        events,
        config,
        id,
        select,
        control,
        connection,
        error,
        loading,
    };
}

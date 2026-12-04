import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import type { Bee, Entry, Run, Task, TaskStatus, Team } from './model';
type Group = Pick<Team, 'id' | 'name' | 'parentId' | 'status' | 'paused'>;
type Member = Pick<Bee, 'id' | 'teamId' | 'status'> & Partial<Pick<Bee, 'taskId' | 'role'>>;
type Job = Pick<Task, 'id' | 'teamId' | 'status'> & Partial<Pick<Task, 'name'>>;
export type Scene = {
    teams: Group[];
    bees: Member[];
    tasks: Job[];
};
export type GroupStats = {
    online: number;
    lost: number;
    total: number;
    done: number;
    blocked: number;
    waiting: number;
    failed: number;
};
const counts = (): GroupStats => ({
    online: 0,
    lost: 0,
    total: 0,
    done: 0,
    blocked: 0,
    waiting: 0,
    failed: 0,
});
export function teamTree(scene: Scene) {
    const byId = new Map(scene.teams.map((team) => [
        team.id,
        { ...team, ...counts(), children: [] as string[], depth: 0, x: 0, y: 0 },
    ]));
    for (const node of byId.values())
        if (node.parentId)
            byId.get(node.parentId)?.children.push(node.id);
    for (const bee of scene.bees) {
        const group = byId.get(bee.teamId);
        if (!group)
            continue;
        if (bee.status === 'online')
            group.online++;
        else if (bee.status === 'lost')
            group.lost++;
    }
    for (const task of scene.tasks) {
        const group = byId.get(task.teamId);
        if (!group)
            continue;
        group.total++;
        if (task.status === 'done')
            group.done++;
        if (task.status === 'blocked' || task.status === 'reviewing')
            group.blocked++;
        if (task.status === 'waiting')
            group.waiting++;
        if (task.status === 'failed')
            group.failed++;
    }
    let leaf = 0, levels = 0;
    const nodes: NonNullable<ReturnType<typeof byId.get>>[] = [];
    function visit(id: string, depth: number): number {
        const g = byId.get(id)!;
        nodes.push(g);
        g.depth = depth;
        levels = Math.max(levels, depth + 1);
        const rows = g.children.map((child) => {
            const y = visit(child, depth + 1);
            const c = byId.get(child)!;
            g.online += c.online;
            g.lost += c.lost;
            g.total += c.total;
            g.done += c.done;
            g.waiting += c.waiting;
            g.blocked += c.blocked;
            g.failed += c.failed;
            return y;
        });
        g.y = rows.length ? (rows[0] + rows[rows.length - 1]) / 2 : leaf++;
        return g.y;
    }
    for (const group of byId.values())
        if (!group.parentId || !byId.has(group.parentId))
            visit(group.id, 0);
    const width = Math.max(630, levels * 205 + 20), height = Math.max(235, leaf * 51 + 38), nodeWidth = 153;
    for (const g of nodes) {
        g.x =
            levels > 1
                ? 18 + (g.depth * (width - nodeWidth - 36)) / (levels - 1)
                : (width - nodeWidth) / 2;
        g.y = leaf > 1 ? 33 + (g.y * (height - 82)) / (leaf - 1) : height / 2 - 18;
    }
    return { nodes, byId, width, height, levels, nodeWidth };
}
export type MapNode = ReturnType<typeof teamTree>['nodes'][number];
export function groupStatus(node: MapNode) {
    if (node.paused)
        return { tone: 'blocked', text: tr("Team paused") };
    if (node.failed)
        return { tone: 'lost', text: node.failed + tr(" failed tasks") };
    if (node.status === 'closed')
        return { tone: 'closed', text: tr("Finished \u00B7 ") + node.done + tr(" delivered items") };
    if (node.blocked)
        return {
            tone: 'blocked',
            text: (node.children.length ? tr("Contains ") : '') + node.blocked + tr(" blocked tasks"),
        };
    if (node.online)
        return {
            tone: 'online',
            text: node.id === 'hive'
                ? tr("Global scheduling") : node.online + tr(" agents online") + (node.children.length ? tr(" \u00B7 Including child teams") : ''),
        };
    if (node.waiting)
        return { tone: 'waiting', text: tr("Awaiting upstream delivery") };
    return { tone: 'ready', text: node.id === 'hive' ? tr("Forming teams") : tr("Waiting to execute") };
}
const recordedStates: Record<string, TaskStatus> = {
    'task.started': 'running',
    'task.interrupted': 'waiting',
    'task.revised': 'waiting',
    'task.review_queued': 'reviewing',
    'task.coordination_queued': 'blocked',
    'task.moved': 'waiting',
    'task.cancelled': 'stopped',
    'task.question': 'blocked',
    'task.reassigned': 'running',
    'task.held': 'blocked',
    'task.blocked': 'blocked',
    'task.waiting': 'waiting',
    'task.released': 'waiting',
    'task.ready': 'ready',
    'task.failed': 'failed',
    'task.delivered': 'done',
    'fact.published': 'done',
};
// Use the snapshot only for immutable names. Membership, task counts and status
// must all come from events at or before the selected sequence.
type State = {
    teams: Map<string, Group>;
    bees: Map<string, Member>;
    tasks: Map<string, Job>;
};
const emptyState = (): State => ({
    teams: new Map(),
    bees: new Map(),
    tasks: new Map(),
});
function cloneMap<T extends object>(map: Map<string, T>) {
    return new Map([...map].map(([id, v]) => [id, { ...v }]));
}
const cloneState = (s: State): State => ({
    teams: cloneMap(s.teams),
    bees: cloneMap(s.bees),
    tasks: cloneMap(s.tasks),
});
function apply(state: State, names: Map<string, Team>, e: Entry) {
    const { teams, bees, tasks } = state;
    const team = e.teamId, bee = e.beeId, task = e.taskId;
    if (e.kind === 'run.created')
        teams.set('hive', {
            id: 'hive',
            name: names.get('hive')?.name || tr("Queen"),
            parentId: null,
            status: 'active',
        });
    if (e.kind === 'team.created' && team)
        teams.set(team, {
            id: team,
            name: names.get(team)?.name || team,
            parentId: typeof e.data.parentId === 'string'
                ? e.data.parentId
                : names.get(team)?.parentId || 'hive',
            status: 'active',
        });
    if (e.kind === 'team.closed' && team && teams.has(team))
        teams.get(team)!.status = 'closed';
    if (team &&
        teams.has(team) &&
        ['team.reopened', 'team.resumed', 'team.paused'].includes(e.kind)) {
        teams.get(team)!.status = 'active';
        if (e.kind !== 'team.reopened')
            teams.get(team)!.paused = e.kind === 'team.paused';
    }
    if (bee &&
        team &&
        bees.has(bee) &&
        ['bee.moved', 'bee.returned'].includes(e.kind))
        bees.get(bee)!.teamId = team;
    if (task && team && tasks.has(task) && e.kind === 'task.moved')
        tasks.get(task)!.teamId = team;
    if (e.kind === 'request.created' && task && tasks.has(task)) {
        tasks.get(task)!.status =
            e.data.kind === 'review' ? 'reviewing' : 'blocked';
        for (const b of bees.values())
            if (b.taskId === task)
                b.taskId = null;
    }
    if (e.kind === 'request.completed' &&
        task &&
        tasks.has(task) &&
        tasks.get(task)!.status !== 'done')
        tasks.get(task)!.status = 'waiting';
    if (e.kind === 'request.superseded' && task && tasks.has(task))
        tasks.get(task)!.status = 'waiting';
    if (e.kind === 'bee.joined' && bee && team)
        bees.set(bee, { id: bee, teamId: team, status: 'online' });
    if (bee &&
        bees.has(bee) &&
        (e.kind === 'bee.lost' || e.kind === 'bee.retired'))
        bees.get(bee)!.status = e.kind === 'bee.lost' ? 'lost' : 'retired';
    const actor = bee ? bees.get(bee) : undefined;
    if (actor &&
        e.kind === 'bee.joined' &&
        ['queen', 'lead', 'worker'].includes(String(e.data.role)))
        actor.role = e.data.role as Bee['role'];
    if (actor && e.kind === 'team.succeeded')
        actor.role = 'lead';
    if (actor && task && ['task.started', 'task.reassigned'].includes(e.kind))
        actor.taskId = task;
    if (actor &&
        [
            'bee.lost',
            'bee.retired',
            'task.delivered',
            'fact.published',
            'task.failed',
            'task.blocked',
            'task.interrupted',
            'task.question',
        ].includes(e.kind))
        actor.taskId = null;
    if (task && team && e.kind === 'task.created')
        tasks.set(task, {
            id: task,
            teamId: team,
            status: Array.isArray(e.data.dependsOn) && e.data.dependsOn.length
                ? 'waiting'
                : 'ready',
        });
    if (task && tasks.has(task) && recordedStates[e.kind])
        tasks.get(task)!.status = recordedStates[e.kind];
    if (e.kind === 'run.completed' || e.kind === 'run.failed') {
        for (const g of teams.values())
            g.status = 'closed';
        for (const b of bees.values())
            if (b.status === 'online') {
                b.status = 'retired';
                b.taskId = null;
            }
        for (const t of tasks.values())
            if (t.status !== 'done' && t.status !== 'failed')
                t.status = 'stopped';
    }
}
export function makeSceneReader() {
    let next = 0, state = emptyState(), origin: Entry | undefined;
    const saved = new Map<number, State>();
    let lastTeams: Team[] | undefined, names = new Map<string, Team>();
    let prevTasks: Task[] | undefined, taskNames = new Map<string, string>();
    return (run: Pick<Run, 'teams'> & Partial<Pick<Run, 'tasks'>>, events: Entry[], seq: number): Scene => {
        if (run.tasks !== prevTasks) {
            taskNames = new Map((run.tasks || []).map((t) => [t.id, t.name]));
            prevTasks = run.tasks;
        }
        if (lastTeams !== run.teams) {
            names = new Map(run.teams.map((t) => [t.id, t]));
            lastTeams = run.teams;
        }
        if (origin !== events[0]) {
            state = emptyState();
            next = 0;
            origin = events[0];
            saved.clear();
        }
        if (next > events.length || (next > 0 && events[next - 1]?.seq > seq)) {
            let best = 0;
            for (const n of saved.keys())
                if (n > best && n <= events.length && events[n - 1].seq <= seq)
                    best = n;
            next = best;
            state = best ? cloneState(saved.get(best)!) : emptyState();
        }
        while (next < events.length && events[next].seq <= seq) {
            apply(state, names, events[next++]);
            if (next % 128 === 0 && !saved.has(next)) {
                saved.set(next, cloneState(state));
                if (saved.size > 16)
                    saved.delete(saved.keys().next().value!);
            }
        }
        return {
            teams: [...state.teams.values()].map((v) => ({ ...v })),
            bees: [...state.bees.values()].map((v) => ({ ...v })),
            tasks: [...state.tasks.values()].map((v) => ({
                ...v,
                ...(taskNames.has(v.id) ? { name: taskNames.get(v.id) } : {}),
            })),
        };
    };
}
export function sceneAt(run: Pick<Run, 'teams'>, events: Entry[], seq: number) {
    return makeSceneReader()(run, events, seq);
}
export const isMilestone = (e: Entry) => e.kind.startsWith('request.') ||
    [
        'task.revised',
        'task.invalidated',
        'task.decomposed',
        'task.moved',
        'bee.moved',
        'bee.returned',
        'team.paused',
        'team.resumed',
        'team.reopened',
        'run.goal_changed',
    ].includes(e.kind) ||
    [
        'run.created',
        'run.paused',
        'run.resumed',
        'task.interrupted',
        'task.question',
        'task.answered',
        'run.completed',
        'run.failed',
        'run.recovered',
        'bee.lost',
        'team.created',
        'team.succeeded',
        'task.reassigned',
        'task.held',
        'task.released',
        'task.failed',
        'task.delivered',
        'fact.published',
    ].includes(e.kind) ||
    (e.kind === 'task.blocked' && !!e.beeId) ||
    (e.kind === 'chat.message' &&
        (e.data.sender === 'human' || ['handoff', 'coordination'].includes(String(e.data.purpose))));
export function checkpoints(events: Entry[]) {
    const choices: [
        string,
        (e: Entry) => boolean
    ][] = [
        [tr("Start run"), (e) => e.kind === 'run.created'],
        [tr("Start collaboration"), (e) => e.kind === 'request.created'],
        [tr("Rework revision"), (e) => e.kind === 'task.revised'],
        [tr("Temporary loan"), (e) => e.kind === 'bee.moved'],
        [tr("Autonomous split"), (e) => e.kind === 'task.decomposed'],
        [tr("First child team"), (e) => e.kind === 'team.created'],
        [tr("First exit"), (e) => e.kind === 'bee.lost'],
        [tr("Task taken over"), (e) => e.kind === 'task.reassigned'],
        [tr("Human intervention"), (e) => ['run.paused', 'task.held'].includes(e.kind)],
        [
            tr("Cross-team message"),
            (e) => e.kind === 'chat.message' && e.data.purpose === 'handoff',
        ],
        [tr("Run ended"), (e) => ['run.completed', 'run.failed'].includes(e.kind)],
    ];
    return choices.flatMap(([label, find]) => {
        const event = events.find(find);
        return event ? [{ label, event }] : [];
    });
}
export function lastHandoff(events: Entry[]) {
    let loss: Entry | undefined;
    for (let i = events.length - 1; i >= 0; i--)
        if (events[i].kind === 'bee.lost' && events[i].beeId) {
            loss = events[i];
            break;
        }
    if (!loss)
        return null;
    const exit = loss;
    const next = exit.taskId
        ? events.find((e) => e.seq > exit.seq &&
            e.kind === 'task.reassigned' &&
            e.taskId === exit.taskId &&
            e.data.previousBeeId === exit.beeId)
        : events.find((e) => e.seq > exit.seq &&
            (e.kind === 'team.succeeded' || e.kind === 'bee.joined') &&
            e.teamId === exit.teamId &&
            e.data.predecessor === exit.beeId);
    return { loss, next };
}
export function onlineTrace(events: Entry[]) {
    const active = new Set<string>(), points: {
        at: number;
        count: number;
    }[] = [];
    for (const e of events) {
        const before = active.size;
        if (e.kind === 'bee.joined' && e.beeId)
            active.add(e.beeId);
        if ((e.kind === 'bee.lost' || e.kind === 'bee.retired') && e.beeId)
            active.delete(e.beeId);
        if (before !== active.size || e.kind === 'run.created')
            points.push({ at: e.at, count: active.size });
    }
    return points;
}

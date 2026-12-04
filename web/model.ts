import {legacyEventText} from '../shared/legacy-event-text.mjs';
import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
export type RunStatus = 'running' | 'paused' | 'completed' | 'failed';
export type TaskStatus = 'waiting' | 'ready' | 'running' | 'blocked' | 'reviewing' | 'done' | 'failed' | 'stopped';
export type Bee = {
    id: string;
    name: string;
    role: 'queen' | 'lead' | 'worker';
    teamId: string;
    status: 'online' | 'lost' | 'retired';
    bornAt: number;
    lastSeen: number;
    endedAt: number | null;
    reason: string;
    taskId: string | null;
    successor?: string;
    loan?: {
        homeTeamId: string;
        requestId: string;
        untilTaskId: string;
    };
};
export type Task = {
    id: string;
    moduleId?: string;
    reviewGate?: boolean;
    awaitingHuman?: string;
    revision?: number;
    waitingOn?: string;
    acceptance?: string;
    instructions?: string;
    history?: {
        revision: number;
        result: unknown;
        reason: string;
        at: number;
    }[];
    kind: string;
    name: string;
    teamId: string;
    deps: string[];
    status: TaskStatus;
    attempt: number;
    owner: string | null;
    previousOwner: string | null;
    held: boolean;
    reason: string;
    createdAt: number;
    startedAt: number | null;
    blockedAt: number | null;
    retryAt: number;
    finishedAt: number | null;
    result: unknown;
};
export type Team = {
    id: string;
    name: string;
    parentId: string | null;
    leadId: string | null;
    status: 'active' | 'closed';
    paused?: boolean;
    memberLimit?: number;
    memberMax?: number;
};
export type Entry = {
    runId: string;
    seq: number;
    at: number;
    kind: string;
    level: 'info' | 'warn' | 'error';
    message: string;
    taskId?: string;
    requestId?: string;
    beeId?: string;
    teamId?: string;
    data: Record<string, unknown>;
};
export type RunItem = {
    id: string;
    name: string;
    status: RunStatus;
    mode: 'local' | 'harness';
    model?: string;
    createdAt: number;
    updatedAt: number;
};
export type Telemetry = {
    coordination?: {
        enabled: boolean;
        total: number;
        open: number;
        human: number;
        completed: number;
        escalated: number;
        reworks: number;
        borrowed: number;
    };
    tasks: number;
    teams: number;
    statuses: Record<string, number>;
    executing: number;
    executionLimit: number;
    peakExecuting: number | null;
    retries: number;
    faults: number;
    elapsedMs: number;
    models: {
        instrumented: boolean;
        active: number;
        queued: number;
        limit: number;
        started: number;
        completed: number;
        failed: number;
        peak: number;
        p95Ms: number | null;
        totalMs: number;
        queueMs: number;
    };
};
export type Run = RunItem & {
    telemetry?: Telemetry;
    workflow?: 'migration' | 'brief';
    goal: string;
    goalVersion?: number;
    autonomy?: {
        enabled: boolean;
        initialMembers: number;
        maxMembers: number;
        reviewDeliveries: boolean;
        maxRounds: number;
    };
    requests?: CoordinationRequest[];
    capacity: number;
    peakOnline: number;
    seq: number;
    finishedAt: number | null;
    teams: Team[];
    tasks: Task[];
    bees: Bee[];
};
export type Config = {
    harness: boolean;
    model: string;
    modelIssue: string | null;
    maximumTasks: number;
    maximumCapacity: number;
    workerLimit: number;
    modelConcurrency: number;
    maximumModules: number;
    goal: string;
};
export type Selection = {
    type: 'task' | 'team' | 'bee';
    id: string;
};
export const states: Record<string, string> = {
    get reviewing() {
        return tr("Awaiting verification");
    },
    get waiting() {
        return tr("Awaiting dependencies");
    },
    get ready() {
        return tr("Ready to claim");
    },
    get running() {
        return tr("In progress");
    },
    get blocked() {
        return tr("Blocked");
    },
    get done() {
        return tr("Delivered");
    },
    get failed() {
        return tr("Failed");
    },
    get stopped() {
        return tr("Stopped");
    },
    get completed() {
        return tr("Completed");
    },
    get paused() {
        return tr("Paused by human");
    },
    get online() {
        return tr("Online");
    },
    get lost() {
        return tr("Unexpected exit");
    },
    get retired() {
        return tr("Finished");
    },
    get closed() {
        return tr("Disbanded");
    },
    get active() {
        return tr("Operating");
    },
};
export type CoordinationRequest = {
    id: string;
    kind: string;
    status: string;
    version: number;
    sourceTaskId: string;
    sourceRevision: number;
    targetTaskId?: string;
    targetRevision?: number;
    fromTeamId: string;
    toTeamId: string;
    round: number;
    reason: string;
    evidence: string;
    acceptance: string;
    outcome?: string;
    question?: string;
    createdAt: number;
    updatedAt: number;
    finishedAt?: number;
    deadline: number | null;
    escalated?: boolean;
    workIds: string[];
    count?: number;
    donorTeamId?: string;
    plan?: {
        team: string[];
        title: string;
        after: number[];
        acceptance?: string;
        instructions?: string;
    }[];
    memberIds?: string[];
    responses: {
        at: number;
        teamId: string;
        decision: string;
        message: string;
        source: string;
    }[];
};
const names: Record<string, string> = {
    get 'request.created'() {
        return tr("Start collaboration");
    },
    get 'request.queued'() {
        return tr("Awaiting team action");
    },
    get 'request.decided'() {
        return tr("Team decides");
    },
    get 'request.countered'() {
        return tr("Counterproposal");
    },
    get 'request.approval'() {
        return tr("Member loan requested");
    },
    get 'request.working'() {
        return tr("Follow-up work");
    },
    get 'request.escalated'() {
        return tr("Escalate to queen");
    },
    get 'request.human'() {
        return tr("Awaiting human resolution");
    },
    get 'request.completed'() {
        return tr("Collaboration implemented");
    },
    get 'request.superseded'() {
        return tr("Previous request invalidated");
    },
    get 'request.paused'() {
        return tr("Collaboration paused");
    },
    get 'request.resumed'() {
        return tr("Collaboration resumed");
    },
    get 'task.revised'() {
        return tr("Task revised");
    },
    get 'task.review_queued'() {
        return tr("Review queued");
    },
    get 'task.coordination_queued'() {
        return tr("Collaboration queued");
    },
    get 'task.dependencies'() {
        return tr("Dependencies updated");
    },
    get 'task.invalidated'() {
        return tr("Downstream invalidated");
    },
    get 'task.decomposed'() {
        return tr("Split task");
    },
    get 'task.moved'() {
        return tr("Transfer task");
    },
    get 'task.cancelled'() {
        return tr("Previous attempt stopped");
    },
    get 'task.staffed'() {
        return tr("Members assigned");
    },
    get 'team.budget'() {
        return tr("Capacity allocated");
    },
    get 'team.paused'() {
        return tr("Pause team");
    },
    get 'team.resumed'() {
        return tr("Resume team");
    },
    get 'team.reopened'() {
        return tr("Team restarted");
    },
    get 'bee.moved'() {
        return tr("Member loaned");
    },
    get 'bee.returned'() {
        return tr("Member returned");
    },
    get 'run.goal_changed'() {
        return tr("Change objective");
    },
    get 'run.goal_review'() {
        return tr("New objective reviewed");
    },
    get 'model.queued'() {
        return tr("Model queued");
    },
    get 'model.started'() {
        return tr("Model calls");
    },
    get 'model.finished'() {
        return tr("Model response");
    },
    get 'model.failed'() {
        return tr("Model error");
    },
    get 'run.created'() {
        return tr("Run launched");
    },
    get 'run.paused'() {
        return tr("Pause swarm");
    },
    get 'run.resumed'() {
        return tr("Resume swarm");
    },
    get 'task.interrupted'() {
        return tr("Attempt interrupted");
    },
    get 'chat.message'() {
        return tr("Group chat message");
    },
    get 'task.question'() {
        return tr("Member question");
    },
    get 'task.answered'() {
        return tr("Human answer");
    },
    get 'run.completed'() {
        return tr("Run completed");
    },
    get 'run.failed'() {
        return tr("Run failed");
    },
    get 'run.recovered'() {
        return tr("Service recovered");
    },
    get 'team.created'() {
        return tr("Team formed");
    },
    get 'team.closed'() {
        return tr("Team finished");
    },
    get 'team.succeeded'() {
        return tr("Leadership succeeded");
    },
    get 'bee.joined'() {
        return tr("Member joined");
    },
    get 'bee.lost'() {
        return tr("Unexpected exit");
    },
    get 'bee.retired'() {
        return tr("Finished normally");
    },
    get 'task.created'() {
        return tr("Task created");
    },
    get 'task.started'() {
        return tr("Execution started");
    },
    get 'task.progress'() {
        return tr("Task progress");
    },
    get 'task.blocked'() {
        return tr("Task blocked");
    },
    get 'task.failed'() {
        return tr("Acceptance failed");
    },
    get 'task.ready'() {
        return tr("Dependencies ready");
    },
    get 'task.waiting'() {
        return tr("Awaiting dependencies");
    },
    get 'task.delivered'() {
        return tr("Delivery accepted");
    },
    get 'task.reassigned'() {
        return tr("Task taken over");
    },
    get 'task.held'() {
        return tr("Held by human");
    },
    get 'task.released'() {
        return tr("Resume task");
    },
    get 'fact.published'() {
        return tr("Shared contract");
    },
};
export const eventName = (e: Entry) => e.kind === 'chat.message' && e.data.purpose === 'handoff'
    ? tr("Cross-team handoff") : e.kind === 'chat.message' && e.data.purpose === 'coordination' ? tr("Team negotiation") : names[e.kind] || e.kind;
export function eventTone(e: Entry) {
    if (e.level !== 'info')
        return e.level;
    if (e.kind === 'task.reassigned' || e.kind === 'team.succeeded')
        return 'handoff';
    if (['run.completed', 'fact.published', 'task.delivered'].includes(e.kind))
        return 'delivery';
    if (e.kind === 'team.created')
        return 'team';
    return 'info';
}
export const modeName = (m: string) => m === 'local' ? tr("Scheduling rehearsal (rules)") : tr("Model execution");
export const time = (n: number) => formatClock(n);
export const span = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? s + tr(" seconds") : Math.floor(s / 60) + tr(" min ") + (s % 60) + tr(" seconds");
};
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
    const response = await fetch('/api/' + path, {
        cache: 'no-store',
        ...options,
        headers:{'accept-language':getLocale(),...options?.headers},
    });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Error(data.error || tr("Request failed. Check the HiveScope service."));
    }
    return response.json();
}
export const post = (data: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
});

export const eventText=(event:Entry)=>legacyEventText(event,getLocale());

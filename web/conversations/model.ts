import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import type {ActivityDetail} from '../../shared/work-activity.mjs';
export interface Capability {
    ready: boolean;
    model: string;
    issue?: string;
    code?: string;
}
export interface Attachment {
    materialVersion?:number;
    id: string;
    clientId: string;
    name: string;
    digest: string;
    size: number;
    parseStatus: string;
    workspaceManifest?: boolean;
    format?: string;
    document?: {
        pageCount: number;
        outlineCount: number;
    };
    parseError?: string;
}
export interface LocalConnection {
    projectConnectionId?: string;
    id: string;
    path: string;
    status: string;
    mode: 'read' | 'write';
    allowCommands: boolean;
    configuredAllowCommands?: boolean;
    commandAuthority?: 'harness' | 'connection';
    autoApply: boolean;
    excludes: string[];
    fileCount: number;
    totalBytes: number;
    excludedCount: number;
    excluded?: {
        path: string;
        reason: string;
    }[];
    manifestRef: {
        kind: string;
        id: string;
        version: number;
        digest: string;
    };
}
export type WorkIntent = {schemaVersion:1;kind:'chat'} | {schemaVersion:1;kind:'work';action:'start'|'resume'|'revise';executionId?:string};
export interface WorkRoutingReceipt {schemaVersion:1;messageId:string;requested:WorkIntent|null;state:'requested'|'registered'|'not_registered'|'needs_clarification'|'blocked'|'failed';executionId?:string;action?:string;commandId?:string;records:{action:string;executionId:string;commandId:string}[];errorCode?:string;questionId?:string;updatedAt:number;}
export interface Message {
    workDelivery?:boolean;
    discussionSummary?: boolean;
    discussionOutcome?: string;
    supersedesMessageId?: string;
    displayName?: string;
    id: string;
    clientId?: string;
    role: string;
    text: string;
    requestText?: string;
    locale?: string;
    questionId?: string;
    attachmentIds?: string[];
    executionId?: string;
    newWork?: boolean;
    workIntent?: WorkIntent;
    routingReceipt?: WorkRoutingReceipt;
    createdAt: number;
    status?: string;
    error?: {
        code: string;
        message: string;
    };
}
export interface Conversation {
    projectId?: string;
    id: string;
    title: string;
    executionIds: string[];
    updatedAt: number;
    localConnectionId?: string;
}
export interface PermissionSettings {preset:string;revision:number;state:string;pendingCount:number;options:{value:string;name?:string}[];catalogVerified?:boolean;errorCode?:string;applied?:{verified:boolean};}
export interface NativeApproval {id:string;kind?:string;state:string;outcome?:string;answers?:{id:string;selected:string[];custom?:string}[];permissionRevision:number;createdAt:number;agentId:string;executionId?:string;taskId?:string;nativeSessionId:string;rootSessionId:string;toolName:string;cwd?:string;arguments?:unknown;reason?:string;questions?:{id:string;question:string;options?:(string|{label:string;description?:string})[]}[];}
export interface ConversationSnapshot {
    activityDetail?:ActivityDetail;
    permissions?:PermissionSettings;
    approvals?:NativeApproval[];
    workspaceVersion?: number;
    conversation: Conversation;
    connections?: LocalConnection[];
    messages: Message[];
    attachments: Attachment[];
    questions: {
        id: string;
        question: string;
        status: string;
        options: string[];
    }[];
    unresolvedEffects: {
        tool: string;
        state: string;
    }[];
    capability: Capability;
    headSeq: number;
    activity: string;
}
export interface Team {
    description?:string;
    scopeId?:string;
    id: string;
    name: string;
    parentId?: string;
    status: string;
    leadId: string;
}
export interface Agent {
    id: string;
    name: string;
    role: string;
    observedNative?: boolean;
    nativeSessionId?: string;
    nativeStatus?: string;
    parentAgentId?: string;
    teamId: string;
    status: string;
    taskId?: string;
    currentTaskId?: string;
    activationId?: string;
    reason?: string;
    retiredReason?: string;
    createdAt?: number;
    retiredAt?: number;
    lostAt?: number;
}
export interface Task {
    id: string;
    teamId: string;
    title: string;
    goal: string;
    status: string;
    purpose?: string;
    chatMessageId?: string;
    preferredAgentId?:string;
    humanRequestId?: string;
    finishReason?: string;
    nativeStopConfirmed?: boolean;
    held?: boolean;
    reason?: string;
    taskVersion: number;
    ownerId?: string;
    outputVerified?: boolean;
    dependencyIds?: string[];
    cancelledDependencyIds?:string[];
    createdAt?: number;
    startedAt?: number;
    finishedAt?: number;
    acceptance: {
        verifierId?: string;
        description?: string;
    };
}
export interface Artifact {
    id: string;
    path: string;
    version: number;
    digest: string;
    size: number;
    verified: boolean;
    taskId: string;
    status: string;
    verificationId: string;
    workspaceDelta?: boolean;
}
export interface TeamMessage {
    recipientIds?:string[];
    materialRefs?:import('../projects/model').MaterialRef[];
    replyCancelled?:boolean;
    repliedRecipientIds?:string[];
    id: string;
    channel: string;
    teamId: string;
    text: string;
    sender: {
        kind: string;
        id: string;
    };
    createdAt: number;
    replyTo?: string;
    replyRequested?: boolean;
    replyHandled?: boolean;
}
export interface CoreEvent {
    streamId: string;
    seq: number;
    eventId?: string;
    at?: number;
    timestamp: number;
    kind: string;
    actor?: {
        kind: string;
        id: string;
    } | null;
    causationId?: string;
    data: Record<string, unknown>;
}
export interface ExecutionSnapshot {
    execution: {
        mode?: string;
        discussion?: {outcome?:string;};
        id: string;
        conversationId: string;
        goal: string;
        status: string;
        createdAt: number;
    };
    teams: Team[];
    agents: Agent[];
    tasks: Task[];
    requests: {
        id: string;
        requestKind: string;
        fromTeamId: string;
        toTeamId: string;
        sourceTaskId?: string;
        status: string;
        message: string;
        question?: string;
        createdAt?: number;
        rounds?: number;
        response?: {
            outcome: string;
            message: string;
        };
    }[];
    artifacts: Artifact[];
    artifactVersions: (Artifact & {
        artifactId: string;
        artifactVersion: number;
    })[];
    messages: TeamMessage[];
    controls: {
        id: string;
        action: string;
        state: string;
        target: {
            kind: string;
            id: string;
        };
    }[];
    candidates: {
        id: string;
        status: string;
        unverifiedReason?:string;
        files: {
            path: string;
            size: number;
            workspaceDelta?: boolean;
        }[];
        localChangeSet?: {
            connectionId?:string;
            ownChanges: {
                path: string;
                action: string;
            }[];
            changes: {
                path: string;
                action: string;
            }[];
        };
        fence: {
            taskId: string;
            taskVersion?:number;
        };
    }[];
    verifications: {
        id: string;
        candidateId: string;
        verifierId: string;
        status: string;
        result: {
            passed?:boolean;
            error?: string;
            output?: string;
            reason?: string;
        };
    }[];
    headSeq: number;
}
export interface Upload {
    clientId: string;
    file: File;
    progress: number;
    status: 'uploading' | 'processing' | 'ready' | 'failed' | 'cancelled';
    error?: string;
    attachment?: Attachment;
    xhr?: XMLHttpRequest;
}
export const uid = (): string => crypto.randomUUID();
export const clock = (at?: number) => at ? new Date(at).toLocaleTimeString(getLocale(), { hour12: false }) : '—';
export const bytes = (size: number) => { const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let value = size, index = 0; while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
} return `${index ? value.toFixed(1) : value} ${units[index]}`; };
const names: Record<string, string> = { get queued() {
        return tr("Awaiting reply");
    }, get running() {
        return tr("Processing");
    }, get active() {
        return tr("Active");
    }, get completed() {
        return tr("Completed");
    }, get done() {
        return tr("Completed");
    }, get cancelled() {
        return tr("Cancelled");
    }, get paused() {
        return tr("Paused");
    }, get pausing() {
        return tr("Interrupting");
    }, get quiescing() {
        return tr("Interrupting");
    }, get requested() {
        return tr("Registered");
    }, get settled() {
        return tr("Settled");
    }, get failed() {
        return tr("Failed");
    }, get unknown() {
        return tr("Needs reconciliation");
    }, get needs_attention() {
        return tr("Needs attention");
    }, get blocked() {
        return tr("Blocked");
    }, get idle() {
        return tr("Idle");
    }, get working() {
        return tr("Working");
    }, get lost() {
        return tr("Lost contact");
    }, get retired() {
        return tr("Retired");
    }, get ready() {
        return tr("Awaiting scheduling");
    }, get waiting_dependencies() {
        return tr("Awaiting delivery");
    }, get waiting_collaboration() {
        return tr("Awaiting collaboration");
    }, get waiting_human() {
        return tr("Awaiting your answer");
    }, get awaiting_submission() {
        return tr("Output not yet submitted");
    }, get escalated() {
        return tr("Human action required");
    }, get resolved() {
        return tr("Answered");
    }, get unverified() {
        return tr("Awaiting acceptance");
    }, get reviewing() {
        return tr("Awaiting review");
    }, get verified() {
        return tr("Verification passed");
    }, get rejected() {
        return tr("Verification failed");
    }, get conflict() {
        return tr("Version conflict");
    }, get sleeping() {
        return tr("Dormant");
    }, get stopped() {
        return tr("Stopped");
    } };
export const statusName = (status: string) => names[status] || status;
export function reasonName(reason?: string) {
    if (!reason)
        return '';
    const labels: Record<string, string> = { REVISION_REQUIRED: tr("The original operation identity is missing. Revise this task before resuming."), "The original operation identity is missing. Revise this task before resuming.": tr("The original operation identity is missing. Revise this task before resuming."), DEPENDENCY_CANCELLED: tr("A prerequisite was cancelled. Revise or replace it before continuing."), NATIVE_TURN_FAILED: tr("This model turn failed. Inspect it before continuing."), NATIVE_TIMEOUT: tr("The native turn reached its explicitly configured time limit."), DELIVERY_NOT_SUBMITTED: tr("The model replied but has not submitted verifiable files"), CAPABILITY_PROFILE_MISMATCH: tr("The capability report does not match the configured Harness profile."), CAPABILITY_SESSION_MISMATCH: tr("The opened Harness session does not match its verified profile and versions."), INVALID_HARNESS_CONFIGURATION: tr("The Harness configuration or permission host is invalid."), CAPABILITY_NOT_READY: tr("The model environment has not passed capability checks"), MODEL_BUDGET_EXHAUSTED: tr("The model request budget is exhausted"), RECONCILE_REQUIRED: tr("The previous operation still needs reconciliation"), 'native response is not a verified delivery': tr("The model replied but has not submitted verifiable files"), 'waiting for delegated work': tr("Awaiting delivery of delegated work"), 'waiting for a versioned collaboration response': tr("Awaiting an actual response from another team"), 'dependent outputs are ready; a verified delivery is still required': tr("Subtasks delivered; the final result still needs assembly and review"), 'same dependency evidence produced no delivery in three turns': tr("Three turns with unchanged sources produced no delivery; adjustment required"), 'dependency material is missing a shared grant': tr("Awaiting a shared grant for the required sources") };
    return labels[reason] || reason;
}
export class ApiError extends Error {
    code: string;
    messageId?: string;
    constructor(value: {
        error?: string;
        code?: string;
        messageId?: string;
    }) { super(value.error || tr("The request did not complete. Please retry.")); this.code = value.code || 'NETWORK_ERROR'; this.messageId = value.messageId; }
}
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await fetch('/api' + path, { signal, headers:{'accept-language':getLocale()}, ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'accept-language':getLocale() }, body: JSON.stringify(body) }) });
    const value = await res.json();
    if (!res.ok)
        throw new ApiError(value);
    return value;
}

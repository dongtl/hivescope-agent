export interface WorkRecord { id: string; conversationId?: string; status: string; createdAt: number; }
export interface WorkSelection { conversationId?: string | null; rememberedId?: string | null; pinned?: boolean; }
export interface PendingRecord { id: string; kind: string; actionScope?: 'project' | 'conversation' | 'work'; conversationId?: string; executionId?: string; fromConversationId?: string; toConversationId?: string; fromExecutionId?: string; toExecutionId?: string; }
export interface PendingScope { scope?: 'project' | 'conversation' | 'work'; conversationId?: string | null; executionId?: string | null; includeConversation?: boolean; }
export function selectCurrentWork<T extends WorkRecord>(works: T[], selection?: WorkSelection): T | null;
export function scopePending<T extends PendingRecord>(items: T[], scope?: PendingScope): T[];
export interface WorkNavigation {key?:string;projectId:string;conversationId:string|null;workId:string;pinned:boolean;home:boolean;panel:string;cursor:number|null;selection:Record<string,unknown>;composerTarget:string;expanded:boolean;saved:Record<string,Partial<WorkNavigation>>;}
export function reduceWorkbenchNavigation(previous:WorkNavigation|undefined,event:{type:string;[key:string]:unknown}):WorkNavigation;

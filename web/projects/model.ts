import type {Conversation} from '../conversations/model';
export interface Project {id:string;title:string;isDefault:boolean;status:string;version:number;}
export interface ProjectWork {id:string;kind:'execution'|'run';conversationId?:string;title:string;status:string;mode?:string;outcome?:string;createdAt:number;}
export interface ProjectTeam {id:string;name:string;description:string;runningCount:number;queuedCount:number;unknownCount:number;members:{id:string;name:string;role:string}[];activities:{executionId:string;runtimeTeamId:string;status:string;runningCount:number}[];}
export interface ProjectEvent {feedSeq:number;originStreamId:string;originSeq:number;conversationId?:string;executionId?:string;kind:string;timestamp:number;data:Record<string,unknown>;}
export interface MaterialRef {kind:'attachment'|'artifact'|'candidate';id:string;version:number;digest:string;}
export interface ProjectMaterial {id:string;name:string;status:string;sourceRef:MaterialRef;grantVersion:number;conversationId:string;executionId?:string;audience:{kind:string};}
export interface ProjectFact {id:string;text:string;status:string;factVersion:number;evidenceRefs:MaterialRef[];conversationId:string;}
export interface ProjectRequest {id:string;status:string;requestKind:string;message:string;response?:string;requestVersion:number;from:{executionId:string;projectTeamId:string};to:{executionId:string;projectTeamId:string};}
export interface PendingItem {systemTitle?:boolean;id:string;kind:string;executionId?:string;conversationId?:string;title:string;}
export interface ProjectOverview {connections:import('./ProjectSources').ProjectConnection[];project:Project;headSeq:number;feedSeq:number;conversations:Conversation[];works:ProjectWork[];teams:ProjectTeam[];materials:ProjectMaterial[];facts:ProjectFact[];requests:ProjectRequest[];pending:PendingItem[];}

export interface WorkLink {teamId?:string;agentId?:string;taskId?:string;messageId?:string;eventId?:string;eventSeq?:number;sourceRef?:{streamId:string;seq:number};coverage?:'exact'|'related'|'missing'|'source-only';}
export function resolveWorkLink(snapshot:unknown,events:unknown[],selection?:WorkLink):WorkLink;

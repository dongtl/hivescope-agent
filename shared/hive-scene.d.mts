import type {ExecutionViewState} from './core-projection.mjs';
export interface HiveEntity {id:string;name:string;teamId?:string;}
export interface HivePage<T>{visible:T[];total:number;page:number;pages:number;hidden:number;}
export function hiveTeams<T extends HiveEntity>(view:ExecutionViewState,snapshot:{teams:T[];agents:HiveEntity[]},options?:{query?:string;page?:number;pageSize?:number;focusTeamId?:string|null}):HivePage<T>;
export function hiveMembers<T extends HiveEntity>(view:ExecutionViewState,snapshot:{agents:T[]},options?:{teamId?:string;query?:string;page?:number;pageSize?:number}):HivePage<T>;
export function hivePoint(view:ExecutionViewState,teamId:string,options?:{focusTeamId?:string|null;pageSize?:number;slot?:number}):{x:number;y:number};
export function hiveSignals(view:ExecutionViewState,snapshot:unknown,options?:{now?:number;historical?:boolean}):{eventId:string;seq:number;at:number;kind:string;animate:boolean;from:HiveEntity;to:HiveEntity}[];

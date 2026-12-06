import {useState} from 'react';
import type {WorkLink} from '../../shared/work-links.mjs';
const fields=['teamId','agentId','taskId','messageId','eventSeq'] as const;
export function useInspection(executionId:string){
 const key='hivescope.inspection:'+executionId;
 const [selection,setSelection]=useState<WorkLink>(()=>{const p=new URLSearchParams(location.search),value:WorkLink={};let saved={};try{saved=JSON.parse(sessionStorage.getItem(key)||'{}');}catch{}if(p.get('execution')===executionId)for(const field of fields){const raw=p.get(field);if(raw)(value as Record<string,unknown>)[field]=field==='eventSeq'?Number(raw):raw;}return Object.keys(value).length?value:saved;});
 const select=(next:WorkLink)=>{setSelection(next);try{sessionStorage.setItem(key,JSON.stringify(next));}catch{}const url=new URL(location.href);for(const field of fields){if(next[field]===undefined)url.searchParams.delete(field);else url.searchParams.set(field,String(next[field]));}history.replaceState({},'',url);};
 return [selection,select] as const;
}

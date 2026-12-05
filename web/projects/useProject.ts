import {useCallback,useEffect,useRef,useState} from 'react';
import {api,uid} from '../conversations/model';
import {getLocale} from '../i18n';
import type {Project,ProjectOverview,ProjectEvent} from './model';

export function useProject(){
 const [id,setId]=useState(()=>new URLSearchParams(location.search).get('project')||'project_personal'),[projects,setProjects]=useState<Project[]>([]),[overview,setOverview]=useState<ProjectOverview|null>(null),[events,setEvents]=useState<ProjectEvent[]>([]),[connection,setConnection]=useState('connecting'),[error,setError]=useState('');
 const selected=useRef(id),epoch=useRef(0),ticket=useRef(0);selected.current=id;
 const refreshList=useCallback(async()=>{const result=await api<{projects:Project[]}>('/projects');setProjects(result.projects);},[]);
 const refresh=useCallback(async()=>{const target=selected.current,generation=epoch.current,request=++ticket.current;try{const next=await api<ProjectOverview>('/projects/'+target+'/overview');if(generation===epoch.current&&target===selected.current&&request===ticket.current){setOverview(previous=>previous?.project.id===target&&previous.headSeq>next.headSeq?previous:next);setError('');}return next;}catch(e){if(generation===epoch.current&&target===selected.current)setError((e as Error).message);}},[]);
 const select=useCallback((next:string,push=true)=>{if(next!==selected.current){epoch.current++;ticket.current++;selected.current=next;setId(next);setOverview(null);setEvents([]);}if(push){const url=new URL(location.href);url.search='';url.hash='';url.searchParams.set('project',next);history.pushState({},'',url);}},[]);
 const create=async(title:string)=>{const project=await api<Project>('/projects',{clientId:uid(),title,locale:getLocale()});await refreshList();return project;};
 useEffect(()=>{void refreshList().catch(e=>setError((e as Error).message));},[refreshList]);
 useEffect(()=>{
  let disposed=false,source:EventSource|undefined,timer:ReturnType<typeof setTimeout>|undefined,flush:ReturnType<typeof setTimeout>|undefined,retry:ReturnType<typeof setTimeout>|undefined;const target=id,queue:ProjectEvent[]=[];setConnection('connecting');
  const schedule=()=>{if(!timer)timer=setTimeout(()=>{timer=undefined;if(!disposed&&selected.current===target)void refresh();},120);};
  const connect=()=>{void(async()=>{const snapshot=await refresh();if(disposed||selected.current!==target)return;if(!snapshot){setConnection('reconnecting');retry=setTimeout(connect,1500);return;}
   const tail=await api<{events:ProjectEvent[]}>('/projects/'+target+'/activities?tail=100&until='+snapshot.feedSeq);if(disposed||selected.current!==target)return;setEvents(tail.events);
   source=new EventSource('/api/projects/'+target+'/stream?after='+snapshot.feedSeq);
   source.onopen=()=>{if(!disposed){setConnection('online');schedule();}};
   source.onmessage=event=>{if(disposed)return;queue.push(JSON.parse(event.data) as ProjectEvent);if(!flush)flush=setTimeout(()=>{flush=undefined;if(disposed||selected.current!==target)return;const batch=queue.splice(0);setEvents(previous=>[...new Map([...previous,...batch].map(e=>[e.feedSeq,e])).values()].sort((a,b)=>a.feedSeq-b.feedSeq).slice(-200));schedule();},80);};
   source.onerror=()=>{if(!disposed)setConnection('reconnecting');};
  })().catch(e=>{if(!disposed){setError(e.message);setConnection('reconnecting');retry=setTimeout(connect,1500);}});};connect();
  const poll=setInterval(()=>{if(!disposed)void refresh();},7000);
  return()=>{disposed=true;clearTimeout(timer);clearTimeout(flush);clearTimeout(retry);clearInterval(poll);source?.close();};
 },[id,refresh]);
 useEffect(()=>{const pop=()=>select(new URLSearchParams(location.search).get('project')||'project_personal',false);window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[select]);
 return {id,projects,overview:overview?.project.id===id?overview:null,events,connection,error,select,create,refresh,refreshList};
}

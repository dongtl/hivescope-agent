import {useEffect,useRef,useState,type SetStateAction} from 'react';
import {reduceWorkbenchNavigation,type WorkNavigation} from '../../shared/workbench-state.mjs';
import type {ProjectWork} from '../projects/model';
import {readWorkTab,type WorkTab} from './WorkTabs';
const key='hivescope.work-navigation.v1';
export function useWorkNavigation(projectId:string,conversationId:string|null,works:ProjectWork[]|undefined){
 const [stored,store]=useState<WorkNavigation>(()=>{
  let previous;try{previous=JSON.parse(sessionStorage.getItem(key)||'null') || undefined;}catch{}
  let state=reduceWorkbenchNavigation(previous,{type:'context',projectId,conversationId});const p=new URLSearchParams(location.search);
  if(p.has('execution'))state=reduceWorkbenchNavigation(state,{type:'inspect',workId:p.get('execution'),panel:readWorkTab(),cursor:p.has('cursor')?Number(p.get('cursor')):null});
  else if(p.get('collaboration')==='project')state=reduceWorkbenchNavigation(state,{type:'home'});
  return state;
 });
 const view=reduceWorkbenchNavigation(stored,{type:'context',projectId,conversationId}),current=useRef(view);current.current=view;
 const dispatch=(event:Parameters<typeof reduceWorkbenchNavigation>[1])=>store(previous=>reduceWorkbenchNavigation(reduceWorkbenchNavigation(previous,{type:'context',projectId,conversationId}),event));
 useEffect(()=>{if(works)store(previous=>reduceWorkbenchNavigation(reduceWorkbenchNavigation(previous,{type:'context',projectId,conversationId}),{type:'reconcile',works}));},[works,projectId,conversationId]);
 useEffect(()=>{try{sessionStorage.setItem(key,JSON.stringify(view));}catch{}},[view]);
 const patch=<K extends keyof WorkNavigation>(field:K,value:SetStateAction<WorkNavigation[K]>)=>dispatch({type:'patch',value:{[field]:typeof value==='function'?(value as (old:WorkNavigation[K])=>WorkNavigation[K])(current.current[field]):value}});
 return {view,inspectFor:(target:string,workId:string,panel:WorkTab)=>store(previous=>reduceWorkbenchNavigation(reduceWorkbenchNavigation(previous,{type:'context',projectId,conversationId:target}),{type:'inspect',workId,panel})),executionId:view.workId,setExecutionId:(value:SetStateAction<string>)=>{const id=typeof value==='function'?value(current.current.workId):value;dispatch(id?{type:'inspect',workId:id}:{type:'patch',value:{workId:'',pinned:false,cursor:null,selection:{}}});},expanded:view.expanded,setExpanded:(value:SetStateAction<boolean>)=>patch('expanded',value),overviewSelected:view.home,setOverviewSelected:(value:boolean)=>dispatch(value?{type:'home'}:{type:'patch',value:{home:false}}),workTab:view.panel as WorkTab,setWorkTab:(value:WorkTab)=>patch('panel',value),targetExecutionId:view.composerTarget,setTargetExecutionId:(value:SetStateAction<string>)=>patch('composerTarget',value)};
}

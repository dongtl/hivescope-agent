import {useEffect,useRef,useState} from 'react';
const storage='hivescope.project-drafts';
export function useDraft(projectId:string,conversationId:string|null,navigation:number){
 const cache=useRef<Record<string,string>>({});const initialized=useRef(false);if(!initialized.current){initialized.current=true;try{cache.current=JSON.parse(sessionStorage.getItem(storage)||'{}');}catch{}}
 const key=projectId+':'+(conversationId||'new'),[value,setValue]=useState(()=>({key,text:cache.current[key]||''})),previous=useRef({key,navigation});
 const migrate=previous.current.key===projectId+':new'&&!!conversationId&&previous.current.navigation===navigation;
 const text=value.key===key?value.text:cache.current[key]??(migrate?value.text:'');
 const setText=(next:string)=>{cache.current[key]=next;setValue({key,text:next});try{sessionStorage.setItem(storage,JSON.stringify(cache.current));}catch{}};
 useEffect(()=>{if(value.key!==key){cache.current[key]=text;setValue({key,text});}previous.current={key,navigation};},[key,navigation]);
 return [text,setText] as const;
}

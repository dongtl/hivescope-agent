import {useSyncExternalStore} from 'react';
import {Languages} from 'lucide-react';
import {normalizeLocale,translate,localizeSystemText,type Locale} from '../shared/i18n.mjs';
import './i18n.css';

const storageKey='hivescope.locale',listeners=new Set<()=>void>();
function initialLocale():Locale{
 if(typeof window==='undefined')return 'en';
 const query=new URLSearchParams(location.search).get('lang');if(query)return normalizeLocale(query);
 try{const saved=localStorage.getItem(storageKey);if(saved)return normalizeLocale(saved);}catch{}
 return normalizeLocale(navigator.language);
}
let locale=initialLocale();
if(typeof document!=='undefined')document.documentElement.lang=locale;
export const getLocale=()=>locale;
export function setLocale(value:string){
 const next=normalizeLocale(value);try{localStorage.setItem(storageKey,next);}catch{}
 if(next===locale)return;locale=next;document.documentElement.lang=next;
 for(const listener of listeners)listener();
}
export function useLocale(){return useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},getLocale,()=> 'en' as Locale);}
export const tr=(key:string,values:readonly unknown[]=[])=>translate(key,values,locale);
export const systemText=(text:string|undefined|null)=>localizeSystemText(text,locale);
const clocks=new Map<string,Intl.DateTimeFormat>();
export function formatClock(at:number,seconds=true){
 const key=locale+seconds;let format=clocks.get(key);
 if(!format){format=new Intl.DateTimeFormat(locale,{hour12:false,hour:'2-digit',minute:'2-digit',...(seconds?{second:'2-digit'}:{})});clocks.set(key,format);}
 return format.format(at);
}
export function LanguageSelector(){
 const selected=useLocale();
 return <label className="hs-language"><Languages size={14}/><select aria-label="Language / 语言" value={selected} onChange={event=>setLocale(event.target.value)}><option value="en">English</option><option value="zh-CN">简体中文</option></select></label>;
}

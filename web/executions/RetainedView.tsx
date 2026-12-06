import {useEffect,useState,type ReactNode} from 'react';
/** Preserve drafts, filters and scene focus while navigating the same work. */
export function RetainedView({active,children}:{active:boolean;children:ReactNode}){const [visited,setVisited]=useState(active);useEffect(()=>{if(active)setVisited(true);},[active]);return active||visited?<div hidden={!active} className="hu-retained-view">{children}</div>:null;}

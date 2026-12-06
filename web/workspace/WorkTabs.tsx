import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { Network, MessagesSquare, ListChecks, UsersRound, GitBranch, Files, ScrollText, History } from 'lucide-react';
import {useState} from 'react';
export const workTabs = [
    { id: 'scene', get label() {
            return tr("Live collaboration");
        }, Icon: Network }, { id: 'chat', get label() {
            return tr("Team chat");
        }, Icon: MessagesSquare },
    { id: 'tasks', get label() {
            return tr("Task list");
        }, Icon: ListChecks }, { id: 'members', get label() {
            return tr("Members");
        }, Icon: UsersRound },
    { id: 'requests', get label() {
            return tr("Collaboration requests");
        }, Icon: GitBranch }, { id: 'files', get label() {
            return tr("Sources and outputs");
        }, Icon: Files },
    { id: 'logs', get label() {
            return tr("Logs and diagnostics");
        }, Icon: ScrollText }, { id: 'replay', get label() {
            return tr("Collaboration replay");
        }, Icon: History },
] as const;
export type WorkTab = typeof workTabs[number]['id'];
export function readWorkTab(): WorkTab { const value = new URLSearchParams(location.search).get('panel'); return workTabs.some(t => t.id === value) ? value as WorkTab : 'scene'; }
export function WorkTabs({ value, onChange, historicalRecord = false, compact = false }: {
    value: WorkTab;
    onChange: (tab: WorkTab) => void;
    historicalRecord?: boolean;
    compact?: boolean;
}) {
    useLocale();
    const [more,setMore]=useState(false);
    if(compact){const primary=workTabs.filter(t=>!['tasks','members','requests'].includes(t.id)),secondary=workTabs.filter(t=>['tasks','members','requests'].includes(t.id));return <nav className="hu-work-tabs" aria-label={tr('Work views')}><div role="tablist" aria-label={tr('Work inspector')}>{primary.map(({id,label,Icon})=><button role="tab" data-work-tab-id={id} key={id} aria-label={label} aria-selected={value===id} onClick={()=>{setMore(false);onChange(id);}}><Icon size={15}/><span>{tr(({scene:"Hive scene",chat:"Team chat",files:"Outputs",logs:"Logs",replay:"Replay"} as Record<string,string>)[id])}</span></button>)}</div><div className="hu-more"><button className={secondary.some(t=>t.id===value)?'selected':''} aria-label={tr('All inspections')} aria-expanded={more} onClick={()=>setMore(v=>!v)} onKeyDown={e=>{if(e.key==='Escape')setMore(false);}}><ListChecks size={15}/><span>{tr('All inspections')}</span></button>{more&&<div className="hu-inspection-menu" role="tablist" aria-label={tr('All inspections')}>{secondary.map(({id,label,Icon})=><button role="tab" data-work-tab-id={id} key={id} aria-label={label} aria-selected={value===id} onClick={()=>{onChange(id);setMore(false);}}><Icon size={15}/>{label}</button>)}</div>}</div></nav>;}
    return <nav className="hs-work-tabs" aria-label={tr("Work views")}><div role="tablist" aria-label={tr("Work inspector")}>{workTabs.map(({ id, label, Icon }) => <button key={id} role="tab" aria-selected={value === id} disabled={historicalRecord && id !== 'replay'} title={historicalRecord && id !== 'replay' ? tr("Return to live mode to inspect this record") : undefined} onClick={() => onChange(id)}><Icon size={15}/><span>{label}</span></button>)}</div></nav>;
}

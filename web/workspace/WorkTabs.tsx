import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { Network, MessagesSquare, ListChecks, UsersRound, GitBranch, Files, ScrollText, History } from 'lucide-react';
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
export function WorkTabs({ value, onChange, historicalRecord = false }: {
    value: WorkTab;
    onChange: (tab: WorkTab) => void;
    historicalRecord?: boolean;
}) {
    useLocale();
    return <nav className="hs-work-tabs" aria-label={tr("Work views")}><div role="tablist" aria-label={tr("Work inspector")}>{workTabs.map(({ id, label, Icon }) => <button key={id} role="tab" aria-selected={value === id} disabled={historicalRecord && id !== 'replay'} title={historicalRecord && id !== 'replay' ? tr("Return to live mode to inspect this record") : undefined} onClick={() => onChange(id)}><Icon size={15}/><span>{label}</span></button>)}</div></nav>;
}

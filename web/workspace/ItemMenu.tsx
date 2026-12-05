import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
export interface ManagedItem {
    kind: 'conversation' | 'execution' | 'run' | 'project';
    id: string;
    title: string;
}
export type ManagementAction = 'rename' | 'delete';
export const itemName = (item: ManagedItem) => item.kind === 'project' ? tr('Project') : item.kind === 'conversation' ? tr("Conversation") : tr("Work history");
export const shortTitle = (title: string) => { const chars = [...title]; return chars.length > 20 ? chars.slice(0, 20).join('') + '…' : title; };
export function ItemMenu({ item, onAction }: {
    item: ManagedItem;
    onAction: (item: ManagedItem, action: ManagementAction) => void;
}) {
    useLocale();
    const [open, setOpen] = useState(false), [position, setPosition] = useState({ left: 0, top: 0 });
    const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
    useEffect(() => { if (!open)
        return; const outside = (e: Event) => { if (!menu.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        setOpen(false); }, escape = (e: KeyboardEvent) => { if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
    } }; document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape); const close = () => setOpen(false); window.addEventListener('resize', close); return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); window.removeEventListener('resize', close); }; }, [open]);
    useEffect(() => { if (open)
        menu.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, [open]);
    const choose = (action: ManagementAction) => { setOpen(false); trigger.current?.focus(); onAction(item, action); };
    return <><button ref={trigger} className="hs-item-more" aria-label={tr("Manage") + itemName(item) + ' ' + item.title} aria-haspopup="menu" aria-expanded={open} onClick={() => { const r = trigger.current!.getBoundingClientRect(); setPosition({ left: Math.max(8, Math.min(innerWidth - 188, r.right - 180)), top: Math.max(8, Math.min(innerHeight - 112, r.bottom + 5)) }); setOpen(v => !v); }}><MoreHorizontal size={17}/></button>{open && createPortal(<div ref={menu} className="hs-item-menu" role="menu" aria-label={itemName(item) + tr("Action")} style={position} onKeyDown={e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const buttons = [...menu.current!.querySelectorAll<HTMLButtonElement>('button')], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    } }}>{item.kind === 'conversation' && <button role="menuitem" onClick={() => choose('rename')}><Pencil size={14}/>{tr("Rename")}</button>}<button role="menuitem" className="danger" onClick={() => choose('delete')}><Trash2 size={14}/>{tr("Delete")}{itemName(item)}</button></div>, document.body)}</>;
}

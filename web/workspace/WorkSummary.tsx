import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
const key = 'hivescope.work-summary';
function initial() { try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return { collapsed: saved.collapsed === true, height: Math.max(64, Math.min(224, Number(saved.height) || 96)) };
}
catch {
    return { collapsed: false, height: 96 };
} }
export function WorkSummary({ title, goal, children }: {
    title: string;
    goal: string;
    children?: ReactNode;
}) {
    useLocale();
    const [value, setValue] = useState(initial), drag = useRef<{
        y: number;
        height: number;
    } | null>(null);
    const save = (next: typeof value) => { setValue(next); try {
        localStorage.setItem(key, JSON.stringify(next));
    }
    catch { } };
    return <div className="hs-summary"><section className="hs-summary-region hs-record-heading" data-collapsed={value.collapsed} style={{ height: value.collapsed ? 50 : value.height }} aria-label={tr("Work summary")}><div className="hs-summary-leading"><h1 title={title}>{title}</h1>{!value.collapsed && <p>{goal}</p>}</div><div className="hs-summary-actions">{children}<button className="hs-icon" aria-label={value.collapsed ? tr("Expand work summary") : tr("Collapse work summary")} onClick={() => save({ ...value, collapsed: !value.collapsed })}>{value.collapsed ? <ChevronDown size={16}/> : <ChevronUp size={16}/>}</button></div></section>{!value.collapsed && <div className="hs-summary-resize" role="separator" aria-label={tr("Resize work summary")} aria-orientation="horizontal" aria-valuemin={64} aria-valuemax={224} aria-valuenow={value.height} tabIndex={0} title={tr("Drag to resize the summary, or use the up and down arrow keys")} onPointerDown={e => { drag.current = { y: e.clientY, height: value.height }; e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }} onPointerMove={e => { if (drag.current)
        save({ ...value, height: Math.max(64, Math.min(224, drag.current.height + e.clientY - drag.current.y)) }); }} onPointerUp={e => { drag.current = null; e.currentTarget.releasePointerCapture(e.pointerId); }} onPointerCancel={() => { drag.current = null; }} onKeyDown={e => { if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        save({ ...value, height: e.key === 'Home' ? 64 : e.key === 'End' ? 224 : Math.max(64, Math.min(224, value.height + (e.key === 'ArrowUp' ? -8 : 8))) });
    } }}><span /></div>}</div>;
}

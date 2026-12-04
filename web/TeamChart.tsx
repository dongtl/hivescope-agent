import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Boxes, CheckCheck, Crown, FileText, GitBranch, Layers3, ListTree, Network, ShieldCheck, } from 'lucide-react';
import { Colony } from './Colony';
import type { Entry } from './model';
import { groupStatus, teamTree, type Scene, type MapNode } from './scene';
const watchNarrow = (cb: () => void) => {
    const q = matchMedia('(max-width: 700px)');
    q.addEventListener('change', cb);
    return () => q.removeEventListener('change', cb);
};
const isNarrow = () => matchMedia('(max-width: 700px)').matches;
export const teamIcon = (id: string) => (id === 'hive' ? Crown : Layers3);
export type TeamMoment = {
    teamId: string;
    label: string;
    tone: 'loss' | 'handoff';
};
function MapView({ tree, onSelect, selected, moment, }: {
    tree: ReturnType<typeof teamTree>;
    onSelect: (id: string) => void;
    selected?: string;
    moment?: TeamMoment;
}) {
    useLocale();
    const uid = useId().replace(/:/g, '');
    const { nodes, byId, width, height, nodeWidth, levels } = tree;
    const nodeHeight = 42;
    function choose(n: MapNode) {
        onSelect(n.id);
    }
    return (<div className={'map-scroll' + (height > 350 || levels > 3 ? ' large-map' : '')} tabIndex={0} aria-label={tr("Team hierarchy; scroll horizontally")}>
      <svg className="org-graph" style={height > 350 || levels > 3
            ? {
                minWidth: width * 0.88,
                minHeight: height * 0.88,
                maxHeight: 'none',
            }
            : undefined} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" role="group" aria-label={tr("Interactive team graph")}>
        <defs>
          <pattern id={uid + 'dots'} width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r=".75" fill="#657c8d" opacity=".44"/>
          </pattern>
        </defs>
        <rect width={width} height={height} fill={`url(#${uid}dots)`}/>
        {Array.from({ length: levels }, (_, i) => {
            const x = nodes.find((n) => n.depth === i)?.x ?? 0;
            return (<g key={i}>
              <text x={x + 1} y="17" className="column-title">
                {[tr("Coordinator"), tr("Working team"), tr("Execution group")][i] || tr("Level {0}", [i + 1])}
              </text>
              {i > 0 && (<line x1={x - 14} y1="26" x2={x - 14} y2={height - 4} className="grid-guideline"/>)}
            </g>);
        })}
        {nodes.map((n) => {
            const parent = n.parentId ? byId.get(n.parentId) : null;
            if (!parent)
                return null;
            const x1 = parent.x + nodeWidth, y1 = parent.y + nodeHeight / 2, x2 = n.x, y2 = n.y + nodeHeight / 2;
            const mid = (x1 + x2) / 2;
            const status = moment?.teamId === n.id ? moment.tone : groupStatus(n).tone;
            return (<g key={n.id} className={'edge edge-' + status + (selected === n.id ? ' chosen' : '')}>
              <path d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}/>
              <circle cx={x2} cy={y2} r="2.3"/>
            </g>);
        })}
        {nodes.map((n) => {
            const Icon = teamIcon(n.id), state = groupStatus(n), title = n.name, highlight = moment?.teamId === n.id ? moment : undefined;
            return (<g key={n.id} className={'graph-node gn-' +
                    (highlight?.tone || state.tone) +
                    (n.id === 'hive' ? ' queen' : '') +
                    (selected === n.id ? ' selected' : '')} transform={`translate(${n.x},${n.y})`} role="button" tabIndex={0} aria-label={title + '，' + (highlight?.label || state.text)} onClick={() => choose(n)} onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        choose(n);
                    }
                }}>
              <title>{title + ' · ' + (highlight?.label || state.text)}</title>
              <rect className="node-outline" width={nodeWidth} height={nodeHeight} rx="8"/>
              <rect className="node-glyph" x="8" y="9" width="24" height="24" rx="6"/>
              <svg x="12" y="13" width="16" height="16" viewBox="0 0 24 24">
                <Icon size={24} strokeWidth={1.7}/>
              </svg>
              <text className="node-title" x="39" y="17">
                {Array.from(title).length > 8
                    ? Array.from(title).slice(0, 7).join('') + '…'
                    : title}
              </text>
              <text className="node-sub" x="39" y="32">
                {highlight?.label || state.text}
              </text>
              <circle className="node-lamp" cx={nodeWidth - 9} cy="10" r="2.6"/>
            </g>);
        })}
      </svg>
    </div>);
}
export function TeamChart({ scene, onSelect, selected, moment, event, moving = true, }: {
    scene: Scene;
    onSelect: (id: string) => void;
    selected?: string;
    moment?: TeamMoment;
    event?: Entry;
    moving?: boolean;
}) {
    useLocale();
    const narrow = useSyncExternalStore(watchNarrow, isNarrow, () => false);
    const [choice, setChoice] = useState<'swarm' | 'map' | 'list' | null>(null);
    const mode = choice || (narrow ? 'list' : 'swarm');
    const tree = useMemo(() => teamTree(scene), [scene, getLocale()]);
    const teams = tree.nodes.filter((n) => n.id !== 'hive').length;
    return (<section className="topology" id="team-map">
      <header className="map-header">
        <div className="section-title">
          <span className="map-mark">
            <Network size={18}/>
          </span>
          <h2>{tr("Team collaboration graph")}</h2>
        </div>
        <div className="map-tabs" aria-label={tr("Team graph display")}>
          <button aria-pressed={mode === 'swarm'} onClick={() => setChoice('swarm')}>
            <Boxes size={13}/>{tr("Swarm scene")}</button>
          <button aria-pressed={mode === 'map'} onClick={() => setChoice('map')}>
            <Network size={13}/>{tr("Organization")}</button>
          <button aria-pressed={mode === 'list'} onClick={() => setChoice('list')}>
            <ListTree size={14}/>{tr("Hierarchy list")}</button>
        </div>
      </header>
      {mode === 'swarm' ? (<Colony scene={scene} onSelect={onSelect} selected={selected} moment={moment} event={event} moving={moving}/>) : mode === 'map' ? (<MapView tree={tree} selected={selected} onSelect={onSelect} moment={moment}/>) : (<div className="org-list">
          {tree.nodes.map((n) => {
                const Icon = teamIcon(n.id), state = groupStatus(n), highlight = moment?.teamId === n.id ? moment : undefined;
                return (<button key={n.id} onClick={() => onSelect(n.id)} className={'org-list-row gn-' +
                        (highlight?.tone || state.tone) +
                        (selected === n.id ? ' selected' : '')} style={{ paddingInlineStart: 14 + Math.min(n.depth, 6) * 18 }}>
                <Icon size={15}/>
                <strong>{n.name}</strong>
                <small>{highlight?.label || state.text}</small>
              </button>);
            })}
        </div>)}
      <footer className="map-footer">
        <div className="map-legend">
          <span>
            <i className="lamp online"/>{tr("Online")}</span>
          <span>
            <i className="lamp blocked"/>{tr("Blocked / waiting")}</span>
          <span>
            <CheckCheck size={12}/>{tr("Finished")}</span>
          {moment?.tone === 'loss' && (<span>
              <i className="lamp lost"/>{tr("Exits this run")}</span>)}
          {tree.nodes.some((n) => n.failed > 0) && (<span>
              <i className="lamp lost"/>{tr("Failed")}</span>)}
        </div>
        <span>
          <Boxes size={13}/>
          {teams}{tr(" teams \u00B7")}{tree.levels}{tr(" levels")}</span>
      </footer>
    </section>);
}

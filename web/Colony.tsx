import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, } from 'react';
import { Crown, Hexagon, Pause, Play, Radio, X } from 'lucide-react';
import { eventName, states, type Entry } from './model';
import { groupStatus, teamTree, type Scene } from './scene';
import type { TeamMoment } from './TeamChart';
type XY = {
    x: number;
    y: number;
};
const tau = 2 * Math.PI;
const subscribe = (cb: () => void) => {
    const q = matchMedia('(prefers-reduced-motion: reduce)');
    q.addEventListener('change', cb);
    return () => q.removeEventListener('change', cb);
};
export const useReducedMotion = () => useSyncExternalStore(subscribe, () => matchMedia('(prefers-reduced-motion: reduce)').matches, () => true);
const hex = (r: number) => Array.from({ length: 6 }, (_, i) => {
    const a = ((i + 0.5) * tau) / 6;
    return Math.cos(a) * r + ',' + Math.sin(a) * r;
}).join(' ');
function positions(tree: ReturnType<typeof teamTree>) {
    const weights = new Map<string, number>();
    for (const t of [...tree.nodes].reverse())
        weights.set(t.id, Math.max(1, t.children.reduce((n, id) => n + (weights.get(id) || 1), 0)));
    const root = tree.nodes.find((g) => !g.parentId);
    const leaves = root ? weights.get(root.id) || 1 : 1;
    const width = Math.max(720, leaves * 88, tree.levels * 142), height = Math.max(365, leaves * 49, tree.levels * 105), cx = width / 2, cy = height / 2 - 8;
    const coords = new Map<string, XY>();
    if (!root)
        return { coords, width, height };
    function place(id: string, start: number, arc: number, depth: number) {
        const n = tree.byId.get(id)!;
        const theta = start + arc / 2;
        const level = depth === 0
            ? 0
            : n.children.length
                ? depth / Math.max(1, tree.levels - 1)
                : 1;
        coords.set(id, {
            x: cx + Math.cos(theta) * (cx - 90) * level,
            y: cy + Math.sin(theta) * (cy - 53) * level,
        });
        let angle = start;
        for (const child of n.children) {
            const share = (arc * weights.get(child)!) / weights.get(id)!;
            place(child, angle, share, depth + 1);
            angle += share;
        }
    }
    place(root.id, root.children.length === 1 ? -Math.PI : -Math.PI * 0.78, tau, 0);
    return { coords, width, height };
}
const curve = (a: XY, b: XY) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    return ('M ' +
        a.x +
        ' ' +
        a.y +
        ' Q ' +
        ((a.x + b.x) / 2 - dy * 0.11) +
        ' ' +
        ((a.y + b.y) / 2 + dx * 0.11) +
        ' ' +
        b.x +
        ' ' +
        b.y);
};
function BeeGlyph({ lost = false }: {
    lost?: boolean;
}) {
    useLocale();
    return (<g>
      <ellipse cx="-1.7" cy="-3.6" rx="3.2" ry="1.9" fill={lost ? '#be9d94' : '#abd4d2'} transform="rotate(-22)"/>
      <ellipse cx="-1.7" cy="3.6" rx="3.2" ry="1.9" fill={lost ? '#be9d94' : '#abd4d2'} transform="rotate(22)"/>
      <ellipse rx="4.8" ry="2.55" fill={lost ? '#d78d7c' : '#f7c775'}/>
      <path d="M -1 -2.1 v4.2 M 1.3 -2 v4" stroke="#594b38" strokeWidth="1.2"/>
      <circle cx="4.5" r="1.65" fill="#273944"/>
    </g>);
}
export function Colony({ scene, onSelect, selected, moment, event, moving = true, }: {
    scene: Scene;
    onSelect: (id: string) => void;
    selected?: string;
    moment?: TeamMoment;
    event?: Entry;
    moving?: boolean;
}) {
    useLocale();
    const fullTree = useMemo(() => teamTree(scene), [scene, getLocale()]);
    const [focus, setFocus] = useState('hive'), [page, setPage] = useState(0);
    const root = fullTree.byId.get(focus) || fullTree.nodes.find((n) => !n.parentId);
    const clustered = fullTree.nodes.length > 24;
    const pageCount = Math.max(1, Math.ceil((root?.children.length || 0) / 8));
    const currentPage = Math.min(page, pageCount - 1);
    useEffect(() => setPage(0), [focus]);
    const tree = useMemo(() => {
        if (!clustered || !root)
            return fullTree;
        const ids = new Set([
            root.id,
            ...root.children.slice(currentPage * 8, currentPage * 8 + 8),
        ]);
        const nodes = fullTree.nodes
            .filter((n) => ids.has(n.id))
            .map((n) => ({
            ...n,
            parentId: n.id === root.id ? null : root.id,
            children: n.children.filter((id) => ids.has(id)),
        }));
        return {
            ...fullTree,
            nodes,
            byId: new Map(nodes.map((n) => [n.id, n])),
            levels: root.children.length ? 2 : 1,
        };
    }, [fullTree, clustered, root, currentPage, getLocale()]);
    const signature = tree.nodes.map((n) => n.id + '~' + n.parentId).join('|');
    const layout = useMemo(() => positions(tree), [signature, getLocale()]);
    const { width, height, coords } = layout;
    const svg = useRef<SVGSVGElement>(null), current = useRef(new Map<string, XY>()), uid = useId().replace(/[^a-zA-Z0-9]/g, '');
    const reduced = useReducedMotion(), [mute, setMute] = useState(false), [picked, setPicked] = useState('');
    const motion = moving && !mute && !reduced;
    useLayoutEffect(() => {
        if (!svg.current)
            return;
        const nodes = Array.from(svg.current.querySelectorAll<SVGGElement>('[data-place]'));
        const edges = Array.from(svg.current.querySelectorAll<SVGPathElement>('[data-origin]'));
        const prev = new Map(current.current);
        let frame = 0;
        const start = performance.now();
        const animate = !reduced && !mute && prev.size > 0;
        function draw(now: number) {
            const phase = animate ? Math.min(1, (now - start) / 400) : 1, k = 1 - (1 - phase) ** 3;
            const next = new Map<string, XY>();
            for (const n of tree.nodes) {
                const dest = coords.get(n.id)!;
                const src = prev.get(n.id) || (n.parentId && prev.get(n.parentId)) || dest;
                next.set(n.id, {
                    x: src.x + (dest.x - src.x) * k,
                    y: src.y + (dest.y - src.y) * k,
                });
            }
            for (const el of nodes) {
                const p = next.get(el.dataset.place!);
                if (p)
                    el.setAttribute('transform', 'translate(' + p.x + ' ' + p.y + ')');
            }
            for (const el of edges) {
                const a = next.get(el.dataset.origin!), b = next.get(el.dataset.dest!);
                if (a && b)
                    el.setAttribute('d', curve(a, b));
            }
            current.current = next;
            if (phase < 1)
                frame = requestAnimationFrame(draw);
        }
        draw(start);
        return () => cancelAnimationFrame(frame);
    }, [layout, reduced, mute]);
    const member = scene.bees.find((b) => b.id === picked);
    useEffect(() => {
        if (!member)
            setPicked('');
    }, [member, picked]);
    const scoped = useMemo(() => {
        const groups = new Map<string, Scene['bees']>();
        for (const b of scene.bees) {
            let teamId: string | null = b.teamId;
            while (teamId && !tree.byId.has(teamId))
                teamId = fullTree.byId.get(teamId)?.parentId || null;
            if (!teamId)
                continue;
            const list = groups.get(teamId) || [];
            list.push(b);
            groups.set(teamId, list);
        }
        return groups;
    }, [scene.bees, tree, fullTree, getLocale()]);
    function displayTeam(id: string) {
        let current: string | null = id;
        while (current && !tree.byId.has(current))
            current = fullTree.byId.get(current)?.parentId || null;
        return current;
    }
    const eventTeam = displayTeam(event?.teamId || 'hive') || 'hive';
    const eventNode = tree.byId.get(eventTeam);
    const from = typeof event?.data.fromTeamId === 'string'
        ? displayTeam(event.data.fromTeamId) || 'hive'
        : eventNode?.parentId || 'hive';
    const fromPos = coords.get(from), toPos = coords.get(eventTeam);
    const dispatch = event?.kind === 'task.started' || event?.kind === 'task.reassigned';
    const outbound = event?.kind === 'task.delivered' || event?.kind === 'fact.published';
    const a = dispatch ? coords.get('hive') : outbound ? toPos : fromPos, b = outbound ? coords.get('hive') : toPos;
    const transfer = dispatch ||
        outbound ||
        event?.kind === 'team.created' ||
        (event?.kind === 'chat.message' &&
            typeof event.data.fromTeamId === 'string');
    const flight = transfer && a && b && (a.x !== b.x || a.y !== b.y) ? curve(a, b) : null;
    const flowing = !!event && motion;
    return (<div className={'colony ' + (motion ? 'moves' : 'still')}>
      {clustered && (<div className="colony-scope">
          <label>{tr("Scope")}{' '}
            <select aria-label={tr("Choose team scope")} value={root?.id || 'hive'} onChange={(e) => setFocus(e.target.value)}>
              {fullTree.nodes
                .filter((n) => n.children.length)
                .map((n) => (<option key={n.id} value={n.id}>
                    {n.id === 'hive' ? tr("Entire swarm") : n.name} · {n.children.length}{' '}{tr(" child teams")}</option>))}
            </select>
          </label>
          <div>
            <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} aria-label={tr("Previous teams")}>
              ‹
            </button>
            <span>
              {currentPage + 1} / {pageCount}
            </span>
            <button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)} aria-label={tr("Next teams")}>
              ›
            </button>
          </div>
        </div>)}
      <div className="colony-scroll">
        <svg ref={svg} className="colony-svg" viewBox={'0 0 ' + width + ' ' + height} role="group" aria-label={tr("Swarm members and live communication")} style={width > 830 || height > 420
            ? { minWidth: width * 0.78, height: height * 0.78 }
            : undefined}>
          <defs>
            <pattern id={uid + 'grid'} width="25.98" height="45" patternUnits="userSpaceOnUse">
              <path d="M13 0L26 7.5V22.5L13 30L0 22.5V7.5Z M0 22.5L-13 30V45 M26 22.5L39 30V45 M13 30V45" fill="none" stroke="#7898a6" strokeWidth=".6" opacity=".16"/>
            </pattern>
            <radialGradient id={uid + 'halo'}>
              <stop offset="0" stopColor="#8ebaae" stopOpacity=".16"/>
              <stop offset="1" stopColor="#72aea6" stopOpacity="0"/>
            </radialGradient>
            <radialGradient id={uid + 'queen'}>
              <stop offset="0" stopColor="#a78a4b" stopOpacity=".32"/>
              <stop offset="1" stopColor="#d9ae5e" stopOpacity="0"/>
            </radialGradient>
          </defs>
          <rect width={width} height={height} fill={'url(#' + uid + 'grid)'}/>
          <ellipse cx={width / 2} cy={height / 2 - 8} rx={width * 0.35} ry={height * 0.41} fill="none" stroke="#587887" strokeOpacity=".25" strokeDasharray="2 8"/>
          <ellipse cx={width / 2} cy={height / 2 - 8} rx={width * 0.22} ry={height * 0.26} fill="none" stroke="#587887" strokeOpacity=".19"/>
          {tree.nodes
            .filter((n) => n.parentId)
            .map((n) => (<path key={n.id} className={'colony-edge edge-' + groupStatus(n).tone} data-origin={n.parentId} data-dest={n.id}/>))}
          {event && flight && (<g key={'flight' + event.seq} className={'flight ' + (event.kind === 'chat.message' ? 'chat-flight' : '')}>
              <path d={flight} className="flight-route"/>
              {flowing && (<circle r="3.9">
                  <animateMotion path={flight} dur=".8s" repeatCount="1" fill="freeze"/>
                </circle>)}
            </g>)}
          {tree.nodes.map((n) => {
            const g = groupStatus(fullTree.byId.get(n.id) || n), h = moment?.teamId === n.id ? moment : undefined;
            const queen = n.id === 'hive';
            const members = scoped.get(n.id) || [], show = [...members]
                .sort((a, b) => Number(a.status === 'retired') -
                Number(b.status === 'retired'))
                .slice(0, 8);
            const txt = h?.label || g.text, tone = h?.tone || g.tone;
            return (<g key={n.id} data-place={n.id} className={'nest tone-n-' +
                    tone +
                    (queen ? ' nest-queen' : '') +
                    (selected === n.id ? ' nest-selected' : '')}>
                <ellipse rx={queen ? 65 : 48} ry={queen ? 49 : 36} fill={'url(#' + uid + (queen ? 'queen' : 'halo') + ')'}/>
                <g className={'graph-node colony-node gn-' + tone} role="button" tabIndex={0} aria-label={n.name + '，' + txt} onClick={() => onSelect(n.id)} onDoubleClick={() => {
                    if (fullTree.byId.get(n.id)?.children.length)
                        setFocus(n.id);
                }} onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(n.id);
                    }
                }}>
                  <title>{n.name + ' · ' + txt}</title>
                  <circle className="hit-nest" r={queen ? 27 : 22}/>
                  <polygon className="nest-rim" points={hex(queen ? 27 : 22)}/>
                  <polygon className="nest-core" points={hex(queen ? 21 : 16)}/>
                  {queen ? (<Crown x="-10" y="-10" width="20" height="20"/>) : (<Hexagon x="-7" y="-7" width="14" height="14"/>)}
                  <rect className="nest-tag" x="-68" y="26" width="136" height="35" rx="7"/>
                  <text y="40" textAnchor="middle" className="nest-name">
                    {Array.from(n.name).length > 10
                    ? Array.from(n.name).slice(0, 9).join('') + '…'
                    : n.name}
                  </text>
                  <text y="53" textAnchor="middle" className="nest-status">
                    {txt}
                  </text>
                </g>
                {show.map((b, i) => {
                    const angle = -Math.PI * 0.93 +
                        (show.length === 1
                            ? 0.7
                            : i / Math.max(1, show.length - 1)) *
                            Math.PI *
                            0.98;
                    const x = Math.cos(angle) * (queen ? 37 : 33), y = Math.sin(angle) * 32 - 2;
                    return (<g key={b.id} transform={'translate(' + x + ' ' + y + ')'} className={'swarm-bee ' + b.status} role="button" tabIndex={0} aria-label={b.id + ' ' + states[b.status]} onClick={() => setPicked(b.id)} onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setPicked(b.id);
                            }
                        }}>
                      <title>{b.id + ' · ' + states[b.status]}</title>
                      <circle r="8" fill="transparent"/>
                      <g className={'bee-drift' +
                            (b.status === 'online' && b.taskId ? ' on-task' : '')} style={{
                            animationDelay: i * -0.4 + 's',
                            '--dx': Math.round(Math.cos(angle) * 19) + 'px',
                            '--dy': Math.round(Math.sin(angle) * 14 - 3) + 'px',
                        } as React.CSSProperties}>
                        <g transform="scale(1.34)">
                          <BeeGlyph lost={b.status === 'lost'}/>
                        </g>
                        {b.status === 'lost' && (<path d="M-3 -4l6 8m0 -8l-6 8" stroke="#ee9a89" strokeWidth="1.3"/>)}
                      </g>
                    </g>);
                })}
                {members.length > 8 && (<text className="overflow-bees" x="35" y="-20">
                    +{members.length - 8}
                  </text>)}
              </g>);
        })}
        </svg>
      </div>
      <div className="colony-strip">
        {member ? (<>
            <b>{member.id}</b>
            <span>
              {tree.byId.get(member.teamId)?.name} · {states[member.status]}
              {member.taskId
                ? ' · ' +
                    (scene.tasks.find((t) => t.id === member.taskId)?.name ||
                        member.taskId)
                : ''}
            </span>
            <button onClick={() => setPicked('')} aria-label={tr("Close member status")}>
              <X size={13}/>
            </button>
          </>) : (<>
            <Radio size={13}/>
            <b>{event ? eventName(event) : tr("Swarm status")}</b>
            <span>
              {event?.data.fromTeamId &&
                typeof event.data.fromTeamId === 'string'
                ? (tree.byId.get(event.data.fromTeamId)?.name ||
                    event.data.fromTeamId) +
                    ' → ' +
                    (tree.byId.get(eventTeam)?.name || eventTeam) +
                    ' · '
                : ''}
              {event?.message || tr("Waiting for members")}
            </span>
          </>)}
        <button className="motion-toggle" aria-pressed={!mute && !reduced} disabled={reduced} onClick={() => setMute((v) => !v)}>
          {mute || reduced ? <Play size={12}/> : <Pause size={12}/>}{tr("Motion")}</button>
      </div>
    </div>);
}

import type { Layout, MapNode, MapView, Point } from './layout.ts';
import type { ReplayIndex } from './replay-index.ts';

/** DFS intervals distinguish an outside counterparty from an unrevealed part of the same branch. */
export function orbitForest(layout: Layout) {
  const size = layout.nodes.length, children = Array.from({ length: size }, () => [] as number[]);
  const start = new Uint32Array(size), end = new Uint32Array(size), stack: number[] = [];
  for (const n of layout.nodes) {
    if (n.orbitParent < 0) stack.push(n.index);
    else children[n.orbitParent].push(n.index);
  }
  for (const family of children) if (family.length > 1) family.sort((a, b) =>
    (layout.nodes[a].data.orbitSlot ?? a) - (layout.nodes[b].data.orbitSlot ?? b) || a - b);
  let clock = 0;
  while (stack.length) {
    const i = stack.pop()!;
    if (i < 0) { end[~i] = clock; continue; }
    start[i] = clock++;
    stack.push(~i);
    for (const child of children[i]) stack.push(child);
  }
  return { children, start, end };
}
export type OrbitForest = ReturnType<typeof orbitForest>;

// A shallow disc leaves glyphs separately selectable in the initial camera. The outer rings
// retain every observed outside endpoint without letting a large fan collapse the central disc.
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
function childPoint(i: number): Point {
  const a = i * goldenAngle, r = 30 * Math.sqrt(i + 1);
  return { x: r * Math.cos(a), y: r * Math.sin(a), z: 8 * Math.sin(a * 2) };
}
function contextPoint(i: number, count: number, inner: number): Point {
  const capacity = Math.max(12, Math.floor(2 * Math.PI * inner / 22));
  const rings = Math.ceil(count / capacity), ring = Math.floor(i / capacity);
  const size = Math.min(capacity, count - ring * capacity);
  const a = (i % capacity + ring * 0.41) * Math.PI * 2 / size - Math.PI / 2;
  const r = inner * (1 + (rings < 2 ? 0 : 0.4 * ring / (rings - 1)));
  return { x: r * Math.cos(a), y: r * Math.sin(a), z: -16 - 4 * ring / rings };
}
export interface BranchScene {
  base: Layout;
  layout: Layout;
  view: MapView;
  children: number[];
  total: number;
  outside: number;
  timeline?: ReplayIndex;
  childRanks?: Uint32Array;
  outsideRanks?: Uint32Array;
}
export function branchScene(base: Layout, view: MapView, forest: OrbitForest, visible: Set<number>,
  pivot: number, limit: number, timeline?: ReplayIndex, previous?: BranchScene): BranchScene {
  const candidates = forest.children[pivot].filter(i => visible.has(i) && (!timeline || timeline.nodeBorn[i]));
  if (timeline) candidates.sort((a, b) => timeline.nodeBorn[a] - timeline.nodeBorn[b]);
  const children = candidates.slice(0, limit), foreground = new Set([pivot, ...children]);
  const external = new Set<number>(), firstContact = new Map<number, number>();
  const outside = (i: number) => forest.start[i] < forest.start[pivot] || forest.start[i] >= forest.end[pivot];
  const links = view.links.filter(link => {
    const a = foreground.has(link.a), b = foreground.has(link.b);
    if (!a && !b) return false;
    const rank = timeline && link.replayIndex !== undefined ? timeline.edgeBorn[link.replayIndex] : 0;
    if (timeline && !rank) return false;
    if (a && b) return true;
    const other = a ? link.b : link.a;
    if (!visible.has(other) || !outside(other)) return false;
    external.add(other);
    if (timeline) firstContact.set(other, Math.min(firstContact.get(other) ?? Infinity, rank));
    return true;
  });
  const rim = [...external].sort((a, b) => a - b), order = [pivot, ...children, ...rim];
  const same = previous?.base === base && previous.layout.root === pivot && previous.children.length === children.length &&
    previous.layout.discoveryOrder.length === order.length && order.every((n, i) => previous.layout.discoveryOrder[i] === n);
  let shape: Layout;
  if (same && links.length === previous.layout.links.length && links.every((l, i) => l.data === previous.layout.links[i].data)) {
    shape = previous.layout;
  } else {
    const nodes = base.nodes.slice(), inner = Math.max(58, 30 * Math.sqrt(children.length) + 35);
    const place = (id: number, p: Point, role: MapNode['orbitRole']) => {
      nodes[id] = { ...base.nodes[id], point: p, orbit: p, shellRadius: undefined, orbitRole: role };
    };
    place(pivot, { x: 0, y: 0, z: 0 }, 'foreground');
    children.forEach((n, i) => place(n, childPoint(i), 'foreground'));
    rim.forEach((n, i) => place(n, contextPoint(i, rim.length, inner), 'counterparty'));
    const extent = order.reduce((r, i) => Math.max(r, Math.hypot(nodes[i].point.x, nodes[i].point.y, nodes[i].point.z)), 90);
    shape = { ...base, branchId: nodes[pivot].data.id, root: pivot, nodes, links, spatial: undefined, anchors: undefined,
      discoveryOrder: order, orbitExtent: extent, extentX: extent, extentY: extent };
  }
  const members = shape.discoveryOrder.map(i => shape.nodes[i]);
  let localTime: ReplayIndex | undefined;
  if (timeline) {
    const nodeBorn = new Uint32Array(timeline.nodeBorn.length);
    for (const i of foreground) nodeBorn[i] = timeline.nodeBorn[i];
    for (const [i, rank] of firstContact) nodeBorn[i] = Math.max(rank, timeline.nodeBorn[i]);
    localTime = { ...timeline, nodeBorn,
      nodeRanks: Uint32Array.from(order.map(i => nodeBorn[i]).filter(Boolean)).sort(),
      edgeRanks: Uint32Array.from(links, l => timeline.edgeBorn[l.replayIndex!]).sort() };
  }
  let flowStats = view.flowStats, available = links.length, flowMatches = view.flowMatches;
  if (flowStats) {
    const pairs = links.filter(l => l.flow && !l.flow.pair.observedSide);
    const measured = pairs.filter(l => !l.flow!.unmeasured);
    available = pairs.length;
    flowMatches = measured.filter(l => !l.flow!.muted).length;
    flowStats = { ...flowStats, measured: measured.length, drawnMatches: flowMatches,
      playable: pairs.filter(l => l.flow!.replayable).length,
      isolated: members.filter(n => view.walletNodes?.[n.index] && !view.periodNodes?.[n.index]).length };
  }
  return { base, layout: shape, view: { ...view, nodes: members, links, available, flowMatches, flowStats,
    outsideRoot: 0, components: undefined, canSimplify: false }, timeline: localTime,
    childRanks: localTime && Uint32Array.from(candidates, i => timeline!.nodeBorn[i]),
    outsideRanks: localTime && Uint32Array.from(rim, i => localTime.nodeBorn[i]).sort(),
    children, total: candidates.length, outside: rim.length };
}

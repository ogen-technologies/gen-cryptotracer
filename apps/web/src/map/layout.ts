import { arrangeProject, settleProject, type Places } from './project-placement.ts';
import { showsLink, type LinkFamily } from './link-family.ts';
import { indexCandidates } from './node-visibility.ts';
import type { FlowPair } from '../../../../packages/core/flows.ts';
import { overviewLinkBudget } from '../../../../packages/core/map-view.ts';
import { placeOrbit } from './orbit.ts';
import {
  allChains,
  short,
  type Chain,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Kind,
} from '../../../../packages/core/model.ts';

export const colors: Record<Kind | 'context' | 'root', string> = {
  transfer: '#32f1ff',
  call: '#bdff55',
  approval: '#ff52ce',
  bridge: '#ff953e',
  operation: '#aa8aff',
  context: '#9aa9bd',
  root: '#fff7dd',
};
export const glyphNames = ['Adresse', 'Contrat', 'Transaction', 'Script', 'Groupe'] as const;
export const networks: Record<Chain, string> = {
  eth: '#a5a8ff',
  sol: '#ff6bd9',
  bsc: '#ffe25a',
  btc: '#ffab42',
  tron: '#ff6577',
  etc: '#61ffa1',
};
export interface Point {
  x: number;
  y: number;
  z: number;
}
export interface MapNode {
  firstActivity?: number;
  data: GraphNode;
  point: Point;
  orbit: Point;
  shellRadius?: number;
  orbitParent: number;
  orbitRadius: number;
  orbitRole?: 'foreground' | 'counterparty';
  parent: number;
  level: number;
  side: number;
  glyph: number;
  color: string;
  radius: number;
  neighbors: number;
  index: number;
}
export interface Link {
  /** Structural component of the drawing order, independent of the camera and filters. */
  priority?: number;
  data: GraphEdge;
  a: number;
  b: number;
  lane: number;
  flow?: { pair: FlowPair; width: number; arrows: number; label: string; muted?: boolean; unmeasured?: boolean;
    replayable?: boolean; familyMask?: number; band?: number; kindMask?: number };
  replayIndex?: number;
  tree: boolean;
  groupParent?: boolean;
  color: string;
}
export function structuralPriority(link: Link) {
  return (link.groupParent ? 24 : link.tree ? 16 : link.a === link.b ? 8 : 0) +
    (link.data.count ? 4 : 0) + (link.data.kind === 'transfer' ? 2 : 0);
}
export interface Layout {
  timeAxis?: import('./chronological-plan.ts').TimeAxis;
  anchors?: Graph['anchors'];
  spatial?: [import('./visibility.ts').SceneIndex, import('./visibility.ts').SceneIndex];
  nodes: MapNode[];
  links: Link[];
  index: Map<string, number>;
  root: number;
  discoveryOrder: number[];
  levelWidth: number;
  orbital?: boolean;
  branchId?: string;
  orbitExtent: number;
  extentX: number;
  extentY: number;
  aspect: number;
}
const glyphs = { address: 0, contract: 1, transaction: 2, script: 3 };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pair = (a: number, b: number) => Math.min(a, b) + ':' + Math.max(a, b);

/** Place actual discovery trees first. Aggregates and older graphs use their observed adjacency. */
export function layoutGraph(graph: Graph, rootId: string, previous?: Places, freshPlan = false): Layout {
  const layout=layoutTree(graph,rootId);
  if(graph.anchors?.length) {
    layout.anchors=graph.anchors;
    arrangeProject(graph,layout,layoutTree);
    settleProject(layout,previous,freshPlan);
  }
  return layout;
}
function layoutTree(graph: Graph, rootId: string, withOrbit?: boolean): Layout {
  const sorted = [...graph.nodes].sort(
    (a, b) =>
      a.depth - b.depth ||
      compare(a.chain, b.chain) ||
      glyphs[a.type] - glyphs[b.type] ||
      compare(a.id, b.id),
  );
  const index = new Map(sorted.map((n, i) => [n.id, i])),
    root = index.get(rootId) ?? graph.anchors?.map(anchor => index.get(anchor.node)).find(i => i !== undefined) ?? 0;
  const nodes: MapNode[] = sorted.map((data, i) => ({
    data,
    index: i,
    parent: -1,
    orbitParent: -1,
    orbitRadius: 0,
    level: 0,
    side: 0,
    point: { x: 0, y: 0, z: 0 },
    orbit: { x: 0, y: 0, z: 0 },
    glyph: data.count ? 4 : glyphs[data.type],
    color: networks[data.chain],
    radius: i === root ? 8 : data.count ? 7 : 5,
    neighbors: 0,
  }));
  const links: Link[] = [],
    pairs = new Map<string, Link[]>(),
    adjacent = nodes.map(() => new Set<number>());
  for (const e of graph.edges) {
    const a = index.get(e.from),
      b = index.get(e.to);
    if (a === undefined || b === undefined) continue;
    const key = pair(a, b),
      group = pairs.get(key) ?? [];
    const link = { data: e, a, b, lane: 0, tree: false, color: colors[e.count ? e.kind : 'context'] };
    group.push(link);
    pairs.set(key, group);
    links.push(link);
    adjacent[a].add(b);
    adjacent[b].add(a);
  }
  for (const group of pairs.values()) {
    group.sort(
      (a, b) =>
        Number(!a.data.count) - Number(!b.data.count) ||
        b.data.count - a.data.count ||
        compare(a.data.kind, b.data.kind) ||
        a.a - b.a ||
        compare(a.data.id, b.data.id),
    );
    group.forEach((l, i) => {
      l.lane = l.a === l.b ? i : (i - (group.length - 1) / 2) * (l.a < l.b ? 1 : -1);
    });
  }
  for (const n of nodes) n.neighbors = adjacent[n.index].size;
  if (!nodes.length)
    return {
      nodes,
      links,
      index,
      root,
      discoveryOrder: [],
      levelWidth: 122,
      orbitExtent: 90,
      extentX: 120,
      extentY: 100,
      aspect: 1.2,
    };
  const planned = nodes.map(() => [] as number[]),
    preferred = new Int32Array(nodes.length).fill(-1),
    children = nodes.map(() => [] as number[]);
  for (const n of nodes) {
    const parent = index.get(n.data.parent ?? '');
    if (parent !== undefined && parent !== n.index && pairs.has(pair(parent, n.index))) {
      preferred[n.index] = parent;
      planned[parent].push(n.index);
    }
  }
  const seen = new Set<number>([root]),
    order = [root],
    bands = [[] as number[], [] as number[], [] as number[]];
  nodes[root].color = colors.root;
  function attach(id: number, parent: number) {
    if (seen.has(id)) return;
    const n = nodes[id],
      p = nodes[parent],
      group = pairs.get(pair(id, parent))!;
    const stored = n.data.parent === p.data.id ? n.data.discovery : undefined;
    const edge =
      (n.data.via && group.find((l) => l.data.id === n.data.via || l.data.eventId === n.data.via)) ||
      (stored &&
        group.find(
          (l) => l.data.count && l.data.kind === stored.kind && (l.a === id) === stored.incoming,
        )) ||
      (n.data.parent === p.data.id && !n.data.via && group.find((l) => !l.data.count)) ||
      group[0];
    n.parent = parent;
    n.level = p.level + 1;
    n.side = parent === root ? (edge.data.count ? (edge.a === parent ? 1 : -1) : 0) : p.side;
    edge.tree = true;
    if (parent === root) bands[n.side + 1].push(id);
    children[parent].push(id);
    seen.add(id);
    order.push(id);
  }
  // Give stored parents the first opportunity to attach their children. A cycle after
  // aggregation can only be entered by another observed edge crossing into that cycle.
  const alternateParent = new Int32Array(nodes.length).fill(-1),
    alternatives: number[] = [];
  let cursor = 0,
    nextAlternative = 0;
  const walk = () => {
    while (cursor < order.length || nextAlternative < alternatives.length) {
      if (cursor === order.length) {
        const child = alternatives[nextAlternative++];
        attach(child, alternateParent[child]);
        continue;
      }
      const p = order[cursor++];
      for (const child of planned[p]) attach(child, p);
      for (const child of [...adjacent[p]].sort((a, b) => a - b)) {
        if (seen.has(child)) continue;
        if (preferred[child] < 0) attach(child, p);
        else if (alternateParent[child] < 0) {
          alternateParent[child] = p;
          alternatives.push(child);
        }
      }
    }
  };
  walk();
  for (const n of nodes)
    if (!seen.has(n.index)) {
      seen.add(n.index);
      order.push(n.index);
      n.level = 1;
      bands[1].push(n.index);
      walk();
    }
  // A folded bucket can represent children of multiple visible parents. Protect an
  // observed representative for every such attachment, including cross-branch ones.
  for (const n of nodes)
    for (const id of n.data.groupParents ?? []) {
      const parent = index.get(id);
      if (parent === undefined) continue;
      const group = pairs.get(pair(n.index, parent));
      if (group) (group.find((e) => e.tree) ?? group[0]).groupParent = true;
    }
  const weight = new Uint32Array(nodes.length).fill(1),
    rowOffset = new Float64Array(nodes.length),
    columnOffset = new Float64Array(nodes.length);
  let levelWidth = 122;
  // Keep families contiguous. Terminal siblings of the same network and type share a band of columns.
  function arrangeSiblings(ids: number[]) {
    ids = [...ids].sort((a, b) => Number(!!children[b].length) - Number(!!children[a].length) || a - b);
    let rows = 0;
    for (let i = 0; i < ids.length;) {
      const first = nodes[ids[i]];
      if (children[first.index].length) {
        rowOffset[first.index] = rows;
        rows += weight[first.index];
        i++;
        continue;
      }
      let end = i + 1;
      while (end < ids.length) {
        const next = nodes[ids[end]];
        if (
          children[next.index].length ||
          next.data.chain !== first.data.chain ||
          next.glyph !== first.glyph
        )
          break;
        end++;
      }
      const count = end - i,
        columns = count < 20 ? 1 : Math.min(10, Math.ceil(Math.sqrt(count / 4))),
        height = Math.ceil(count / columns);
      levelWidth = Math.max(levelWidth, columns * 40 + 80);
      for (let j = 0; j < count; j++) {
        const id = ids[i + j],
          column = Math.floor(j / height);
        rowOffset[id] = rows + (j % height);
        columnOffset[id] = column * 40;
      }
      rows += height;
      i = end;
    }
    return rows;
  }
  for (let i = order.length - 1; i > 0; i--) {
    const id = order[i];
    if (children[id].length) weight[id] = arrangeSiblings(children[id]);
  }
  const totals = bands.map(arrangeSiblings);
  const levels = nodes.reduce((max, n) => Math.max(max, n.level), 1);
  const gap = Math.max(24, Math.min(55, (levels * 102 + 95) / Math.max(1, ...totals)));
  const rootNetwork = allChains.indexOf(nodes[root].data.chain);
  const place = (ids: number[], left: number) => {
    for (const id of ids) {
      const n = nodes[id],
        start = left + rowOffset[id],
        row = (start + weight[id] / 2) * gap;
      // Generation relief stays inside its network layer, including a single-chain investigation.
      const z = (allChains.indexOf(n.data.chain) - rootNetwork) * 52 - (38 * n.level) / (n.level + 1.4);
      n.point = n.side
        ? { x: n.side * (n.level * levelWidth + columnOffset[id]), y: row, z }
        : {
            x: row,
            y:
              n.level * (levelWidth - 37) +
              columnOffset[id] +
              (totals[0] || totals[2] ? (Math.max(totals[0], totals[2]) * gap) / 2 : 0),
            z,
          };
      origins[id] = start;
    }
  };
  const origins = new Float64Array(nodes.length);
  bands.forEach((ids, i) => place(ids, -totals[i] / 2));
  for (const id of order) if (id !== root) place(children[id], origins[id]);
  // Retain a centred root and enough room for labels without enlarging a one-node graph.
  let extentX = 115,
    extentY = 75;
  let xmin = 0,
    xmax = 0,
    ymin = 0,
    ymax = 0;
  for (const n of nodes) {
    xmin = Math.min(xmin, n.point.x);
    xmax = Math.max(xmax, n.point.x);
    ymin = Math.min(ymin, n.point.y);
    ymax = Math.max(ymax, n.point.y);
    extentX = Math.max(extentX, Math.abs(n.point.x) + Math.abs(n.point.z) * 0.2);
    extentY = Math.max(extentY, Math.abs(n.point.y) + Math.abs(n.point.z) * 0.25);
  }
  const aspect = Math.max(100, xmax - xmin) / Math.max(80, ymax - ymin);
  // Multi-source projects compute separate orbital trees after assigning their nearest anchors.
  const buildOrbit = withOrbit ?? new Set(graph.anchors?.map(a => index.get(a.node)).filter(i => i !== undefined)).size < 2;
  const orbitExtent = buildOrbit ? placeOrbit(nodes, children, order, root) : 90;
  return {
    nodes,
    links,
    index,
    root,
    discoveryOrder: order,
    levelWidth,
    extentX,
    extentY,
    aspect,
    orbitExtent,
  };
}

export { overviewLinkBudget };
export function linkOpacity(link: Link, nodes: MapNode[]) {
  const degree = Math.max(1, nodes[link.a].neighbors, nodes[link.b].neighbors);
  if (link.flow)
    return link.flow.width ? Math.max(0.23, Math.min(0.77, 3.8 / Math.sqrt(degree))) : 0.25;
  if (nodes[link.a].radius >= 7 && nodes[link.b].radius >= 7) return link.tree ? 0.72 : 0.4;
  const attenuation = Math.min(1, 4 / Math.sqrt(degree));
  return link.tree ? Math.max(0.26, 0.72 * attenuation) : 0.4 * attenuation;
}
export interface MapView {
  family?: LinkFamily;
  selectedIndex?: number;
  temporal?: boolean;
  nodes: MapNode[];
  links: Link[];
  available: number;
  candidatePairs?: Uint32Array;
  near: Set<number>;
  path: Set<number>;
  canSimplify: boolean;
  outsideRoot: number;
  components?: number;
  scale?: { min: string; max: string; uniform: boolean; swatch: string };
  flowExtent?: [min: string, max: string];
  flowMatches?: number;
  flowStats?: {
    measured: number; drawnMatches: number; playable: number; isolated: number;
    domain?: [string, string]; below: boolean; above: boolean; bounds?: [string, string];
  };
  walletNodes?: Uint8Array;
  spectrumNodes?: Uint8Array;
  periodNodes?: Uint8Array;
}
export const contextColor = '#86939e';
export const contextLinkOpacity = 0.406;
export const contextNodeOpacity = 0.335;
export function linkColor(link: Link, view: MapView) {
  return view.family === 'relations' && !link.flow ? colors.context : link.color;
}
export function hasMapName(node: GraphNode) {
  const label = node.label;
  return !!label && !node.count && label !== node.value && label !== short(node.value);
}
export function mutedNode(node: MapNode, spectrumNodes?: Uint8Array) {
  return spectrumNodes?.[node.index] === 0;
}
export function orbitNodeOpacity(node: MapNode) {
  if (node.orbitRole) return node.orbitRole === 'foreground' ? 1 : 0.62;
  return node.data.depth === 0 || node.data.seed ? 1 : 0.32;
}
export function focusedNodeOpacity(node: MapNode, view: MapView) {
  if (node.orbitRole) return orbitNodeOpacity(node);
  return view.near.has(node.index) || view.path.has(node.index) ? 1 : 0.28;
}
export function onSelectedPath(link: Link, path: Set<number>) {
  return link.tree && path.has(link.a) && path.has(link.b);
}

// Keep a spanning forest of the actual candidates. A type filter can remove discovery
// edges, so a different observed edge may be essential to connect the remaining nodes.
export function linkCoverage(candidates: Link[], size: number, root: number) {
  const parent = new Int32Array(size).fill(-1);
  function component(i: number) {
    let leader = i;
    while (parent[leader] >= 0) leader = parent[leader];
    while (i !== leader) {
      const next = parent[i];
      parent[i] = leader;
      i = next;
    }
    return leader;
  }
  const required = new Set<Link>();
  let joined = 0;
  function join(link: Link) {
    let a = component(link.a),
      b = component(link.b);
    if (a === b) return;
    if (parent[a] > parent[b]) [a, b] = [b, a];
    parent[a] += parent[b];
    parent[b] = a;
    required.add(link);
    joined++;
  }
  for (const link of candidates) if (link.tree) join(link);
  for (const link of candidates) if (!link.tree) join(link);
  for (const link of candidates)
    if (link.groupParent || link.data.majorTransfer || link.data.kind === 'bridge') required.add(link);
  // A self-loop can be the only event a filter leaves for this node.
  const loopNodes = new Set<number>();
  for (const link of candidates) {
    if (link.a === link.b && parent[component(link.a)] === -1 && !loopNodes.has(link.a)) {
      required.add(link);
      loopNodes.add(link.a);
    }
  }
  return { required, joined, rooted: size ? -parent[component(root)] : 0 };
}
export function visibleGraph(
  layout: Layout,
  kind: string,
  selection: string,
  local: boolean,
  treeOnly = false,
  allLinks = false,
  family: LinkFamily = 'both',
): MapView {
  const selectedIndex = layout.index.get(selection);
  const index = selectedIndex ?? layout.root,
    near = new Set([index]),
    visible = new Set([local ? index : layout.root]);
  const candidates: Link[] = [];
  for (const link of layout.links) {
    if (treeOnly && !link.tree && !link.groupParent) continue;
    if (kind && (kind === 'context' ? !!link.data.count : !link.data.count || link.data.kind !== kind))
      continue;
    const incident = link.a === index || link.b === index;
    if (local && !incident) continue;
    if (incident) {
      near.add(link.a);
      near.add(link.b);
    }
    if (showsLink(link, family)) candidates.push(link);
    visible.add(link.a);
    visible.add(link.b);
  }
  const nodes = kind || local ? layout.nodes.filter((n) => visible.has(n.index)) : layout.nodes;
  const path = new Set<number>();
  if (local)
    return {
      family,
      selectedIndex,
      nodes,
      links: candidates,
      available: candidates.length,
      near,
      path,
      canSimplify: false,
      outsideRoot: 0,
    };
  if (!kind && index !== layout.root) {
    for (let i = index; i >= 0; i = layout.nodes[i].parent) path.add(i);
    if (!path.has(layout.root) && !layout.anchors?.some(a=>path.has(layout.index.get(a.node) ?? -1))) path.clear();
  }
  const { required, joined, rooted } = linkCoverage(candidates, layout.nodes.length, layout.root);
  if (selectedIndex !== undefined) for (const link of candidates)
    if (link.a === index || link.b === index) required.add(link);
  const limit = Math.max(overviewLinkBudget, required.size);
  const canSimplify = candidates.length > limit;
  let links = candidates;
  if (!allLinks && canSimplify) {
    links = [...required];
    const remaining = limit - links.length;
    if (remaining) {
      const score = (l: Link) =>
        Number(l.a === index || l.b === index) * 2 + Number(l.data.kind === 'bridge');
      const extras = candidates
        .filter((l) => !required.has(l))
        .sort(
          (a, b) => score(b) - score(a) || b.data.count - a.data.count || compare(a.data.id, b.data.id),
        );
      for (let i = 0; i < remaining; i++) links.push(extras[i]);
    }
  }
  if (path.size) {
    // Draw the route last so a dense fan of parallel edges cannot cover it.
    const route: Link[] = [],
      background: Link[] = [];
    for (const l of links) (onSelectedPath(l, path) ? route : background).push(l);
    links = background.concat(route);
  }
  return {
    selectedIndex,
    family,
    nodes,
    links,
    available: candidates.length,
    candidatePairs: links.length < candidates.length ? indexCandidates(candidates, candidates.length, link => link) : undefined,
    near,
    path,
    canSimplify,
    outsideRoot: nodes.length - rooted,
    components: nodes.length - joined,
  };
}

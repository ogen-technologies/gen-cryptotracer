import { linkWindow, majorLink, navigationLinks, sameLinkWindow, type LinkNavigation } from './link-navigation.ts';
import { displayedRoute, projectLinks, type VisualRoute } from './visual-links.ts';
import { arrowAt, linkDirections, flowArrow } from './arrows.ts';
import { timeColumnAt } from './chronological-plan.ts';
import { onCurve, project, route, type Projection, type XY } from './geometry.ts';
import { hasMapName, onSelectedPath, structuralPriority, type Layout, type Link, type MapView } from './layout.ts';

export interface VisualGroup {
  anchor: number;
  members: number[];
}
export interface VisualStats {
  grouped: number;
  groups: number;
  omittedLinks: number;
  bundledLinks: number;
  internalLinks: number;
  hiddenHeads: number;
}
export interface Ink {
  strong: Set<Link>;
  hidden: Set<Link>;
  routes?: ReadonlyMap<Link, VisualRoute>;
  preview?: boolean;
}
export type RenderView = MapView & { ink?: Ink };
export interface Synthesis {
  view: RenderView;
  groups: VisualGroup[];
  membership: Int32Array;
  reserved: number[];
  adjacent: ReadonlyMap<number, VisualRoute[]>;
  padding: number;
  stats: VisualStats;
}
// Overlapping secondary shafts still give the same access to the receipt.
// Use exactly the same multiplier in the GPU buffer and Canvas.
export function strokeVisibility(ink: Ink | undefined, link: Link) {
  return ink?.hidden.has(link) ? 0.38 : 1;
}

export const noSynthesis: VisualStats = Object.freeze({ grouped: 0, groups: 0, omittedLinks: 0, bundledLinks: 0, internalLinks: 0, hiddenHeads: 0 });

export const minimumGroup = 3;
const priorityThreshold = 128;

// Stable under panning. Reserve a margin on either side of a zoom level so
// small wheel oscillations do not continually split and re-form the same group.
export function sameDensityLevel(a: Projection, b: Projection) {
  return a.horizontal === b.horizontal && a.spread === b.spread &&
    a.cosY === b.cosY && a.sinY === b.sinY && a.cosP === b.cosP && a.sinP === b.sinP &&
    a.inverseDistance === b.inverseDistance && b.scale >= a.scale * 0.81 && b.scale <= a.scale * 1.24;
}

function orderLinks(view: MapView, selected: number) {
  const bins: Link[][] = Array.from({ length: 256 }, () => []);
  const strong = new Set<Link>();
  const witnesses = new Set<number>();
  let measured = false;
  for (const link of view.links) {
    const path = onSelectedPath(link, view.path);
    const adjacent = link.a === selected || link.b === selected;
    const important = majorLink(link);
    if (link.flow) measured = true;
    // Keep self transfers and major evidence intelligible even if both endpoints
    // would otherwise collapse into the same group.
    if (important || link.a === link.b) { witnesses.add(link.a); witnesses.add(link.b); }
    const rank = path ? 255 : important ? 240 : adjacent ? 192 : link.groupParent ? 92 :
      link.flow?.muted ? 0 : (link.priority ?? structuralPriority(link)) +
        Math.min(60, Math.max(0, Math.floor(link.flow ? link.flow.width * 6 : Math.log2(link.data.count + 1))));
    bins[rank].push(link);
    if (rank >= priorityThreshold) strong.add(link);
  }
  return { ordered: bins.flat(), strong, witnesses, measured };
}

function band(layout: Layout, view: MapView, index: number) {
  const n = layout.nodes[index];
  const lane = layout.timeAxis ? timeColumnAt(n.point.x, layout.timeAxis) + '/' + Number(!!n.firstActivity)
    : layout.orbital ? n.orbitRole ?? '' : n.side + '/' + n.level;
  return [n.data.chain, lane, view.spectrumNodes?.[index], view.walletNodes?.[index]].join('|');
}

/** Coordinates are relative to the projection origin, independent of screen translation. */
function cell(x: number, y: number, size: number) {
  const col = Math.round(x / size), row = Math.round(y / size);
  return Math.abs(col) < 0x2000000 && Math.abs(row) < 0x2000000 ? col * 0x4000000 + row : col + '/' + row;
}

function groupNodes(eligible: number[][], positions: XY[], membership: Int32Array, cellSize: number) {
  const groups: VisualGroup[] = [];
  let grouped = 0;
  for (const indices of eligible) {
    if (indices.length < minimumGroup) continue;
    const buckets = new Map<number | string, number | number[]>();
    for (const i of indices) {
      const p = positions[i], key = cell(p.x, p.y, cellSize);
      const old = buckets.get(key);
      if (old === undefined) buckets.set(key, i);
      else if (typeof old === 'number') buckets.set(key, [old, i]);
      else old.push(i);
    }
    for (const members of buckets.values()) {
      if (typeof members === 'number' || members.length < minimumGroup) continue;
      let x = 0, y = 0;
      for (const i of members) { x += positions[i].x; y += positions[i].y; }
      x /= members.length; y /= members.length;
      let anchor = members[0], best = Infinity;
      for (const i of members) {
        const d = (positions[i].x - x) ** 2 + (positions[i].y - y) ** 2;
        if (d < best) { anchor = i; best = d; }
      }
      grouped += members.length;
      groups.push({ anchor, members });
    }
  }
  // Give the largest groups first choice of space for their number.
  groups.sort((a, b) => b.members.length - a.members.length);
  groups.forEach((g, index) => { for (const i of g.members) membership[i] = index; });
  return { groups, grouped };
}

/** Test the actual head centres, including across tile boundaries. The shorter
 * side of the Bézier may carry the second half of a bidirectional pair. */
function headSpacing(orbital: boolean, size: number) {
  const occupied = new Map<number | string, XY>();
  const tile = (p: XY) => cell(p.x, p.y, size);
  function near(p: XY) {
    for (let dy = -size; dy <= size; dy += size) {
      for (let dx = -size; dx <= size; dx += size) {
        const q = occupied.get(cell(p.x + dx, p.y + dy, size));
        if (q && ((dx === 0 && dy === 0) || (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < size ** 2))
          return true;
      }
    }
    return false;
  }
  return (link: Link, a: XY, b: XY, priority: boolean, lane: number) => {
    const directions = linkDirections(link);
    const measured = !!link.flow;
    const minSpan = measured ? flowArrow.minSpan : flowArrow.standardMinSpan;
    if (!directions || (link.a !== link.b && (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < minSpan ** 2)) return 0;
    const curve = route(a, b, lane, link.a === link.b, orbital);
    const at = arrowAt(measured, directions);
    const first = onCurve(curve, directions === 2 ? 1 - at : at);
    const second = directions === 3 ? onCurve(curve, 1 - at) : undefined;
    if (!priority && (near(first) || (second && near(second)))) return second ? 2 : 1;
    occupied.set(tile(first), first);
    if (second) occupied.set(tile(second), second);
    return 0;
  };
}

function reduceEdges(layout: Layout, view: MapView, positions: XY[], membership: Int32Array,
  groups: VisualGroup[], ordered: Link[], strong: Set<Link>, showLinks: boolean, measured: boolean) {
  const hidden = new Set<Link>();
  const projected = showLinks && groups.length ? projectLinks(ordered, strong, groups, membership)
    : { links: showLinks ? ordered : view.links, routes: undefined, adjacent: new Map<number, VisualRoute[]>(),
      internalLinks: 0, bundledLinks: 0 };
  if (!showLinks || view.family === 'relations') return { ...projected, hidden, hiddenHeads: 0 };
  const spacing = headSpacing(!!layout.orbital, measured ? 18 : 13);
  let hiddenHeads = 0;
  for (let i = projected.links.length - 1; i >= 0; i--) {
    const link = projected.links[i];
    const path = displayedRoute(link, projected.routes);
    const omitted = spacing(link, positions[path.a], positions[path.b], strong.has(link), path.lane);
    if (omitted) {
      hidden.add(link);
      hiddenHeads += omitted;
    }
  }
  return { ...projected, hidden, hiddenHeads };
}

/** One instance per filtered scene. No Vue dependencies or graph mutations. */
export function prepareSynthesis(layout: Layout, view: MapView, selected: number,
  protectedIds: ReadonlySet<string>, showNodes = true, showLinks = true) {
  const { ordered, strong, witnesses, measured } = orderLinks(view, selected === layout.root ? -1 : selected);
  const lanes = new Map<string, number[]>(), reserved: number[] = [];
  if (showNodes) for (const node of view.nodes) {
    const i = node.index, n = layout.nodes[i];
    if (i === selected || i === layout.root || n.data.seed || n.data.count || view.path.has(i) || (showLinks && witnesses.has(i)) ||
        n.orbitRole === 'counterparty' || protectedIds.has(n.data.id) || hasMapName(n.data)) {
      reserved.push(i);
      continue;
    }
    const key = band(layout, view, i), members = lanes.get(key);
    if (members) members.push(i);
    else lanes.set(key, [i]);
  }
  const eligible = [...lanes.values()];
  const cellSize = 16 + Math.min(layout.timeAxis ? 22 : 14, Math.sqrt(view.nodes.length) / 5);
  const positions: XY[] = Array.from({ length: layout.nodes.length }, () => ({ x: 0, y: 0 }));
  let prior: Projection | undefined;
  let level: { membership: Int32Array; groups: VisualGroup[]; grouped: number; nodes: MapView['nodes'] };
  let full: Synthesis | undefined;
  let preview: { window: ReturnType<typeof linkWindow>; scene: Synthesis } | undefined;
  return (v: Projection, navigation?: LinkNavigation): Synthesis => {
    const previous = full;
    if (!prior || !sameDensityLevel(prior, v)) {
      prior = v;
      const centered = { ...v, cx: 0, cy: 0 };
      for (const i of layout.discoveryOrder) {
        const p = project(layout.nodes[i].point, centered);
        positions[i].x = p.x;
        positions[i].y = p.y;
      }
      const membership = new Int32Array(layout.nodes.length).fill(-1);
      const { groups, grouped } = groupNodes(eligible, positions, membership, cellSize);
      const nodes = grouped ? view.nodes.filter(n => membership[n.index] < 0) : view.nodes;
      level = { groups, grouped, membership, nodes };
      full = preview = undefined;
    }
    const { groups, grouped, membership, nodes } = level;
    const bounds = navigation && showLinks ? linkWindow(v, prior.scale, navigation) : undefined;
    const window = bounds && (full?.view.links.length ?? ordered.length) > bounds.limit ? bounds : undefined;
    if (full && !window) {
      preview = undefined;
      return full;
    }
    if (window && preview && sameLinkWindow(preview.window, window)) return preview.scene;
    const candidates = window ? navigationLinks(ordered, view, strong, positions, groups, membership, window) : ordered;
    const { links, hidden, hiddenHeads, routes, adjacent, internalLinks, bundledLinks } =
      reduceEdges(layout, view, positions, membership, groups, candidates, strong, showLinks, measured);
    const stats = { grouped, groups: groups.length, omittedLinks: view.links.length - links.length,
      bundledLinks, internalLinks, hiddenHeads };
    if (!window && previous && !groups.length && !previous.groups.length && previous.view.ink?.hidden.size === hidden.size &&
        [...hidden].every(l => previous.view.ink!.hidden.has(l))) return full = previous;
    // The spatial index uses the factual endpoints. Allow for one projected
    // cell at the upper zoom threshold plus the widest parallel bend.
    const padding = routes?.size ? Math.ceil(cellSize * 1.24) + 18 : 0;
    const scene = { view: { ...view, nodes, links, ink: { strong, hidden, routes, preview: !!window } },
      groups, membership, reserved, adjacent, padding, stats };
    preview = window ? { window, scene } : undefined;
    if (!window) full = scene;
    return scene;
  };
}

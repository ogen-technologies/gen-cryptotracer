import type { Layout, Link, MapView } from './layout.ts';

function measure(link: Link) {
  if (!link.flow || link.flow.unmeasured) return 0;
  return link.flow.muted ? 1 : 2;
}

// Only the "Essential" view discards links before a local mask can be applied.
// Keep their endpoints and measurement state without retaining full link objects.
export function indexCandidates<T>(items: readonly T[], available: number, linkOf: (item: T) => Link) {
  const pairs = new Uint32Array(available * 3);
  let i = 0;
  for (const item of items) {
    const link = linkOf(item);
    if (link.flow?.pair.observedSide) continue;
    pairs[i++] = link.a;
    pairs[i++] = link.b;
    pairs[i++] = measure(link);
  }
  return pairs;
}

// Apply after the filters, before branch extraction, density, hit testing and rendering.
// Keep original node indices, monetary scales and replay indices even for a hidden root.
export function withoutHiddenNodes(layout: Layout, view: MapView, hidden?: ReadonlyMap<string, string>): MapView {
  if (!hidden?.size) return view;
  const excluded = new Set<number>();
  for (const id of hidden.keys()) {
    const index = layout.index.get(id);
    if (index !== undefined && !layout.nodes[index].data.count) excluded.add(index);
  }
  if (!excluded.size) return view;
  const nodes = view.nodes.filter(n => !excluded.has(n.index));
  let removed = 0, measured = 0, matches = 0, drawnMatches = 0;
  const pairs = view.candidatePairs;
  const masked = (a: number, b: number) => excluded.has(a) || excluded.has(b);
  function subtract(state: number) {
    removed++;
    if (state) measured++;
    if (state === 2) matches++;
  }
  if (pairs) for (let i = 0; i < pairs.length; i += 3) {
    if (masked(pairs[i], pairs[i + 1])) subtract(pairs[i + 2]);
  }
  const links = view.links.filter(link => {
    if (!masked(link.a, link.b)) return true;
    if (!link.flow?.pair.observedSide) {
      const state = measure(link);
      if (!pairs) subtract(state);
      if (state === 2) drawnMatches++;
    }
    return false;
  });
  const selected = view.selectedIndex !== undefined && excluded.has(view.selectedIndex);
  return {
    ...view, nodes, links, candidatePairs: undefined,
    available: Math.max(0, view.available - removed),
    selectedIndex: selected ? undefined : view.selectedIndex,
    near: selected ? new Set() : view.near,
    path: selected ? new Set() : view.path,
    flowMatches: view.flowMatches === undefined ? undefined : Math.max(0, view.flowMatches - matches),
    flowStats: view.flowStats && measured ? {
      ...view.flowStats,
      measured: Math.max(0, view.flowStats.measured - measured),
      drawnMatches: Math.max(0, view.flowStats.drawnMatches - drawnMatches),
    } : view.flowStats,
  };
}

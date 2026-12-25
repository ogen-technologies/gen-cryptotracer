import { kinds } from '../../../../packages/core/model.ts';
import { linkDirections } from './arrows.ts';
import { linkFamilyMask } from './link-family.ts';
import type { Link } from './layout.ts';
import type { VisualGroup } from './visual-density.ts';

/** Screen geometry only. Sources always retain their own endpoints and evidence. */
export interface VisualRoute {
  a: number;
  b: number;
  lane: number;
  sources: Link[];
}

export function displayedRoute(link: Link, routes?: ReadonlyMap<Link, VisualRoute>) {
  return routes?.get(link) ?? link;
}

function bundleKey(pair: number | string, link: Link, reverse: boolean) {
  const flow = link.flow;
  // An unknown or partial amount has no measured spectrum band. Never derive
  // a grouping key from a translated or rounded label.
  if (flow?.unmeasured && flow.pair.events) return;
  const kind = flow?.kindMask ?? (link.data.count ? 1 << kinds.indexOf(link.data.kind) : 0);
  const directions = linkDirections(link);
  // Flow pairs need not use the same storage order as their underlying transfers.
  const sense = !directions ? (reverse ? 4 : 0) : reverse
    ? ((directions & 1) << 1) | (directions >> 1) : directions;
  const signature = (kind << 5) | (sense << 2) | linkFamilyMask(link);
  if (!flow) {
    // Keep the common case allocation-free: 8 kind bits, 3 direction bits,
    // 2 family bits. Fall back to an exact key for very large maps.
    const key = typeof pair === 'number' ? pair * 8192 + signature : Infinity;
    return Number.isSafeInteger(key) ? key : pair + '/' + signature;
  }
  return pair + '/' + signature + '/f/' + (flow.band ?? link.color) + '/' + Number(!!flow.muted) +
    '/' + Number(!!flow.unmeasured) + '/' + Number(!!flow.pair.observedSide);
}

/** Build once per density level, never on a pointer move. */
export function projectLinks(ordered: Link[], strong: Set<Link>, groups: VisualGroup[], membership: Int32Array) {
  const links: Link[] = [];
  const routes = new Map<Link, VisualRoute>();
  const adjacent = new Map<number, VisualRoute[]>();
  const parallel = new Map<number | string, VisualRoute[]>();
  const bundles = new Map<number | string, VisualRoute>();
  let internalLinks = 0, bundledLinks = 0;
  function register(index: number, route: VisualRoute) {
    const list = adjacent.get(index);
    if (list) list.push(route);
    else adjacent.set(index, [route]);
  }
  // The highest-priority source owns the paint order, never the interaction.
  for (let i = ordered.length - 1; i >= 0; i--) {
    const link = ordered[i];
    const first = membership[link.a], last = membership[link.b];
    if (first < 0 && last < 0) { links.push(link); continue; }
    if (first === last) { internalLinks++; continue; }
    const a = first < 0 ? link.a : groups[first].anchor;
    const b = last < 0 ? link.b : groups[last].anchor;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const index = lo * membership.length + hi;
    const pair = Number.isSafeInteger(index) ? index : lo + ':' + hi;
    const key = !link.groupParent && !strong.has(link) ? bundleKey(pair, link, a > b) : undefined;
    const existing = key === undefined ? undefined : bundles.get(key);
    if (existing) {
      bundledLinks += existing.sources.length === 1 ? 2 : 1;
      existing.sources.push(link);
      continue;
    }
    const route = { a, b, lane: 0, sources: [link] };
    if (key !== undefined) bundles.set(key, route);
    links.push(link);
    routes.set(link, route);
    if (first >= 0) register(a, route);
    if (last >= 0) register(b, route);
    const lanes = parallel.get(pair);
    if (lanes) lanes.push(route);
    else parallel.set(pair, [route]);
  }
  for (const lanes of parallel.values()) {
    if (lanes.length < 2) continue;
    // Bézier normals reverse with the endpoints. Keep opposite directions on
    // opposite sides, including the native curvature of the orbital projection.
    const step = Math.min(1, 3 / (lanes.length - 1));
    let low = 0, high = lanes.length - 1;
    for (const route of lanes) {
      const forward = route.a < route.b;
      const slot = forward ? high-- : low++;
      route.lane = (slot - (lanes.length - 1) / 2) * step * (forward ? 1 : -1);
    }
  }
  return { links: links.reverse(), routes, adjacent, internalLinks, bundledLinks };
}

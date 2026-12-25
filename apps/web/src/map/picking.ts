import { route, onCurve, segmentDistance, progress, type XY } from './geometry.ts';
import { arrowHead, arrowPadding, hitsArrow, linkDirections, linkHalfWidth } from './arrows.ts';
import type { Link, MapNode } from './layout.ts';
import type { RenderView } from './visual-density.ts';
import { displayedRoute } from './visual-links.ts';

// Each item occupies exactly one cell, at the smallest level that fits its
// projected bounds. Even a curve crossing a deeply zoomed viewport costs one
// index entry. Reuse typed buffers across pointer and camera updates.
const tile = 48;
const levels = 9;
const buckets = 2048;
class ScreenIndex {
  private heads = new Int32Array(buckets * levels);
  private next = new Int32Array(0);
  private bounds = new Float64Array(0);
  private used = 0;
  reset(size: number) {
    this.used = 0;
    this.heads.fill(-1);
    if (this.next.length < size || this.next.length > Math.max(2048, size * 4)) {
      const capacity = size ? 2 ** Math.ceil(Math.log2(size)) : 0;
      this.next = new Int32Array(capacity);
      this.bounds = new Float64Array(capacity * 4);
    }
  }
  private key(level: number, x: number, y: number) {
    // Reserve the low bits for parity. The four neighbours of a query must
    // never alias, or a single node can be returned twice under the pointer.
    const hash = Math.imul(x >> 1, 73856093) ^ Math.imul(y >> 1, 19349663);
    return level * buckets + ((hash << 2) & (buckets - 1)) + (x & 1) + 2 * (y & 1);
  }
  add(i: number, x0: number, y0: number, x1: number, y1: number) {
    const b = this.bounds, at = i * 4;
    b[at] = x0; b[at + 1] = y0; b[at + 2] = x1; b[at + 3] = y1;
    const span = Math.max(x1 - x0, y1 - y0);
    let level = 0, size = tile;
    while (level < levels - 1 && span > size) { level++; size *= 2; }
    this.used |= 1 << level;
    const key = level === levels - 1 ? level * buckets : this.key(level, Math.floor(x0 / size), Math.floor(y0 / size));
    this.next[i] = this.heads[key];
    this.heads[key] = i;
  }
  visit(p: XY, inspect: (i: number) => void) {
    const b = this.bounds;
    const scan = (key: number) => {
      for (let i = this.heads[key]; i >= 0; i = this.next[i]) {
        const at = i * 4;
        if (p.x >= b[at] && p.y >= b[at + 1] && p.x <= b[at + 2] && p.y <= b[at + 3]) inspect(i);
      }
    };
    for (let level = 0, size = tile; level < levels; level++, size *= 2) {
      if (!(this.used & (1 << level))) continue;
      if (level === levels - 1) { scan(level * buckets); continue; }
      const x = Math.floor(p.x / size), y = Math.floor(p.y / size);
      scan(this.key(level, x, y));
      scan(this.key(level, x - 1, y));
      scan(this.key(level, x, y - 1));
      scan(this.key(level, x - 1, y - 1));
    }
  }
}

export class EdgePicker {
  private nodes = new ScreenIndex();
  private edges = new ScreenIndex();
  private indexedNodes?: MapNode[];
  private indexedEdges?: Link[];
  clear() {
    this.indexedNodes = this.indexedEdges = undefined;
  }
  visitNodes(p: XY, nodes: MapNode[], points: XY[], inspect: (n: MapNode) => void) {
    if (nodes !== this.indexedNodes) {
      this.nodes.reset(nodes.length);
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i], { x, y } = points[n.index];
        const pad = 2 * n.radius + 20; // maximum perspective magnification plus pinch tolerance
        this.nodes.add(i, x - pad, y - pad, x + pad, y + pad);
      }
      this.indexedNodes = nodes;
    }
    this.nodes.visit(p, i => inspect(nodes[i]));
  }
  pick(p: XY, view: RenderView, points: XY[], born: number[], time: number, orbit: boolean, density: number, selected: number, segments = 20, replay = false) {
    if (view.links !== this.indexedEdges) {
      this.edges.reset(view.links.length);
      for (let i = 0; i < view.links.length; i++) {
        const l = displayedRoute(view.links[i], view.ink?.routes), a = points[l.a], b = points[l.b];
        const bend = l.a === l.b ? (17 + Math.abs(l.lane) * 9) * 2.7
          : Math.abs(l.lane) * 12 + (orbit ? 14 : Math.abs(a.x - b.x) < 18 ? 28 : 0);
        const pad = bend + arrowPadding;
        this.edges.add(i, Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad,
          Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad);
      }
      this.indexedEdges = view.links;
    }
    let best: Link | undefined, min = 36, top = -1;
    this.edges.visit(p, i => {
      if (time < born[i] + 0.23) return;
      const link = view.links[i];
      const path = displayedRoute(link, view.ink?.routes);
      const curve = route(points[path.a], points[path.b], path.lane, path.a === path.b, orbit);
      const directions = replay || view.family === 'relations' || view.ink?.hidden.has(link) ? 0 : linkDirections(link);
      if (directions && progress(time, born[i]) >= 0.78) {
        const { a, d } = curve;
        const span = link.a === link.b ? 72 : Math.hypot(d.x - a.x, d.y - a.y);
        const halfStroke = linkHalfWidth(link, density, selected, view.path);
        const width = link.flow?.width ?? -1;
        if (hitsArrow(p, arrowHead(curve, span, width, directions, false, halfStroke)) ||
            hitsArrow(p, arrowHead(curve, span, width, directions, true, halfStroke))) {
          if (min > 0 || i > top) { best = link; min = 0; top = i; }
          return;
        }
      }
      let prev = curve.a;
      for (let j = 1; j <= segments; j++) {
        const point = onCurve(curve, j / segments);
        const distance = segmentDistance(p.x, p.y, prev, point);
        if (distance < min || (distance === min && top >= 0 && i > top)) {
          min = distance;
          best = link;
          top = i;
        }
        prev = point;
      }
    });
    return best;
  }
}

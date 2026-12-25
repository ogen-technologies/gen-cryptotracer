import { kinds } from '../../../../packages/core/model.ts';
import { clamp, type Projection, type ViewportArea, type XY } from './geometry.ts';
import { onSelectedPath, type Link, type MapView } from './layout.ts';
import type { VisualGroup } from './visual-density.ts';

export interface LinkNavigation {
  plot: ViewportArea;
  target?: XY;
  dpr: number;
  canvas: boolean;
}

export const navigationThreshold = 640;
export const settleDelay = 140;
// Half the plot plus 17% on each side for short pans and wheel steps.
const halfSpan = .67;
const spatialShare = .58;

export function majorLink(link: Link) {
  return link.data.kind === 'bridge' || link.flow?.pair.majorTransfer || link.data.majorTransfer;
}

/** Express the moving viewport in the coordinates cached by prepareSynthesis. */
export function linkWindow(v: Projection, scale: number, nav: LinkNavigation) {
  const { plot, target, dpr, canvas } = nav;
  const ratio = scale / v.scale;
  const cx = plot.x + plot.width / 2, cy = plot.y + plot.height / 2;
  const width = Math.max(1, plot.width), height = Math.max(1, plot.height);
  const area = width * height;
  const limit = Math.floor(clamp(area / (1250 * dpr), 220, 840) * (canvas ? .6 : 1));
  return {
    x: (cx - v.cx) * ratio, y: (cy - v.cy) * ratio,
    width: width * ratio, height: height * ratio,
    aimX: ((target?.x ?? cx) - v.cx) * ratio, aimY: ((target?.y ?? cy) - v.cy) * ratio,
    limit, ratio,
  };
}
type LinkWindow = ReturnType<typeof linkWindow>;

/** Reuse the same strokes between small wheel steps, including the overscan
 * around the frame. A change of focus or a long pan replenishes the sample. */
export function sameLinkWindow(a: LinkWindow, b: LinkWindow) {
  return a.limit === b.limit && b.width >= a.width * .79 && b.height >= a.height * .79 &&
    Math.abs(b.x - a.x) + b.width / 2 <= a.width * halfSpan &&
    Math.abs(b.y - a.y) + b.height / 2 <= a.height * halfSpan &&
    Math.abs(b.aimX - a.aimX) < a.width * .18 && Math.abs(b.aimY - a.aimY) < a.height * .18;
}

/**
 * Select real links before bundling, collision checks and GPU upload.
 * One pass, bounded scratch space. A spatial quota prevents a single busy
 * wallet from taking the whole frame. The remaining slots retain additional
 * directions and branches, using stable endpoint hashes to avoid flicker.
 */
export function navigationLinks(ordered: Link[], view: MapView, strong: Set<Link>, positions: XY[],
  groups: VisualGroup[], membership: Int32Array, window: LinkWindow) {
  const { x, y, width, height, aimX, aimY, limit, ratio } = window;
  const halfW = width * halfSpan, halfH = height * halfSpan;
  const columns = clamp(Math.round(Math.sqrt(limit * spatialShare * width / height)), 1, Math.floor(limit * spatialShare));
  const rows = Math.max(1, Math.floor(limit * spatialShare / columns));
  const grid = rows * columns;
  const slots = new Int32Array(limit).fill(-1), ranks = new Uint8Array(limit);
  const retained: number[] = [];
  const nearby: Link[] = [];
  const near = (Math.min(width, height) * .23) ** 2;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const link = ordered[i];
    const first = membership[link.a], last = membership[link.b];
    if (first >= 0 && first === last) continue;
    const a = first < 0 ? link.a : groups[first].anchor;
    const b = last < 0 ? link.b : groups[last].anchor;
    const p = positions[a], q = positions[b];
    const pad = (a === b ? 64 + 25 * Math.abs(link.lane) : 48 + 12 * Math.abs(link.lane)) * ratio;
    if (Math.min(p.x, q.x) > x + halfW + pad || Math.max(p.x, q.x) < x - halfW - pad ||
        Math.min(p.y, q.y) > y + halfH + pad || Math.max(p.y, q.y) < y - halfH - pad) continue;
    if (nearby.length <= limit) nearby.push(link);
    const priority = strong.has(link);
    // Keep the inspected path intact. Reserve space for bridges and large
    // transfers without letting a map made entirely of bridges stall the camera.
    const major = priority && majorLink(link);
    if ((priority && onSelectedPath(link, view.path)) || (major && retained.length < limit / 4)) {
      retained.push(i);
      continue;
    }
    const from = Math.abs(p.x - x) <= halfW && Math.abs(p.y - y) <= halfH;
    const to = Math.abs(q.x - x) <= halfW && Math.abs(q.y - y) <= halfH;
    const close = (p.x - aimX) ** 2 + (p.y - aimY) ** 2 < near ||
      (q.x - aimX) ** 2 + (q.y - aimY) ** 2 < near;
    const rank = 1 + (major ? 176 : priority ? 96 : 0) + (link.flow?.muted ? 0 : 32) +
      (close ? 16 : 0) + (link.groupParent ? 8 : link.tree ? 4 : 0) + Number(from) + Number(to);
    const kind = link.flow?.kindMask ?? (1 << kinds.indexOf(link.data.kind));
    const hash = (Math.imul(a + 1, 73856093) ^ Math.imul(b + 1, 19349663) ^ Math.imul(kind, 83492791)) >>> 0;
    const point = from && (!to || (hash & 1)) ? p : q;
    const px = from || to ? point.x : (p.x + q.x) / 2;
    const py = from || to ? point.y : (p.y + q.y) / 2;
    const col = clamp(Math.floor(((px - x) / halfW + 1) * .5 * columns), 0, columns - 1);
    const row = clamp(Math.floor(((py - y) / halfH + 1) * .5 * rows), 0, rows - 1);
    const cell = row * columns + col;
    const slot = rank > ranks[cell] ? cell : grid + hash % (limit - grid);
    if (rank > ranks[slot]) {
      ranks[slot] = rank;
      slots[slot] = i;
    }
  }
  // A dense case can have only a handful of links under a high zoom.
  if (nearby.length <= limit) return nearby.reverse();
  for (const index of slots) if (index >= 0) retained.push(index);
  retained.sort((a, b) => a - b);
  return retained.map(i => ordered[i]);
}

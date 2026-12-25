import type { Layout, Link, Point } from './layout.ts';
import { mapGroupId } from '../../../../packages/core/map-view.ts';
import type { ProjectionMode } from '../../../../packages/core/project-layout.ts';

export interface XY {
  x: number;
  y: number;
}
export type CameraMode = ProjectionMode | 'chronology';
export interface Camera {
  yaw: number;
  pitch: number;
  zoom: number;
  dx: number;
  dy: number;
}
export const initialCamera = (): Camera => ({ yaw: 0.11, pitch: -0.16, zoom: 1, dx: 0, dy: 0 });
export const duration = 0.38;
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export function cameraZoom(zoom: number): number | undefined {
  // Both projection and screen-to-world gestures need an invertible scale.
  if (zoom <= 0 || !Number.isFinite(zoom) || !Number.isFinite(1 / zoom)) return;
  return Math.min(zoom, 128);
}
export function progress(now: number, start: number) {
  const t = clamp((now - start) / duration, 0, 1);
  return t * t * (3 - 2 * t);
}
export interface Motion {
  from: Point;
  to: Point;
  start: number;
  born: number;
}
export interface FrameData {
  nodes: Motion[];
  byId: Map<string, Motion>;
  edges: Map<string, number>;
  until: number;
}
export const emptyFrame = (): FrameData => ({ nodes: [], byId: new Map(), edges: new Map(), until: 0 });
export function sample(m: Motion, time: number): Point {
  if (time >= m.start + duration) return m.to;
  const t = progress(time, m.start);
  return {
    x: m.from.x + (m.to.x - m.from.x) * t,
    y: m.from.y + (m.to.y - m.from.y) * t,
    z: m.from.z + (m.to.z - m.from.z) * t,
  };
}
const edgeKeys = new WeakMap<Link['data'], string>();
function edgeKey(l: Link) {
  let key = edgeKeys.get(l.data);
  if (!key) {
    key = JSON.stringify([l.data.from, l.data.to, l.data.count ? l.data.kind : 'context']);
    edgeKeys.set(l.data, key);
  }
  return key;
}
export function advance(layout: Layout, old: FrameData, now: number, reduce: boolean): FrameData {
  const out = emptyFrame(),
    fresh = layout.discoveryOrder.filter(i => !old.byId.has(layout.nodes[i].data.id));
  const first = fresh.reduce((v, i) => Math.min(v, layout.nodes[i].level), Infinity);
  for (const index of layout.discoveryOrder) {
    const n = layout.nodes[index];
    const prev = old.byId.get(n.data.id),
      to = n.point;
    let m: Motion;
    if (reduce) {
      m = { from: to, to, start: now - duration, born: now - duration };
    } else if (prev && prev.to.x === to.x && prev.to.y === to.y && prev.to.z === to.z) m = prev;
    else if (prev) m = { from: sample(prev, now), to, start: now, born: prev.born };
    else {
      const start =
        n.index === layout.root
          ? now - duration
          : now + Math.min(0.33, (n.level - first) * 0.075) + (n.index % 4) * 0.012;
      const parent = layout.orbital ? n.orbitParent : n.parent;
      const source =
        !n.data.seed &&
        ((!n.data.count && old.byId.get(mapGroupId(n.data))) ||
          (parent < 0 ? undefined : out.nodes[parent]));
      m = { from: source ? sample(source, start) : to, to, start, born: start };
    }
    out.nodes[n.index] = m;
    out.byId.set(n.data.id, m);
    out.until = Math.max(out.until, m.start + duration, m.born + duration);
  }
  for (const l of layout.links) {
    const key = edgeKey(l);
    const start = reduce
      ? now - duration
      : (old.edges.get(key) ?? Math.max(now, out.nodes[l.a].born, out.nodes[l.b].born));
    out.edges.set(key, start);
    out.until = Math.max(out.until, start + duration);
  }
  return out;
}
export function linkBorn(frames: FrameData, l: Link) {
  return frames.edges.get(edgeKey(l)) ?? -1;
}
export interface Projection {
  width: number;
  height: number;
  cx: number;
  cy: number;
  scale: number;
  spread: number;
  horizontal: number;
  inverseDistance: number;
  cosY: number;
  sinY: number;
  cosP: number;
  sinP: number;
}
export function markerScale(scale: number, spread: number, count: number, minimum = 0.24) {
  return count < 80 ? 1 : clamp(scale * Math.min(spread, 1.6) * 1.5, minimum, 1);
}
export function projection(
  width: number,
  height: number,
  scale: number,
  c: Camera,
  spread = 1,
  inverseDistance = 0,
  horizontal = 1,
): Projection {
  return {
    width,
    height,
    cx: width / 2 + c.dx,
    cy: height / 2 + c.dy,
    scale: scale * c.zoom,
    spread,
    horizontal,
    inverseDistance,
    cosY: Math.cos(c.yaw),
    sinY: Math.sin(c.yaw),
    cosP: Math.cos(c.pitch),
    sinP: Math.sin(c.pitch),
  };
}
export function project(p: Point, v: Projection) {
  const x = p.x * v.cosY + p.z * v.sinY,
    z = p.z * v.cosY - p.x * v.sinY;
  const depth = p.y * v.spread * v.sinP + z * v.cosP;
  const magnification = 1 / Math.max(0.5, 1 - depth * v.inverseDistance);
  return {
    x: v.cx + x * v.horizontal * v.scale * magnification,
    y: v.cy + (p.y * v.spread * v.cosP - z * v.sinP) * v.scale * magnification,
    depth,
    magnification,
  };
}
export const maxFitScale = 1.85;
export function frameSize(w: number, h: number, proof = false) {
  return { width: Math.max(40, w - 80), height: Math.max(40, h - (proof ? Math.min(60, h * 0.16) : 65)) };
}
/** Base axis scales for the unobstructed plot, before the investigator's spacing adjustments. */
export type PlanMetrics = Pick<Layout, 'orbital' | 'extentX' | 'extentY' | 'aspect' | 'timeAxis'> & { nodes: { length: number } };
export function planAxes(layout: PlanMetrics, w: number, h: number, proof = false) {
  if (layout.orbital) return { horizontal: 1, vertical: 1 };
  const availableRatio = Math.max(80, h - 82) / Math.max(80, w - (w < 480 ? 46 : 90));
  const naturalRows = clamp(availableRatio * layout.extentX / layout.extentY, 1, 3.8);
  const frame = frameSize(w, h, proof);
  const fittedRatio = layout.aspect * (frame.height / frame.width);
  if (layout.timeAxis)
    return { horizontal: 1, vertical: layout.nodes.length < 80 ? naturalRows : clamp(fittedRatio, 0.025, 40) };

  // Tall families progressively use the available width as their rows outgrow the plot.
  const heightAtFullScale = 2 * layout.extentY * naturalRows * maxFitScale;
  const overflow = clamp(heightAtFullScale / frame.height - 1, 0, 1);
  const vertical = naturalRows + overflow * (clamp(fittedRatio, 0.25, 3.8) - naturalRows);
  const horizontal = 1 + overflow * Math.max(0, vertical / fittedRatio - 1);
  return { horizontal, vertical };
}
export function fitScale(layout: Layout, w: number, h: number, spread = 1, horizontal = 1) {
  return Math.min(
    Math.max(80, w - (w < 480 ? 46 : 90)) / (2 * layout.extentX * horizontal),
    Math.max(80, h - 82) / (2 * layout.extentY * spread),
    maxFitScale,
  );
}
export interface ViewportArea extends XY {
  width: number;
  height: number;
}
export interface Curve {
  a: XY;
  b: XY;
  c: XY;
  d: XY;
}
/** Screen-space Bézier routing is shared with the instanced edge shader, including return loops. */
export function route(a: XY, d: XY, lane: number, loop: boolean, orbit = false): Curve {
  const dx = d.x - a.x,
    dy = d.y - a.y,
    len = Math.hypot(dx, dy) || 1;
  if (loop) {
    const r = 17 + Math.abs(lane) * 9;
    return {
      a,
      b: { x: a.x - r * 1.65, y: a.y - r * 2.7 },
      c: { x: a.x + r * 1.65, y: a.y - r * 2.7 },
      d,
    };
  }
  if (orbit) {
    const bend = lane * 12 + Math.min(14, len * 0.055),
      x = (-dy / Math.max(0.001, len)) * bend,
      y = (dx / Math.max(0.001, len)) * bend;
    return {
      a,
      b: { x: a.x + dx * 0.33 + x, y: a.y + dy * 0.33 + y },
      c: { x: d.x - dx * 0.33 + x, y: d.y - dy * 0.33 + y },
      d,
    };
  }
  const ox = (-dy / len) * lane * 12 + (Math.abs(dx) < 18 ? Math.min(28, Math.abs(dy) * 0.25) : 0),
    oy = (dx / len) * lane * 12;
  return {
    a,
    b: { x: a.x + dx * 0.49 + ox, y: a.y + oy },
    c: { x: d.x - dx * 0.49 + ox, y: d.y + oy },
    d,
  };
}
export function onCurve(c: Curve, t: number): XY {
  const s = 1 - t;
  return {
    x: s * s * s * c.a.x + 3 * s * s * t * c.b.x + 3 * s * t * t * c.c.x + t * t * t * c.d.x,
    y: s * s * s * c.a.y + 3 * s * s * t * c.b.y + 3 * s * t * t * c.c.y + t * t * t * c.d.y,
  };
}
export function segmentDistance(x: number, y: number, a: XY, b: XY) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    t = clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
}

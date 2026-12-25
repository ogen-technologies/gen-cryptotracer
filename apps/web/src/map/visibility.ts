import { route, type Projection, type Curve, type XY } from './geometry.ts';
import { arrowPadding } from './arrows.ts';
import type { Layout, Point } from './layout.ts';

export interface BoxTree {
  bounds: Float64Array;
  ids: Uint32Array;
  leaves: number;
}
export interface SceneIndex {
  nodes: BoxTree;
  links: BoxTree;
  padding: number;
}
const chunk = 32;
function bits(value: number) {
  let n = value & 1023;
  n = (n | (n << 16)) & 0x30000ff;
  n = (n | (n << 8)) & 0x300f00f;
  n = (n | (n << 4)) & 0x30c30c3;
  return (n | (n << 2)) & 0x9249249;
}
function build(entries: number, ends: (i: number) => [Point, Point]): BoxTree {
  const ids = Uint32Array.from({ length: entries }, (_, i) => i);
  const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(entries / chunk))));
  const bounds = new Float64Array(12 * leaves);
  const extend = (i: number, x: number, y: number, z: number) => {
    bounds[i] = Math.min(bounds[i], x);
    bounds[i + 3] = Math.max(bounds[i + 3], x);
    bounds[i + 1] = Math.min(bounds[i + 1], y);
    bounds[i + 4] = Math.max(bounds[i + 4], y);
    bounds[i + 2] = Math.min(bounds[i + 2], z);
    bounds[i + 5] = Math.max(bounds[i + 5], z);
  };
  for (let i = 0; i < bounds.length; i++) bounds[i] = i % 6 < 3 ? Infinity : -Infinity;
  for (const id of ids) for (const p of ends(id)) extend(0, p.x, p.y, p.z);
  const scale = [0, 1, 2].map((d) => 1023 / (bounds[d + 3] - bounds[d] || 1));
  const keys = new Uint32Array(entries);
  for (const id of ids) {
    const [a, b] = ends(id);
    keys[id] =
      bits(((a.x + b.x) * 0.5 - bounds[0]) * scale[0]) |
      (bits(((a.y + b.y) * 0.5 - bounds[1]) * scale[1]) << 1) |
      (bits(((a.z + b.z) * 0.5 - bounds[2]) * scale[2]) << 2);
  }
  ids.sort((a, b) => keys[a] - keys[b]);
  for (let i = 0; i < entries; i++)
    for (const p of ends(ids[i])) extend(6 * (leaves + Math.floor(i / chunk)), p.x, p.y, p.z);
  for (let i = leaves - 1; i > 0; i--)
    for (let d = 0; d < 6; d++) {
      const a = bounds[12 * i + d],
        b = bounds[12 * i + 6 + d];
      bounds[6 * i + d] = d < 3 ? Math.min(a, b) : Math.max(a, b);
    }
  return { bounds, ids, leaves };
}
export function indexScene(layout: Layout, orbit: boolean): SceneIndex {
  const points = layout.nodes.map((n) => (orbit ? n.orbit : n.point));
  const padding = layout.links.reduce(
    (pad, l) =>
      Math.max(
        pad,
        (l.a === l.b ? 2.7 * (17 + 9 * Math.abs(l.lane)) : 28 + 12 * Math.abs(l.lane)) + arrowPadding,
      ),
    64,
  );
  return {
    nodes: build(points.length, (i) => [points[i], points[i]]),
    links: build(layout.links.length, (i) => [
      points[layout.links[i].a],
      points[layout.links[i].b],
    ]),
    padding,
  };
}
// Interval projection also covers boxes crossing the perspective clamp used by the shader.
function outside(b: Float64Array, i: number, v: Projection, pad: number) {
  if (b[i] === Infinity) return true;
  const x = (b[i] + b[i + 3]) * 0.5,
    y = (b[i + 1] + b[i + 4]) * 0.5 * v.spread,
    z = (b[i + 2] + b[i + 5]) * 0.5;
  const rx = b[i + 3] - x,
    ry = b[i + 4] * v.spread - y,
    rz = b[i + 5] - z;
  const xx = x * v.cosY + z * v.sinY,
    zz = z * v.cosY - x * v.sinY,
    yy = y * v.cosP - zz * v.sinP;
  const ex = rx * Math.abs(v.cosY) + rz * Math.abs(v.sinY),
    ez = rz * Math.abs(v.cosY) + rx * Math.abs(v.sinY);
  const ey = ry * Math.abs(v.cosP) + ez * Math.abs(v.sinP);
  const depth = y * v.sinP + zz * v.cosP,
    ed = ry * Math.abs(v.sinP) + ez * Math.abs(v.cosP);
  const far = v.scale / Math.max(0.5, 1 - (depth - ed) * v.inverseDistance);
  const near = v.scale / Math.max(0.5, 1 - (depth + ed) * v.inverseDistance);
  return (
    v.cx + v.horizontal * Math.max((xx + ex) * near, (xx + ex) * far) < -pad ||
    v.cx + v.horizontal * Math.min((xx - ex) * near, (xx - ex) * far) > v.width + pad ||
    v.cy + Math.max((yy + ey) * near, (yy + ey) * far) < -pad ||
    v.cy + Math.min((yy - ey) * near, (yy - ey) * far) > v.height + pad
  );
}
export function visitVisible(
  t: BoxTree,
  v: Projection,
  padding: number,
  visit: (id: number) => void,
) {
  const stack = [1];
  while (stack.length) {
    const box = stack.pop()!;
    if (outside(t.bounds, box * 6, v, padding)) continue;
    if (box < t.leaves) {
      stack.push(box * 2, box * 2 + 1);
      continue;
    }
    const start = (box - t.leaves) * chunk,
      end = Math.min(start + chunk, t.ids.length);
    for (let i = start; i < end; i++) visit(t.ids[i]);
  }
}
function hullVisible(c: Curve, w: number, h: number, pad: number, depth: number): boolean {
  const { a, b, c: k, d } = c;
  if (
    Math.max(a.x, b.x, k.x, d.x) < -pad ||
    Math.min(a.x, b.x, k.x, d.x) > w + pad ||
    Math.max(a.y, b.y, k.y, d.y) < -pad ||
    Math.min(a.y, b.y, k.y, d.y) > h + pad
  )
    return false;
  const inside = (p: XY) => p.x >= -pad && p.x <= w + pad && p.y >= -pad && p.y <= h + pad;
  if (inside(a) || inside(d) || depth === 0) return true;
  const mid = (p: XY, q: XY) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  const ab = mid(a, b),
    bc = mid(b, k),
    cd = mid(k, d),
    left = mid(ab, bc),
    right = mid(bc, cd),
    center = mid(left, right);
  return (
    hullVisible({ a, b: ab, c: left, d: center }, w, h, pad, depth - 1) ||
    hullVisible({ a: center, b: right, c: cd, d }, w, h, pad, depth - 1)
  );
}
export function visibleCurve(
  a: XY,
  b: XY,
  lane: number,
  loop: boolean,
  orbit: boolean,
  w: number,
  h: number,
  pad = 8,
) {
  if (
    (a.x >= 0 && a.x <= w && a.y >= 0 && a.y <= h) ||
    (b.x >= 0 && b.x <= w && b.y >= 0 && b.y <= h)
  )
    return true;
  return hullVisible(route(a, b, lane, loop, orbit), w, h, pad, 4);
}

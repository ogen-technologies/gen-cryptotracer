import type { ScreenPoint } from './draw.ts';
import { clamp, type ViewportArea, type XY } from './geometry.ts';
import { labelHeight, type labelPlacement } from './label-placement.ts';
import { minimumGroup, type Synthesis, type VisualGroup } from './visual-density.ts';

type Marker = { group: VisualGroup; x: number; y: number; width: number; height: number };
type Placement = ReturnType<typeof labelPlacement>;

const rgb = (r: number, g: number, b: number) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;

// Steel blue → electric blue → mint. Keep a dark background under numbers.
const tones = Array.from({ length: 101 }, (_, step) => {
  const t = step / 100;
  const low = Math.min(1, 2 * t), high = Math.max(0, 2 * t - 1);
  return {
    step,
    core: rgb(17 + 10 * low + 188 * high, 39 + 121 * low + 95 * high, 64 + 188 * low - 6 * high),
    rim: rgb(92 - 29 * t, 143 + 63 * low + 49 * high, 183 + 72 * low - 42 * high),
    badge: rgb(16, 39 + 36 * t, 63 + 22 * t),
    line: 1.15 + .85 * t,
    light: `${Math.round(30 * (1 - t))},${Math.round(118 + 137 * t)},${Math.round(255 - 69 * high)}`,
    radius: 6 + 8 * t,
    opacity: .94 * t,
  };
});
type Tone = typeof tones[number];

// Keep the relative size cue readable among direct neighbors, too.
function focusTone(tone: Tone, active: boolean, nearby?: boolean) {
  return active ? tones[100] : nearby ? tones[20 + Math.round(.8 * tone.step)] : tone;
}

// The synthesis owns an immutable array for every zoom level. Scale all groups
// together, before clipping, hiding labels or choosing which counts fit.
const scales = new WeakMap<VisualGroup[], Map<number, Tone>>();
function groupTones(groups: VisualGroup[]) {
  const cached = scales.get(groups);
  if (cached) return cached;
  const distinct = new Set<number>();
  for (const group of groups) distinct.add(group.members.length);
  const sizes = [...distinct].sort((a, b) => a - b);
  const last = sizes.length - 1, span = Math.log(sizes[last] / sizes[0]);
  const scale = new Map<number, Tone>();
  // Blend log distance with rank among distinct sizes so a single massive
  // branch cannot flatten every other difference. Ties always share a tone.
  sizes.forEach((size, rank) => {
    const level = last ? (rank / last + Math.log(size / sizes[0]) / span) / 2
      : .25 + .65 * (1 - Math.cbrt(minimumGroup / size));
    scale.set(size, tones[Math.round(level * (tones.length - 1))]);
  });
  scales.set(groups, scale);
  return scale;
}

function onPlot(p: ScreenPoint, plot: ViewportArea) {
  return p.alpha >= 0.24 && p.x >= plot.x && p.y >= plot.y &&
    p.x <= plot.x + plot.width && p.y <= plot.y + plot.height;
}

/** Hit testing only uses the markers actually painted in this frame. */
export class GroupMarkers {
  private markers: Marker[] = [];
  private halos = new Map<Tone, CanvasGradient>();
  private fade?: { start: number; old: Map<number, Tone>; entered: Set<number>; alpha: number };
  // A bounded set of unit gradients serves all dots and count badges. No
  // blurred shadows or gradient allocations in a steady pan.
  private glow(ctx: CanvasRenderingContext2D, tone: Tone, x: number, y: number, alpha: number, width = 0, height = 0, spread = 1) {
    if (!tone.opacity) return;
    let gradient = this.halos.get(tone);
    if (!gradient) {
      gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      gradient.addColorStop(0, `rgba(${tone.light},1)`);
      gradient.addColorStop(.28, `rgba(${tone.light},.76)`);
      gradient.addColorStop(.55, `rgba(${tone.light},.31)`);
      gradient.addColorStop(.8, `rgba(${tone.light},.07)`);
      gradient.addColorStop(1, `rgba(${tone.light},0)`);
      this.halos.set(tone, gradient);
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(tone.radius * spread + width * .7, tone.radius * spread + height * .7);
    ctx.globalAlpha = alpha * tone.opacity;
    ctx.fillStyle = gradient;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  clear() { this.markers.length = 0; this.fade = undefined; }
  zoom(from: Synthesis, to: Synthesis, start: number) {
    const old = new Map<number, Tone>(), entered = new Set<number>();
    const tones = groupTones(from.groups);
    for (const { group } of this.markers) {
      const id = group.anchor;
      if (to.groups[to.membership[id]]?.anchor !== id) old.set(id, tones.get(group.members.length)!);
    }
    for (const { anchor } of to.groups) {
      if (from.groups[from.membership[anchor]]?.anchor !== anchor) entered.add(anchor);
    }
    this.clear();
    if (old.size || entered.size) this.fade = { start, old, entered, alpha: 0 };
  }
  // Only decorative rings survive the change of scale. They never enter hit
  // testing and follow the current camera even during a rapid pinch.
  animate(ctx: CanvasRenderingContext2D, time: number, point: (id: number) => ScreenPoint, plot: ViewportArea) {
    const fade = this.fade;
    if (!fade) return false;
    const t = clamp((time - fade.start) / .15, 0, 1);
    if (t >= 1) { this.fade = undefined; return false; }
    fade.alpha = t * t * (3 - 2 * t);
    ctx.save();
    for (const [id, tone] of fade.old) {
      const p = point(id);
      if (!onPlot(p, plot)) continue;
      ctx.globalAlpha = (1 - fade.alpha) * .8;
      ctx.strokeStyle = tone.rim;
      ctx.lineWidth = tone.line;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3 + t * 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return true;
  }
  private opacity(group: VisualGroup, hover?: VisualGroup, neighbors?: ReadonlySet<number>) {
    if (group === hover) return 1;
    const alpha = this.fade?.entered.has(group.anchor) ? .35 + .65 * this.fade.alpha : 1;
    return neighbors && !neighbors.has(group.anchor) ? alpha * .45 : alpha;
  }
  at(point: XY) { return this.hit(point)?.group; }
  hit(point: XY) {
    for (let i = this.markers.length - 1; i >= 0; i--) {
      const m = this.markers[i];
      if (Math.abs(m.x - point.x) <= m.width / 2 + 2 && Math.abs(m.y - point.y) <= m.height / 2 + 2)
        return m;
    }
  }
  // Keep space for the two lines in either language, without measuring the DOM
  // during camera motion. Coordinates are relative to the visible map window.
  hintPosition(marker: Marker, plot: ViewportArea, placement: Placement,
    neighbors?: ReadonlySet<number>, points?: ScreenPoint[]) {
    const width = marker.group.members.length < 1000 ? 180 : 192, height = 50;
    if (plot.width < width || plot.height < height) return;
    const right = plot.x + plot.width - width, bottom = plot.y + plot.height - height;
    const x = clamp(marker.x - width / 2, plot.x, right);
    const y = clamp(marker.y - height / 2, plot.y, bottom);
    const dx = marker.width / 2 + 10, dy = marker.height / 2 + 10;
    const candidates = [
      { x, y: marker.y - dy - height },
      { x, y: marker.y + dy },
      { x: marker.x + dx, y },
      { x: marker.x - dx - width, y },
      { x: marker.x + dx, y: marker.y - dy - height },
      { x: marker.x - dx - width, y: marker.y - dy - height },
      { x: marker.x + dx, y: marker.y + dy },
      { x: marker.x - dx - width, y: marker.y + dy },
    ];
    // Keep the investigation visible even when no entirely empty box exists.
    // Penalise covering an incident shaft near the pointer, not just its end.
    let best = Infinity, pos: XY | undefined;
    for (const p of candidates) {
      if (p.x < plot.x || p.x > right || p.y < plot.y || p.y > bottom) continue;
      if (!placement.free(p.x, p.y, width, height, true)) continue;
      let cost = placement.free(p.x, p.y, width, height) ? 0 : 6;
      const covers = (x: number, y: number, w = 5, h = 5) =>
        x + w > p.x && x - w < p.x + width && y + h > p.y && y - h < p.y + height;
      if (neighbors && points) for (const id of neighbors) {
        const q = points[id], vx = q.x - marker.x, vy = q.y - marker.y;
        const t = Math.min(1, 35 / (Math.hypot(vx, vy) || 1));
        if (covers(q.x, q.y) || covers(marker.x + t * vx, marker.y + t * vy)) cost += 12;
        if (cost >= best) break;
      }
      if (cost < best) for (const m of this.markers) {
        if (covers(m.x, m.y, m.width / 2, m.height / 2)) cost++;
        if (cost >= best) break;
      }
      if (cost < best) { best = cost; pos = p; }
      if (!best) break;
    }
    if (pos) return { x: pos.x + width / 2 - plot.x, y: pos.y + height / 2 - plot.y, width };
  }
  paint(ctx: CanvasRenderingContext2D, groups: VisualGroup[], points: ScreenPoint[], plot: ViewportArea,
    placement: Placement, showCounts: boolean, hover?: VisualGroup, neighbors?: ReadonlySet<number>) {
    this.markers.length = 0;
    if (!groups.length) return;
    ctx.save();
    const scale = groupTones(groups);
    // When counts are off, skip text, label placement and badge hit boxes entirely.
    const dots = showCounts ? this.badges(ctx, groups, points, plot, placement, scale, hover, neighbors) : groups;
    const occupied = new Map<number, XY>();
    for (const group of dots) {
      const p = points[group.anchor];
      if (!onPlot(p, plot)) continue;
      const { x, y } = p;
      const tile = Math.floor(y / 6) * 65536 + Math.floor(x / 6);
      if (!placement.free(x - 3, y - 3, 6, 6)) continue;
      let overlaps = false;
      for (let dy = -1; dy <= 1 && !overlaps; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = occupied.get(tile + dy * 65536 + dx);
        if (q && (q.x - x) ** 2 + (q.y - y) ** 2 < 36) { overlaps = true; break; }
      }
      if (overlaps) continue;
      occupied.set(tile, p);
      const active = group === hover;
      const nearby = neighbors?.has(group.anchor);
      const alpha = p.alpha * this.opacity(group, hover, neighbors);
      const tone = scale.get(group.members.length)!;
      this.markers.push({ group, x, y, width: 7, height: 7 });
      const spread = placement.crowded(p) ? .7 : 1;
      this.glow(ctx, focusTone(tone, active, nearby), x, y, alpha, 0, 0, active ? 1.15 : spread);
      ctx.beginPath();
      ctx.arc(x, y, active ? 4 : showCounts ? 2.4 : 2.8, 0, Math.PI * 2);
      ctx.globalAlpha = alpha;
      // An opaque centre and keyline mask the last pixels of every shaft.
      ctx.lineWidth = tone.line + 2.3;
      ctx.strokeStyle = '#091725';
      ctx.stroke();
      ctx.fillStyle = active ? '#ffffff' : tone.core;
      ctx.fill();
      ctx.strokeStyle = active ? '#ffffff' : nearby ? '#adfff6' : tone.rim;
      ctx.lineWidth = active || nearby ? 2 : tone.line;
      ctx.stroke();
    }
    ctx.restore();
  }
  private badges(ctx: CanvasRenderingContext2D, groups: VisualGroup[], points: ScreenPoint[], plot: ViewportArea,
    placement: Placement, scale: ReadonlyMap<number, Tone>, hover?: VisualGroup, neighbors?: ReadonlySet<number>) {
    ctx.font = '600 11px "IBM Plex Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const area = plot.width * plot.height;
    // At high density reserve more space between numbers. Dots remain
    // interactive even where a second capsule would obscure the timeline.
    const dense = groups.length > Math.max(60, area / 2400);
    const limit = Math.max(8, Math.floor(area / (dense ? 16000 : 8200)));
    const tileWidth = dense ? 106 : 62, tileHeight = dense ? 72 : 50;
    const occupied = new Set<number>();
    const spare: VisualGroup[] = [];
    let numbered = 0;
    for (const group of groups) {
      const p = points[group.anchor];
      if (!onPlot(p, plot)) continue;
      if (numbered >= limit) { spare.push(group); continue; }
      const text = String(group.members.length);
      const tile = Math.floor(p.y / tileHeight) * 65536 + Math.floor(p.x / tileWidth);
      const box = !occupied.has(tile) ? placement.place(p, 14 + text.length * 7, 0, 'group') : undefined;
      if (!box) { spare.push(group); continue; }
      occupied.add(tile);
      const active = hover === group;
      const nearby = neighbors?.has(group.anchor);
      const x = box.x + box.width / 2, y = box.y + labelHeight / 2;
      const width = box.width, height = labelHeight - 2;
      this.markers.push({ group, x, y, width, height });
      const tone = scale.get(group.members.length)!;
      const alpha = p.alpha * this.opacity(group, hover, neighbors);
      this.glow(ctx, focusTone(tone, active, nearby), x, y, alpha, width, height);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = active || nearby ? 2 : tone.line;
      ctx.strokeStyle = active ? '#ffffff' : nearby ? '#adfff6' : tone.rim;
      ctx.fillStyle = active ? '#235572' : tone.badge;
      ctx.beginPath();
      ctx.roundRect(x - width / 2, y - height / 2, width, height, height / 2);
      ctx.fill();
      ctx.stroke();
      numbered++;
      ctx.fillStyle = '#dbf5ff';
      ctx.fillText(text, x, y + 0.5);
    }
    return spare;
  }
}

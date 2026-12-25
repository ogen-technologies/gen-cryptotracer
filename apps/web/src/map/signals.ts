import { mapGroupId } from '../../../../packages/core/map-view.ts';
import type { MapSubject } from '../../../../packages/core/supervision.ts';
import type { Bookmark, BookmarkColor } from '../../../../packages/core/bookmarks.ts';
import type { MapNode } from './layout.ts';
import { projectedRadius, traceNode, type ScreenPoint } from './draw.ts';

export interface Decoration {
  node: MapNode;
  active: MapSubject[];
  marks: Bookmark[];
  colors: Map<BookmarkColor, number>;
}

export function signalLocator(visible: Map<string, MapNode>, individual: Map<string, number>, groups: boolean,
  hidden?: ReadonlyMap<string, string>) {
  return (subject: MapSubject) => hidden?.has(subject.id) ? undefined : visible.get(subject.id) ??
    (groups && !individual.has(subject.id) ? visible.get(mapGroupId(subject)) : undefined);
}

export function projectBookmarks(locate: ReturnType<typeof signalLocator>, marks: Bookmark[]) {
  const result = new Map<string, Decoration>();
  for (const mark of marks) {
    const node = locate(mark);
    if (!node) continue;
    let entry = result.get(node.data.id);
    if (!entry) {
      entry = { node, active: [], marks: [], colors: new Map() };
      result.set(node.data.id, entry);
    }
    entry.marks.push(mark);
    entry.colors.set(mark.color, (entry.colors.get(mark.color) ?? 0) + 1);
  }
  return result;
}

export function projectSignals(locate: ReturnType<typeof signalLocator>, bookmarks: Map<string, Decoration>, active: MapSubject[]) {
  if (!active.length) return bookmarks;
  const result = new Map(bookmarks);
  for (const subject of active) {
    const node = locate(subject);
    if (!node) continue;
    const id = node.data.id;
    let entry = result.get(id);
    if (!entry || !entry.active.length) {
      entry = { node, marks: entry?.marks ?? [], colors: entry?.colors ?? new Map(), active: [] };
      result.set(id, entry);
    }
    entry.active.push(subject);
  }
  return result;
}

const activeColor = '#ccff48';

function badge(ctx: CanvasRenderingContext2D, label: string, color: string, x: number, y: number) {
  ctx.font = 'bold 11px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.max(15, ctx.measureText(label).width + 6);
  ctx.fillStyle = '#172032';
  ctx.fillRect(x - width / 2, y - 7, width, 14);
  ctx.fillStyle = color;
  ctx.fillText(label, x, y);
}

/** Only visible active nodes get a composited wave. The graph and marker canvas can stay idle. */
export function createSignalLayers(overlay: HTMLCanvasElement) {
  const live = document.createElement('div');
  const fixed = document.createElement('canvas');
  live.className = 'map-signal signal-live';
  live.style.color = activeColor;
  fixed.className = 'map-signal signal-marks';
  for (const layer of [live, fixed]) {
    layer.setAttribute('aria-hidden', 'true');
    layer.hidden = true;
  }
  overlay.after(live, fixed);
  const waves = new Map<string, HTMLSpanElement>();
  const travel = 17; // CSS pixels beyond the glyph in both projections.

  function positionWave(node: MapNode, p: ScreenPoint, startRadius: number) {
    let wave = waves.get(node.data.id);
    if (!wave) {
      wave = document.createElement('span');
      wave.className = 'signal-wave';
      wave.style.animationDelay = -(node.index % 8) * 150 + 'ms';
      waves.set(node.data.id, wave);
      live.append(wave);
    }
    wave.style.width = wave.style.height = 2 * startRadius + 'px';
    wave.style.translate = `${p.x - startRadius}px ${p.y - startRadius}px`;
    wave.style.setProperty('--wave-spread', String(1 + travel / startRadius));
    wave.style.setProperty('--node-alpha', String(p.alpha));
  }

  function paint(
    entries: Map<string, Decoration>,
    screen: ScreenPoint[],
    width: number,
    height: number,
    dpr: number,
    density: number,
    selected: number,
  ) {
    const visible = new Set<string>();
    let ctx: CanvasRenderingContext2D | null = null;
    let drawn = 0;
    let marked = 0;
    for (const entry of entries.values()) {
      const n = entry.node;
      const p = screen[n.index];
      if (!p || p.alpha < 0.1) continue;
      const radius = projectedRadius(n, p, density, selected);
      const startRadius = Math.max(6, radius + 1.5);
      const margin = Math.max(32, startRadius + travel + 4);
      if (p.x < -margin || p.x > width + margin || p.y < -margin || p.y > height + margin) continue;
      if (entry.active.length) {
        positionWave(n, p, startRadius);
        visible.add(n.data.id);
      }
      if (drawn === 0) {
        if (fixed.width !== Math.round(width * dpr)) fixed.width = Math.round(width * dpr);
        if (fixed.height !== Math.round(height * dpr)) fixed.height = Math.round(height * dpr);
        ctx = fixed.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, width, height);
        }
      }
      drawn++;
      if (!ctx) continue;
      ctx.globalAlpha = p.alpha;
      if (entry.active.length) {
        ctx.fillStyle = ctx.shadowColor = activeColor;
        ctx.shadowBlur = 4 * dpr;
        traceNode(ctx, n.glyph, p, Math.max(3, radius));
        ctx.fill();
        ctx.shadowBlur = 0;
      }
      if (entry.marks.length) {
        marked++;
        const ring = Math.max(6, radius) + 10;
        const markColor = entry.colors.size > 1 ? '#d9e3ed' : entry.marks[0].color;
        ctx.shadowColor = markColor;
        ctx.shadowBlur = 7;
        if (!entry.active.length) {
          ctx.fillStyle = markColor + 'd4';
          traceNode(ctx, n.glyph, p, radius);
          ctx.fill();
        }
        ctx.lineWidth = 1.6;
        let start = -Math.PI / 2;
        for (const [color, count] of entry.colors) {
          const end = start + 2 * Math.PI * count / entry.marks.length;
          ctx.strokeStyle = color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, ring, start, end);
          ctx.stroke();
          start = end;
        }
        ctx.shadowBlur = 0;
        const label = '★' + (n.data.count && entry.marks.length > 1 ? entry.marks.length : '');
        badge(ctx, label, markColor, p.x - ring, p.y - ring + 2);
      }
      if (n.data.count && entry.active.length) {
        const offset = Math.max(6, radius) + 5;
        badge(ctx, String(entry.active.length), activeColor, p.x + offset, p.y - offset + 2);
      }
    }
    for (const [id, wave] of waves) {
      if (visible.has(id)) continue;
      wave.remove();
      waves.delete(id);
    }
    live.hidden = waves.size === 0;
    live.dataset.count = String(waves.size);
    fixed.hidden = !ctx;
    fixed.dataset.count = String(marked);
  }
  return {
    paint,
    setPaused(paused: boolean) { live.toggleAttribute('data-paused', paused); },
    dispose() {
      waves.clear();
      live.remove();
      fixed.remove();
    },
  };
}

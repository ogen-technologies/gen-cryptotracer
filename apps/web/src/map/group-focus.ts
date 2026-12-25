import { linkHalfWidth } from './arrows.ts';
import { drawLinkHeads, projectedRadius, type ScreenPoint } from './draw.ts';
import { linkBorn, progress, route, type FrameData, type ViewportArea } from './geometry.ts';
import { linkColor, type Layout } from './layout.ts';
import type { RenderView, Synthesis, VisualGroup } from './visual-density.ts';

export function groupFocus(scene: Synthesis, group: VisualGroup) {
  const paths = scene.adjacent.get(group.anchor);
  if (!paths?.length) return;
  const neighbors = new Set<number>();
  for (const path of paths) neighbors.add(path.a === group.anchor ? path.b : path.a);
  return { paths, neighbors, membership: scene.membership };
}

/** Hover lives on the overlay. The GPU and the selected investigation stay untouched. */
export function drawGroupFocus(ctx: CanvasRenderingContext2D, focus: NonNullable<ReturnType<typeof groupFocus>>,
  plot: ViewportArea, layout: Layout, view: RenderView, point: (id: number) => ScreenPoint,
  frames: FrameData, time: number, density: number, selected: number) {
  ctx.save();
  ctx.fillStyle = '#09152455';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  const strength = Math.min(1, Math.max(.5, Math.sqrt(10 / focus.paths.length)));
  for (let i = focus.paths.length - 1; i >= 0; i--) {
    const path = focus.paths[i], link = path.sources[0];
    if (progress(time, linkBorn(frames, link)) < .78) continue;
    const curve = route(point(path.a), point(path.b), path.lane, false, !!layout.orbital);
    const half = Math.max(.4 + .6 * strength, linkHalfWidth(link, density, selected, view.path));
    ctx.globalAlpha = (link.flow?.muted ? .54 : .97) * strength;
    ctx.beginPath();
    ctx.moveTo(curve.a.x, curve.a.y);
    ctx.bezierCurveTo(curve.b.x, curve.b.y, curve.c.x, curve.c.y, curve.d.x, curve.d.y);
    ctx.strokeStyle = '#081423cc';
    ctx.lineWidth = 2 * half + 2;
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle = linkColor(link, view);
    ctx.lineWidth = 2 * half;
    if (!(link.flow?.pair.events ?? link.data.count)) ctx.setLineDash([4, 4]);
    else if (link.flow?.unmeasured) ctx.setLineDash([1.5, 3.5]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (view.family !== 'relations' && (strength === 1 || !view.ink?.hidden.has(link)))
      drawLinkHeads(ctx, link, curve, half);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#b3fff5';
  for (const id of focus.neighbors) {
    if (focus.membership[id] >= 0) continue; // GroupMarkers paints its own focus.
    const p = point(id);
    if (p.alpha < .24) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(4, projectedRadius(layout.nodes[id], p, density, selected) + 2), 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}

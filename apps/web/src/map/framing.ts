import { fitScale, frameSize, maxFitScale, project, projection, type Camera, type PlanMetrics, type ViewportArea } from './geometry.ts';
import type { Layout, MapNode } from './layout.ts';

export type LiveMetrics = PlanMetrics & { orbitExtent: number };
export type Spacing = { horizontal: number; vertical: number };

// Keep the scale of a live project stable, without retaining its old nodes,
// receipts, spatial index or worker buffers. Chronology uses its current axis.
export function liveMetrics(layout: Layout): LiveMetrics | undefined {
  if (!layout.anchors || layout.timeAxis) return;
  const { orbital, extentX, extentY, aspect, orbitExtent } = layout;
  return { orbital, extentX, extentY, aspect, orbitExtent, nodes: { length: layout.nodes.length } };
}

export function adjustCenter(camera: Camera, before: Spacing, after: Spacing, transition?: { from: number[]; to: number[] }) {
  const x = after.horizontal / before.horizontal, y = after.vertical / before.vertical;
  camera.dx *= x;
  camera.dy *= y;
  if (transition) for (const pose of [transition.from, transition.to]) {
    pose[1] *= x;
    pose[2] *= y;
  }
}

/** A deliberate focus can use the space alongside an editor. Opening or editing
 * the same tool never changes the existing camera. */
export function focusArea(plot: ViewportArea, blocked: readonly ViewportArea[]) {
  if (!blocked.length) return plot;
  const right = plot.x + plot.width, bottom = plot.y + plot.height;
  const obstacles = blocked.map(b => ({
    left: b.x - 6, top: b.y - 6, right: b.x + b.width + 6, bottom: b.y + b.height + 6,
  })).filter(b => b.left < right && b.right > plot.x && b.top < bottom && b.bottom > plot.y)
    .sort((a, b) => a.top - b.top);
  if (!obstacles.length) return plot;
  // There are only a few floating tools. Try the horizontal spans between
  // their boundaries, then sweep down each span. This avoids order-dependent
  // cropping when a second tool covers the first tool's largest free side.
  const starts = [plot.x, ...obstacles.map(b => b.right)];
  const ends = [right, ...obstacles.map(b => b.left)];
  let box = plot, best = 0;
  for (const x of starts) for (const end of ends) {
    const width = end - x;
    if (width < 80) continue;
    let y = plot.y;
    const consider = (until: number) => {
      const height = until - y;
      if (height < 50 || width * height <= best) return;
      box = { x, y, width, height };
      best = width * height;
    };
    for (const b of obstacles) {
      if (b.left >= end || b.right <= x) continue;
      consider(b.top);
      y = Math.max(y, b.bottom);
    }
    consider(bottom);
  }
  return box;
}

export function projectedFrame(
  layout: Layout, nodes: MapNode[], plot: { width: number; height: number }, spacing: Spacing,
  camera: Camera, inverseDistance: number, proof: boolean, exact: boolean, limit = maxFitScale,
) {
  const { width, height } = plot;
  if (!nodes.length || !exact)
    return { target: fitScale(layout, width, height, spacing.vertical, spacing.horizontal), dx: 0, dy: 0 };
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  const axes = projection(0, 0, 1, { ...camera, dx: 0, dy: 0, zoom: 1 },
    spacing.vertical, inverseDistance, spacing.horizontal);
  for (const n of nodes) {
    // View membership comes from the worker. The renderer owns the actual placements.
    const p = project(layout.nodes[n.index].point, axes);
    xmin = Math.min(xmin, p.x);
    xmax = Math.max(xmax, p.x);
    ymin = Math.min(ymin, p.y);
    ymax = Math.max(ymax, p.y);
  }
  const frame = frameSize(width, height, proof);
  const target = Math.min(limit, frame.width / Math.max(0.001, xmax - xmin), frame.height / Math.max(0.001, ymax - ymin));
  return { target, dx: (-(xmax + xmin) * target) / 2, dy: (-(ymax + ymin) * target) / 2 };
}

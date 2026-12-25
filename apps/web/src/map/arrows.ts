import { onCurve, type Curve, type XY } from './geometry.ts';
import { onSelectedPath, type Link } from './layout.ts';

// Screen-space dimensions are shared with the instanced edge shader.
const arrowScale = 1.2;
export const edgeStroke = {
  thinHalfWidth: 0.43, fullHalfWidth: 0.82, adjacentHalfWidth: 1.35, pathHalfWidth: 2.05,
  minFlowScale: 0.4,
};
export const flowArrow = {
  headScale: 0.65 * arrowScale,
  standardLength: 7.5 * arrowScale, standardTip: 4.5 * arrowScale, standardHalfWidth: 2.45 * arrowScale,
  standardAt: 0.67, standardMinSpan: 25,
  minSpan: 21, baseLength: 14, widthFactor: 1.5, spanFraction: 0.29,
  tipFraction: 0.58, halfWidth: 0.44, singleAt: 0.59, doubleAt: 0.68,
  wingClearance: 2, wingStrokeRatio: 1.75, maxHeadLength: 24,
  singleSpanLimit: 0.4, doubleSpanLimit: 0.32, outlineWidth: 1.1,
  opacity: 0.9, peripheralOpacity: 0.48,
};
export const arrowPadding = flowArrow.maxHeadLength;

export function linkHalfWidth(link: Link, density: number, selected: number, path: Set<number>) {
  const adjacent = link.a === selected || link.b === selected;
  const base = onSelectedPath(link, path) ? edgeStroke.pathHalfWidth : adjacent ? edgeStroke.adjacentHalfWidth :
    edgeStroke.thinHalfWidth + (edgeStroke.fullHalfWidth - edgeStroke.thinHalfWidth) * density;
  const scale = edgeStroke.minFlowScale + (1 - edgeStroke.minFlowScale) * density;
  return Math.max(base, (link.flow?.width ?? 0) * scale);
}

export function linkDirections(link: Link) {
  return (link.flow?.pair.events ?? link.data.count) ? (link.flow?.arrows ?? 1) : 0;
}

export function arrowAt(measured: boolean, directions: number) {
  return !measured ? flowArrow.standardAt : directions === 3 ? flowArrow.doubleAt : flowArrow.singleAt;
}

export function arrowHead(curve: Curve, span: number, width: number, arrows: number, backward: boolean, strokeHalfWidth: number) {
  if (!(arrows & (backward ? 2 : 1)) || span < (width >= 0 ? flowArrow.minSpan : flowArrow.standardMinSpan)) return;
  const at = arrowAt(width >= 0, arrows);
  const t = backward ? 1 - at : at, s = 1 - t;
  const { a, b, c, d } = curve;
  const dx = s * s * (b.x - a.x) + 2 * s * t * (c.x - b.x) + t * t * (d.x - c.x);
  const dy = s * s * (b.y - a.y) + 2 * s * t * (c.y - b.y) + t * t * (d.y - c.y);
  const norm = Math.hypot(dx, dy) * (backward ? -1 : 1);
  if (!norm) return;
  const nominal = width < 0 ? flowArrow.standardLength : flowArrow.headScale * Math.min(
    flowArrow.baseLength + width * flowArrow.widthFactor, span * flowArrow.spanFraction,
  );
  const aspect = width < 0 ? flowArrow.standardHalfWidth / flowArrow.standardLength : flowArrow.halfWidth;
  // Keep the wings outside the stroke, even when a short bidirectional edge limits the length.
  const half = Math.min(flowArrow.maxHeadLength * aspect,
    Math.max(nominal * aspect, strokeHalfWidth * flowArrow.wingStrokeRatio + flowArrow.wingClearance));
  const length = Math.min(half / aspect, span * (arrows === 3 ? flowArrow.doubleSpanLimit : flowArrow.singleSpanLimit));
  const tip = length * (width < 0 ? flowArrow.standardTip / flowArrow.standardLength : flowArrow.tipFraction);
  return {
    point: onCurve(curve, t), dx: dx / norm, dy: dy / norm,
    length, tip, half,
  };
}
export function hitsArrow(p: XY, head: ReturnType<typeof arrowHead>) {
  if (!head) return false;
  const x = p.x - head.point.x, y = p.y - head.point.y;
  const behindTip = head.tip - (x * head.dx + y * head.dy);
  return behindTip >= 0 && behindTip <= head.length &&
    Math.abs(y * head.dx - x * head.dy) <= head.half * behindTip / head.length + 1;
}

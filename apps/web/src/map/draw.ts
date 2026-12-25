import { strokeVisibility, type RenderView, type VisualGroup } from './visual-density.ts';
import { displayedRoute } from './visual-links.ts';
import { translate } from '../locales/messages.ts';
import { drawTimeGrid } from './time-axis.ts';
import { arrowHead, flowArrow, linkDirections, linkHalfWidth } from './arrows.ts';
import { labelHeight, labelPlacement, type LabelBox } from './label-placement.ts';
import { chains, short } from '../../../../packages/core/model.ts';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';
import { paths } from '../ui/icon-paths.ts';
import { nodeLabel } from '../locales/format.ts';
import {
  clamp,
  onCurve,
  progress,
  project,
  route,
  type Curve,
  type FrameData,
  type Projection,
  type ViewportArea,
  type XY,
} from './geometry.ts';
import {
  colors,
  contextColor,
  contextLinkOpacity,
  contextNodeOpacity,
  focusedNodeOpacity,
  glyphNames,
  hasMapName,
  linkColor,
  linkOpacity,
  mutedNode,
  onSelectedPath,
  orbitNodeOpacity,
  type Layout,
  type Link,
  type MapNode,
  type MapView,
} from './layout.ts';
export interface ScreenPoint extends XY {
  alpha: number;
  depth: number;
  magnification: number;
}
export function projectedRadius(n: MapNode, p: ScreenPoint, density: number, selected: number) {
  const scale = n.radius >= 7 || selected === n.index ? 1 : density;
  return n.radius * p.magnification * (0.48 + 0.52 * p.alpha) * scale;
}
export function guides(
  ctx: CanvasRenderingContext2D,
  v: Projection,
  layout: Layout,
  focus: number,
  area: ViewportArea,
  labels: boolean,
  blocked: readonly ViewportArea[] = [],
) {
  if (!layout.nodes.length) return;
  if (layout.timeAxis) return drawTimeGrid(ctx, v, layout.timeAxis, area);
  if (layout.orbital) {
    const node = layout.nodes[focus] ?? layout.nodes[layout.root],
      r = node.shellRadius;
    if (!r) return;
    const c = node.point;
    ctx.strokeStyle = '#506b8248';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 6]);
    for (let axis = 0; axis < 3; axis++) {
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const a = (i * Math.PI) / 32,
          u = Math.cos(a) * r,
          w = Math.sin(a) * r;
        const p = project(
          {
            x: c.x + (axis === 1 ? 0 : u),
            y: c.y + (axis === 0 ? 0 : axis === 1 ? u : w),
            z: c.z + (axis === 2 ? 0 : w),
          },
          v,
        );
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    return;
  }
  const max = Math.min(8, Math.ceil(layout.extentX / layout.levelWidth));
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 7]);
  ctx.strokeStyle = '#27394f';
  for (let i = -max; i <= max; i++) {
    const a = project({ x: i * layout.levelWidth, y: -layout.extentY - 38, z: 0 }, v),
      b = project({ x: i * layout.levelWidth, y: layout.extentY + 38, z: 0 }, v);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  if (
    labels &&
    v.cosY > 0.88 &&
    v.cosP > 0.8 &&
    Math.abs(v.cx - area.x - area.width / 2) < 20 &&
    area.width > 340
  ) {
    ctx.fillStyle = '#97acc3';
    ctx.font = '11px "Instrument Sans", sans-serif';
    ctx.textBaseline = 'top';
    const placement = labelPlacement(area, blocked);
    if (placement.free(area.x + 7, area.y + 2, 120, 14) && layout.nodes.some((n) => n.side < 0))
      ctx.fillText(translate('Branches entrantes'), area.x + 7, area.y + 2);
    if (placement.free(area.x + area.width - 127, area.y + 2, 120, 14) && layout.nodes.some((n) => n.side > 0)) {
      ctx.textAlign = 'right';
      ctx.fillText(translate('Branches sortantes'), area.x + area.width - 7, area.y + 2);
      ctx.textAlign = 'left';
    }
  }
}
export function drawLinkHeads(ctx: CanvasRenderingContext2D, link: Link, curve: Curve, halfStroke: number) {
  const directions = linkDirections(link);
  if (!directions) return;
  const span = link.a === link.b ? 72 : Math.hypot(curve.d.x - curve.a.x, curve.d.y - curve.a.y);
  for (const backward of [false, true]) {
    const head = arrowHead(curve, span, link.flow?.width ?? -1, directions, backward, halfStroke);
    if (!head) continue;
    ctx.save();
    ctx.transform(head.dx, head.dy, -head.dy, head.dx, head.point.x, head.point.y);
    ctx.beginPath();
    ctx.moveTo(head.tip, 0);
    ctx.lineTo(head.tip - head.length, head.half);
    ctx.lineTo(head.tip - head.length, -head.half);
    ctx.closePath();
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = '#0b1621';
    ctx.lineWidth = 2 * Math.min(flowArrow.outlineWidth, halfStroke);
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }
}

export function drawFallback(
  ctx: CanvasRenderingContext2D,
  view: RenderView,
  points: ScreenPoint[],
  motion: FrameData,
  time: number,
  selected: number,
  starts: number[],
  density: number,
  vertices: MapNode[],
  orbit = false,
  backgroundLinkOpacity = 1,
  replay = false,
) {
  const markers: { link: Link; curve: Curve; halfStroke: number; color: string; alpha: number }[] = [];
  for (let i = 0; i < view.links.length; i++) {
    const l = view.links[i],
      path = displayedRoute(l, view.ink?.routes),
      a = points[path.a],
      b = points[path.b],
      flow = progress(time, starts[i]);
    if (flow < 0.01) continue;
    const adjacent = l.a === selected || l.b === selected,
      onPath = onSelectedPath(l, view.path),
      c = route(a, b, path.lane, path.a === path.b, orbit),
      reverse = l.tree && motion.nodes[l.a].born > motion.nodes[l.b].born;
    const color = linkColor(l, view);
    ctx.strokeStyle = color;
    const strong = view.ink?.strong.has(l);
    const emphasis = strokeVisibility(view.ink, l) * (l.flow?.muted ? contextLinkOpacity : 1) *
      (adjacent || onPath || strong ? 1 : l.flow ? Math.sqrt(backgroundLinkOpacity) : backgroundLinkOpacity);
    ctx.globalAlpha = emphasis *
      (selected < 0 ? linkOpacity(l, vertices) : onPath ? 1 : adjacent ? 0.96 : 0.13) *
      Math.min(1, flow * 3);
    if (strong) ctx.globalAlpha = Math.max(ctx.globalAlpha, 0.74 * emphasis * Math.min(1, flow * 3));
    const halfStroke = linkHalfWidth(l, density, selected, view.path);
    ctx.lineWidth = 2 * halfStroke;
    const eventCount = l.flow?.pair.events ?? l.data.count;
    ctx.setLineDash(!eventCount ? [4, 4] : l.flow?.unmeasured ? [1.5, 3.5] : []);
    ctx.beginPath();
    if (flow >= 1) {
      ctx.moveTo(c.a.x, c.a.y);
      ctx.bezierCurveTo(c.b.x, c.b.y, c.c.x, c.c.y, c.d.x, c.d.y);
    } else
      for (let j = 0; j <= 20; j++) {
        const p = onCurve(c, (reverse ? 1 - flow : 0) + (flow * j) / 20);
        if (j) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
    ctx.stroke();
    if (!replay && view.family !== 'relations' && flow >= 0.78 && linkDirections(l) && !view.ink?.hidden.has(l)) {
      const opacity = selected < 0 || adjacent || onPath ? flowArrow.opacity : flowArrow.peripheralOpacity;
      const alpha = Math.max(ctx.globalAlpha, emphasis * opacity * (l.flow ? 1 : density));
      markers.push({ link: l, curve: c, halfStroke, color, alpha });
    }
  }
  // Paint directions above every shaft, including strokes from later, crossing edges.
  ctx.setLineDash([]);
  for (const marker of markers) {
    ctx.fillStyle = marker.color;
    ctx.globalAlpha = marker.alpha;
    drawLinkHeads(ctx, marker.link, marker.curve, marker.halfStroke);
  }
  const ordered = orbit
    ? [...view.nodes].sort((a, b) => points[a.index].depth - points[b.index].depth)
    : view.nodes;
  for (const n of ordered) {
    const p = points[n.index];
    if (!p.alpha) continue;
    const r = projectedRadius(n, p, density, selected);
    const overview = orbit ? orbitNodeOpacity(n) : 1;
    const muted = mutedNode(n, view.spectrumNodes);
    ctx.globalAlpha = p.alpha * (muted ? contextNodeOpacity : 1) *
      (selected < 0 ? overview : selected === n.index ? 1 : focusedNodeOpacity(n, view));
    ctx.fillStyle = ctx.strokeStyle = ctx.shadowColor = muted ? contextColor : n.color;
    ctx.shadowBlur = 6 * density;
    traceNode(ctx, n.glyph, p, r);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
}

export function traceNode(ctx: CanvasRenderingContext2D, glyph: number, p: XY, r: number) {
  ctx.beginPath();
  if (glyph === 0) ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  else if (glyph === 2) ctx.rect(p.x - r * 0.8, p.y - r * 0.8, r * 1.6, r * 1.6);
  else {
    const sides = glyph === 1 ? 4 : glyph === 3 ? 3 : 6;
    for (let j = 0; j < sides; j++) {
      const t = (j * Math.PI * 2) / sides - Math.PI / 2,
        x = p.x + Math.cos(t) * r,
        y = p.y + Math.sin(t) * r;
      if (j) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.closePath();
  }
}

let tagIcon: Path2D | undefined;
export function annotations(
  ctx: CanvasRenderingContext2D,
  nodes: MapNode[],
  points: ScreenPoint[],
  root: number,
  selected: number,
  hovered: MapNode | undefined,
  metrics: Map<string, number>,
  area: ViewportArea,
  visibleCount: number,
  example = false,
  visible: (index: number) => boolean = () => true,
  labels = true,
  planZoom?: number,
  tags?: ReadonlyMap<string, LayerTag[]>,
  spectrum?: Uint8Array,
  wallets?: Uint8Array,
  anchorNames?:ReadonlyMap<string,string[]>,
  blocked?: readonly ViewportArea[],
  groups?: readonly VisualGroup[],
) {
  const placement = labelPlacement(area, blocked);
  if (groups) for (const group of groups) {
    const p = points[group.anchor];
    if (p.alpha >= 0.24 && p.x >= area.x && p.x <= area.x + area.width && p.y >= area.y && p.y <= area.y + area.height)
      placement.reserveGroup(p);
  }
  ctx.font = '11px "IBM Plex Mono", monospace';
  ctx.textBaseline = 'middle';
  const addressLimit = clamp(Math.round(area.width / 105), 3, 12);
  const roomForAddresses = visibleCount < 80 || visibleCount * 1500 <= area.width * area.height;
  // At the Plan overview reserve the label space for identities. Reveal addresses progressively
  // as the investigator zooms in, independently of how many public names were placed.
  const planLimit = planZoom === undefined ? 0 :
    Math.floor(addressLimit * clamp(Math.log2(Math.max(1, planZoom)) * 0.9, 0, 3));
  let addresses = 0;
  const widthOf = (text: string) => {
    let w = metrics.get(text);
    if (w === undefined) {
      w = ctx.measureText(text).width + 14;
      metrics.set(text, w);
    }
    return w;
  };
  for (let i = hovered ? -1 : 0; i < nodes.length; i++) {
    const n = i < 0 ? hovered! : nodes[i];
    if (!visible(n.index) || (i >= 0 && n === hovered)) continue;
    const p = points[n.index];
    if (
      !p ||
      p.alpha < 0.7 ||
      p.x < area.x ||
      p.y < area.y ||
      p.x > area.x + area.width ||
      p.y > area.y + area.height
    )
      continue;
    const active = n.index === selected || n === hovered,
      isRoot = anchorNames?.size ? anchorNames.has(n.data.id) : n.index === root || !!n.data.seed;
    ctx.globalAlpha = spectrum?.[n.index] === 0 && !active ? 0.53 : 1;
    if (wallets?.[n.index]) {
      ctx.strokeStyle = '#65c9ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, n.radius + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (active || isRoot) {
      ctx.strokeStyle = isRoot ? colors.root : n.color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, n.radius + 4, 0, Math.PI * 2);
      ctx.stroke();
      if (isRoot) {
        ctx.strokeStyle = '#d5d6b877';
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, n.radius + 9, (i * Math.PI) / 2 + 0.24, (i * Math.PI) / 2 + 0.8);
          ctx.stroke();
        }
      }
    }
    if (!labels) continue;
    const identified = hasMapName(n.data);
    const nodeTags = tags?.get(n.data.id);
    const tag = nodeTags?.[0];
    const named = isRoot || active || identified || !!tag;
    if (!named) {
      if (planZoom === undefined ? placement.count >= addressLimit : addresses >= planLimit) continue;
      if (!roomForAddresses && !n.data.count && (planZoom === undefined || planZoom < 2)) continue;
    }
    const name = n.data.count || identified ? nodeLabel(n.data, example) : '';
    const text = isRoot
      ? [anchorNames?.get(n.data.id)?.join(' · ') || (anchorNames?.size || groups?.length ? '' : translate('Point d’enquête')), name || (!anchorNames?.has(n.data.id) ? short(n.data.value) : '')].filter(Boolean).join(' · ')
      : active
        ? (name || translate(glyphNames[n.glyph])) +
          ' · ' +
          (n.data.count ? chains[n.data.chain].symbol : short(n.data.value))
        : name || chains[n.data.chain].symbol + ' ' + short(n.data.value);
    // Reserve one collision box for the private tag and the public identity.
    // A name acquired later can share the label without displacing the investigator's choice.
    const caption = tag && !isRoot && !active && !identified ? '' : text;
    let tagText = tag?.title ?? '';
    if (tagText.length > 32) {
      const letters = Array.from(tagText);
      if (letters.length > 32) tagText = letters.slice(0, 31).join('') + '…';
    }
    if (nodeTags && nodeTags.length > 1) tagText += ' +' + (nodeTags.length - 1);
    const tagWidth = tag ? widthOf(tagText) + 13 : 0;
    const w = tagWidth + (caption ? widthOf(caption) : 0);
    const offset = isRoot ? 20 : 10;
    const box = placement.place(p, w, offset, active ? 'selected' : named ? 'name' : 'address');
    if (!box) continue;
    if (!named) addresses++;
    const { x, y, width } = box;
    connectLabel(ctx, p, box, offset + 2);
    ctx.fillStyle = tag && !caption ? tag.background : isRoot ? '#303630' : '#101d2eee';
    ctx.strokeStyle = isRoot ? '#9b9d76' : active ? n.color : '#35465b';
    ctx.beginPath();
    ctx.roundRect(x, y, width, labelHeight, 4);
    ctx.fill();
    const chip = Math.min(tagWidth, width * tagWidth / w);
    if (tag && caption) {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = tag.background;
      ctx.fillRect(x, y, chip, labelHeight);
      ctx.restore();
    }
    ctx.stroke();
    if (tag && chip > 14) {
      const withIcon = chip > 32;
      if (withIcon) {
        ctx.save();
        ctx.translate(x + 5, y + 4.5);
        ctx.scale(.45, .45);
        ctx.strokeStyle = tag.foreground;
        ctx.lineWidth = 2;
        ctx.stroke(tagIcon ??= new Path2D(paths.tag));
        ctx.restore();
      }
      const inset = withIcon ? 19 : 6;
      ctx.fillStyle = tag.foreground;
      ctx.fillText(tagText, x + inset, y + labelHeight / 2, chip - inset - 7);
    }
    if (caption && width - chip > 14) {
      ctx.fillStyle = isRoot ? '#fff7dd' : active ? '#ffffff' : '#c4d2e0';
      ctx.fillText(caption, x + chip + 7, y + labelHeight / 2, width - chip - 14);
    }
  }
  ctx.globalAlpha = 1;
  ctx.textBaseline = 'alphabetic';
  return placement;
}

function connectLabel(ctx: CanvasRenderingContext2D, anchor: XY, box: LabelBox, threshold: number) {
  const x = clamp(anchor.x, box.x, box.x + box.width);
  const y = clamp(anchor.y, box.y, box.y + labelHeight);
  if (Math.hypot(x - anchor.x, y - anchor.y) <= threshold) return;
  ctx.strokeStyle = '#71879a9c';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(x, y);
  ctx.stroke();
}

export function proofAmounts(
  ctx: CanvasRenderingContext2D,
  links: Link[],
  points: ScreenPoint[],
  orbital: boolean,
  area: ViewportArea,
  placement = labelPlacement(area),
) {
  ctx.save();
  ctx.font = '11px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const link of links) {
    const amount = link.data.annotation;
    if (!amount) continue;
    const curve = route(points[link.a], points[link.b], link.lane, link.a === link.b, orbital);
    const p = onCurve(curve, 0.5);
    if (p.x < area.x || p.x > area.x + area.width || p.y < area.y || p.y > area.y + area.height) continue;
    const text = amount.observed === amount.assigned ? amount.assigned : amount.assigned + ' / ' + amount.observed;
    const box = placement.place(p, ctx.measureText(text).width + 10, 4, 'amount');
    if (!box) continue;
    connectLabel(ctx, p, box, 2);
    ctx.fillStyle = '#112335ed';
    ctx.fillRect(box.x, box.y + 2, box.width, labelHeight - 4);
    ctx.fillStyle = amount.first ? '#d1c6ff' : '#a7ffe9';
    ctx.fillText(text, box.x + box.width / 2, box.y + labelHeight / 2, box.width - 10);
  }
  ctx.restore();
}

import { project, type Projection, type ViewportArea, type XY } from './geometry.ts';
import { upperBound, type ReplayIndex } from './replay-index.ts';
import {
  contextColor,
  contextLinkOpacity,
  contextNodeOpacity,
  linkColor,
  mutedNode,
  type Layout,
  type Link,
  type MapView,
} from './layout.ts';
import type { MapDisplay } from './map-props.ts';

const w = 156,
  h = 86,
  pad = 8;
/** Cache the whole layout in camera coordinates. Panning only redraws the viewport rectangle. */
export function createOverview(canvas: HTMLCanvasElement, onCenter: (p: XY) => void) {
  const ctx = canvas.getContext('2d')!,
    base = document.createElement('canvas'),
    ink = base.getContext('2d')!;
  base.width = canvas.width = w * 2;
  base.height = canvas.height = h * 2;
  const events = new AbortController();
  let last: Layout | undefined,
    orientation = '',
    ox = 0,
    oy = 0,
    scale = 1;
  let representatives: number[] = [];
  let priorSet: Set<number> | undefined, priorTime: ReplayIndex | undefined, priorParticipants = -1;
  let priorDisplay: MapDisplay | undefined;
  let priorFamily: MapView['family'];
  let priorSpectrum: Uint8Array | undefined;
  let priorLinks: Link[] | undefined, priorWallets: Uint8Array | undefined, priorEdges = -1;
  function draw(
    layout: Layout,
    v: Projection,
    area: ViewportArea,
    display: MapDisplay,
    view: MapView,
    visible: Set<number>,
    timeline?: ReplayIndex,
    count = 0,
  ) {
    if (canvas.hidden || !layout.nodes.length) return;
    const { links, spectrumNodes: spectrum, walletNodes: wallets } = view;
    const key = [v.cosY, v.sinY, v.cosP, v.sinP, v.spread, v.horizontal].join('/');
    const participants = timeline ? upperBound(timeline.nodeRanks, count) : 0;
    const edges = timeline ? upperBound(timeline.edgeRanks, count) : 0;
    if (
      links !== priorLinks || view.family !== priorFamily || wallets !== priorWallets || edges !== priorEdges ||
      last !== layout ||
      orientation !== key ||
      visible !== priorSet ||
      timeline !== priorTime ||
      participants !== priorParticipants ||
      priorSpectrum !== spectrum ||
      display.nodes !== priorDisplay?.nodes ||
      display.links !== priorDisplay?.links
    ) {
      priorLinks = links; priorFamily = view.family; priorWallets = wallets; priorEdges = edges;
      priorSet = visible;
      priorTime = timeline;
      priorParticipants = participants;
      priorDisplay = display;
      priorSpectrum = spectrum;
      if (last !== layout) {
        const members = layout.branchId ? view.nodes : layout.nodes;
        const step = Math.max(1, Math.ceil(members.length / 1200));
        const include = new Set([layout.root]);
        for(const a of layout.anchors??[]){const i=layout.index.get(a.node);if(i!==undefined)include.add(i);}
        for (let i = 0; i < members.length; i += step) {
          include.add(members[i].index);
          const parent = layout.orbital ? members[i].orbitParent : members[i].parent;
          if (parent >= 0) include.add(parent);
        }
        representatives = [...include];
      }
      last = layout;
      orientation = key;
      const axes = { ...v, cx: 0, cy: 0, scale: 1 };
      const sample = representatives.filter(i => visible.has(i) &&
        (!timeline || (timeline.nodeBorn[i] > 0 && timeline.nodeBorn[i] <= count)));
      const xy = new Map(sample.map((i) => [i, project(layout.nodes[i].point, axes)]));
      let x0 = 0,
        x1 = 0,
        y0 = 0,
        y1 = 0;
      for (const p of xy.values()) {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
      }
      scale = Math.min(
        (w - 2 * pad) / Math.max(x1 - x0, 1),
        (h - 2 * pad) / Math.max(y1 - y0, 1),
        1,
      );
      ox = w / 2 - ((x0 + x1) * scale) / 2;
      oy = h / 2 - ((y0 + y1) * scale) / 2;
      for (const p of xy.values()) {
        p.x = ox + p.x * scale;
        p.y = oy + p.y * scale;
      }
      ink.setTransform(2, 0, 0, 2, 0, 0);
      ink.clearRect(0, 0, w, h);
      ink.strokeStyle = '#415468';
      ink.lineWidth = 0.65;
      if (display.links) {
        const step = Math.max(1, Math.ceil(links.length / 1600));
        for (let i = 0; i < links.length; i += step) {
          const link = links[i], a = xy.get(link.a), b = xy.get(link.b);
          if (!a || !b) continue;
          if (timeline) {
            const born = link.replayIndex === undefined ? 0 : timeline.edgeBorn[link.replayIndex];
            if (!born || born > count) continue;
          }
          ink.globalAlpha = link.flow?.muted ? contextLinkOpacity : 0.8;
          ink.strokeStyle = linkColor(link, view);
          ink.beginPath(); ink.moveTo(a.x, a.y); ink.lineTo(b.x, b.y); ink.stroke();
        }
      }
      if (display.nodes)
        for (const [i, p] of xy) {
          const muted = mutedNode(layout.nodes[i], spectrum);
          ink.fillStyle = muted ? contextColor : layout.nodes[i].color;
          ink.globalAlpha = muted ? contextNodeOpacity : 1;
          ink.fillRect(p.x - 1, p.y - 1, 2, 2);
          if (wallets?.[i]) {
            ink.strokeStyle = '#65c9ff';
            ink.strokeRect(p.x - 1.65, p.y - 1.65, 3.3, 3.3);
          }
        }
      ink.globalAlpha = 1;
      const root = xy.get(layout.root);
      if (root && display.nodes) {
        const muted = mutedNode(layout.nodes[layout.root], spectrum);
        ink.globalAlpha = muted ? contextNodeOpacity : 1;
        ink.fillStyle = muted ? contextColor : '#fff7dd';
        ink.beginPath();
        ink.arc(root.x, root.y, 2.4, 0, Math.PI * 2);
        ink.fill();
        ink.globalAlpha = 1;
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const x0 = Math.max(1, ox + ((area.x - v.cx) * scale) / v.scale),
      y0 = Math.max(1, oy + ((area.y - v.cy) * scale) / v.scale);
    const x1 = Math.min(w - 1, ox + ((area.x + area.width - v.cx) * scale) / v.scale),
      y1 = Math.min(h - 1, oy + ((area.y + area.height - v.cy) * scale) / v.scale);
    if (x1 > x0 && y1 > y0) {
      ctx.strokeStyle = '#82eeef';
      ctx.fillStyle = 'rgba(68,194,203,.08)';
      ctx.lineWidth = 1;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    }
  }
  function locate(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    if (last && r.width && r.height)
      onCenter({
        x: (((e.clientX - r.left) * w) / r.width - ox) / scale,
        y: (((e.clientY - r.top) * h) / r.height - oy) / scale,
      });
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 0) {
        canvas.setPointerCapture(e.pointerId);
        locate(e);
      }
    },
    { signal: events.signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) locate(e);
    },
    { signal: events.signal },
  );
  return { draw, invalidate:()=>{orientation='';}, dispose: () => events.abort() };
}

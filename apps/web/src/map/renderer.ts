import { bindArrangement, type ArrangementTransform } from './arrange.ts';
import type { NodePosition, PositionChange } from '../../../../packages/core/project-layout.ts';
import { adjustCenter, focusArea, liveMetrics, projectedFrame, type LiveMetrics, type Spacing } from './framing.ts';
import { updateExtents } from './project-placement.ts';
import { regionalLocale, translate } from '../locales/messages.ts';
import { nodeLabel } from '../locales/format.ts';
import { kindNames, short, type GraphNode } from '../../../../packages/core/model.ts';
import { momentTypes, upperBound, type ReplayIndex } from './replay-index.ts';
import { createGpu } from './gpu.ts';
import { drawTimeAxis, timeAxisHeight } from './time-axis.ts';
import { annotations, drawFallback, drawLinkHeads, guides, projectedRadius, proofAmounts, type ScreenPoint } from './draw.ts';
import {
  advance,
  clamp,
  duration,
  emptyFrame,
  planAxes,
  initialCamera,
  maxFitScale,
  linkBorn,
  markerScale,
  progress,
  onCurve,
  project,
  projection,
  route,
  sample,
  type CameraMode,
  type Projection,
  type ViewportArea,
  type XY,
} from './geometry.ts';
import { bindGestures } from './gestures.ts';
import { hasMapName, linkColor, type Layout, type Link, type MapNode, type MapView, type Point } from './layout.ts';
import { mapGroupId } from '../../../../packages/core/map-view.ts';
import { createOverview } from './overview.ts';
import { createSignalLayers, type Decoration } from './signals.ts';
import { visitVisible, visibleCurve } from './visibility.ts';
import { GroupMarkers } from './group-markers.ts';
import { drawGroupFocus, groupFocus } from './group-focus.ts';
import { displayedRoute } from './visual-links.ts';
import { navigationThreshold, settleDelay } from './link-navigation.ts';
import { noSynthesis, prepareSynthesis, type RenderView, type Synthesis, type VisualGroup, type VisualStats } from './visual-density.ts';
import { EdgePicker } from './picking.ts';
import { arrowPadding, linkDirections, linkHalfWidth } from './arrows.ts';
import { defaultMapDisplay, type MapDisplay, type Props } from './map-props.ts';

import { type ViewPreferences, type CameraView } from '../workspace/preferences.ts';

export function createMapRenderer(
  host: HTMLDivElement,
  surface: HTMLCanvasElement,
  overlay: HTMLCanvasElement,
  hint: HTMLOutputElement,
  mini: HTMLCanvasElement,
  onNode: (n: GraphNode, gesture?: 'zoom') => void,
  safeArea: HTMLElement,
  caseId: string,
  onPair: (a: string, b: string, contextLink?: boolean, receipt?: string) => void,
  onClearSelection: () => void,
  onProof: ((id: string) => void) | undefined,
  { readCaseView, rememberCase }: Pick<ViewPreferences, 'readCaseView' | 'rememberCase'>,
  example = false,
  organize?: { commit:(changes:PositionChange[])=>void; selected:(ids:string[], keepSeeds:boolean)=>void;
    active:(value:boolean)=>void; close:()=>void; undo:()=>void; redo:()=>void },
  onOverlap?: (ids: string[], visual?: boolean) => void,
  onStats?: (stats: VisualStats) => void,
) {
  const ctx = overlay.getContext('2d')!;
  const signals = createSignalLayers(overlay);
  const noDecorations = new Map<string, Decoration>();
  let decorations = new Map<string, Decoration>();
  let tags: Props['tags'];
  let display = defaultMapDisplay;
  const motion = matchMedia('(prefers-reduced-motion: reduce)'),
    events = new AbortController();
  let gpu: ReturnType<typeof createGpu> = null,
    layout: Layout | undefined,
    view: MapView | undefined;
  let sourceLayout: Layout | undefined, optics: LiveMetrics | undefined;
  let detailScope = '', positionsReady = false;
  let storedPositions:NodePosition[]=[];
  let anchorNames=new Map<string,string[]>();
  const customized=new Set<number>(),customLinks=new Set<number>(),gpuChanges=new Set<number>();
  let incident:number[][]=[];
  let lastProjection: Projection | undefined;
  let drawn: RenderView | undefined, uploaded: MapView | undefined;
  let still: { source: RenderView; camera: string } | undefined;
  let visual: Synthesis | undefined, prepare: ReturnType<typeof prepareSynthesis> | undefined;
  let revealed: ReadonlySet<string> | undefined;
  let organizing = false, segments = 20;
  const markers = new GroupMarkers();
  const groupCount = document.createElement('strong');
  const groupAction = document.createElement('small');
  let hoverGroup: VisualGroup | undefined;
  let focus: ReturnType<typeof groupFocus>;
  let navigationTimer: ReturnType<typeof setTimeout> | undefined;
  let navigationTarget: XY | undefined;
  function endNavigation() {
    clearTimeout(navigationTimer);
    navigationTimer = undefined;
    navigationTarget = undefined;
  }
  function autoDensity() {
    return display.density === 'auto' && !timeline && !onProof && !choosing && !organizing;
  }
  function navigate(target?: XY) {
    if (autoDensity() && display.links && view && view.links.length >= navigationThreshold) {
      clearTimeout(navigationTimer);
      navigationTarget = target;
      navigationTimer = setTimeout(() => {
        endNavigation();
        schedule();
      }, settleDelay);
    }
    schedule();
  }
  let stats = noSynthesis;
  function resetDensity() {
    prepare = undefined;
    visual = undefined;
    focus = undefined;
    still = undefined;
    markers.clear();
  }
  function drawing(shape: Layout, source: MapView, projection: Projection, time: number, plot: ViewportArea): RenderView {
    // Arrangement, proof replay and selecting endpoints require exact individual geometry.
    const auto = autoDensity() && (display.nodes || display.links);
    if (auto && !prepare) {
      const protectedIds = new Set([...anchorNames.keys(), ...decorations.keys(), ...tags?.keys() ?? []]);
      if (revealed) for (const id of revealed) protectedIds.add(id);
      prepare = prepareSynthesis(shape, source, selected, protectedIds, display.nodes, display.links);
    }
    const moving = (navigationTimer !== undefined || transition || gestures.wheelAnchor) && source.links.length >= navigationThreshold;
    const next = auto ? prepare!(projection, moving && display.links
      ? { plot, target: gestures.wheelAnchor ?? navigationTarget, dpr, canvas: !gpu } : undefined) : undefined;
    if (next !== visual) {
      if (next && visual && next.groups !== visual.groups && !motion.matches && lastProjection?.scale !== projection.scale)
        markers.zoom(visual, next, time);
      else if (next?.groups !== visual?.groups) markers.clear();
      focus = undefined;
      visual = next;
    }
    // Transient paint budgets never change the case counters or filters.
    if (visual?.view.ink?.preview) return visual.view;
    const counts = visual?.stats ?? noSynthesis;
    if (counts !== stats && (counts.grouped !== stats.grouped || counts.groups !== stats.groups ||
        counts.omittedLinks !== stats.omittedLinks || counts.hiddenHeads !== stats.hiddenHeads ||
        counts.internalLinks !== stats.internalLinks || counts.bundledLinks !== stats.bundledLinks)) onStats?.(counts);
    stats = counts;
    return visual?.view ?? source;
  }
  let lastGpuPaint = -Infinity, lastGpuSelection = -1;
  let timeline: ReplayIndex | undefined, shown = 0, seekGeneration = -1;
  let inspectMoment: ((index: number) => void) | undefined;
  let pulses: { at: number; index: number }[] = [];
  const born = (id: number) => !timeline || (timeline.nodeBorn[id] > 0 && timeline.nodeBorn[id] <= shown);
  let replayScene: { index: ReplayIndex; source: MapView; shape: Layout; camera: string; view: MapView;
    nodeRanks: Uint32Array; linkRanks: Uint32Array; candidates: MapNode[]; edges: Link[] } | undefined;
  let linkIds = new Map<Link['data'], number>(),
    indexedLinks: Link[] | undefined,
    viewLinks = new Map<number, { link: Link; order: number }>(),
    nodeSet = new Set<number>();
  const replayLinks = new Map<number, Link>();
  let stamps = new Uint32Array(0),
    serial = 0;
  const movingNodes = new Set<number>(),
    movingLinks = new Set<number>();
  let frames = emptyFrame(),
    camera = initialCamera(),
    manual = false,
    plan = false,
    pan = false,
    choosing = false,
    scale = 1,
    density = 1;
  let width = 1,
    height = 1,
    dpr = 1,
    selected = -1, highlight = -1,
    hover = -1,
    at: XY | null = null,
    frame = 0,
    dead = false,
    suspended = false,
    visible = true;
  let framing = '',
    transition: { time: number; from: number[]; to: number[] } | undefined;
  let screen: ScreenPoint[] = [],
    priority: MapNode[] = [],
    starts: number[] = [];
  let labelRank = new Uint32Array(0);
  let labelCandidates: MapNode[] | undefined, rankedCandidates: MapNode[] = [];
  let priorLabels: MapNode[] | undefined, priorSpectrum: Uint8Array | undefined, spectrumLabels: MapNode[] = [];
  const metrics = new Map<string, number>();
  const picker = new EdgePicker();
  const preferences = readCaseView(caseId);
  let planSpacing = preferences.planSpacing / 100, planVertical = preferences.planVerticalSpacing / 100, overviewScale = 1;
  let pivot: Point | undefined,
    pivotId: string | undefined,
    keyboardNode = '',
    zoomGroup = '',
    zoomSum = 1,
    lastWheel = 0,
    zoomUsed = false;
  let pinchGroup: string | undefined;
  const overview = createOverview(mini, (p) => {
    manual = true;
    transition = undefined;
    camera.dx = -p.x * scale * camera.zoom;
    camera.dy = -p.y * scale * camera.zoom;
    remember();
    navigate();
  });
  const saved: Partial<Record<CameraMode, CameraView>> = onProof ? {} : { ...preferences.cameras };
  let cameraMode: CameraMode = 'orbit';
  let area = { x: 0, y: 0, width: 1, height: 1 };
  let blocked: readonly ViewportArea[] = [];
  const plotArea = (shape: Layout | undefined, box = area) => shape?.timeAxis
    ? { ...box, height: Math.max(1, box.height - timeAxisHeight(shape.timeAxis)) } : box;
  function opticalSpacing(shape: Layout, box = area) {
    if (shape.orbital) return { horizontal: 1, vertical: 1 };
    const plot = plotArea(shape, box);
    const axes = planAxes(shape.anchors && !shape.timeAxis ? optics ?? shape : shape, plot.width, plot.height, !!onProof);
    return { horizontal: planSpacing * axes.horizontal, vertical: planVertical * axes.vertical };
  }
  const center = () => ({ x: area.x + area.width / 2, y: area.y + plotArea(layout).height / 2 });
  function snapshot(): CameraView {
    // Capture the destination even if a panel is closed during a camera transition.
    const dest = transition?.to;
    const spacing = plan && layout ? opticalSpacing(layout) : undefined;
    return {
      camera: { ...camera, dx: dest?.[1] ?? camera.dx, dy: dest?.[2] ?? camera.dy },
      spread: spacing?.vertical,
      horizontal: spacing?.horizontal,
      scale: dest?.[0] ?? scale,
      overviewScale,
      manual,
      pivot,
      pivotId,
      framing,
    };
  }
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let returnCamera: CameraView | undefined;
  let pinned: { index: number; pixel: XY } | undefined;
  function flush() {
    clearTimeout(saveTimer);
    if (!layout?.nodes.length || onProof) return;
    if (!layout.branchId) saved[cameraMode] = snapshot();
    rememberCase(caseId, { planSpacing: Math.round(planSpacing * 100),
      planVerticalSpacing: Math.round(planVertical * 100), cameras: { ...saved } });
  }
  function remember() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 230);
  }
  function readArea() {
    const rect = safeArea.getBoundingClientRect(),
      box = host.getBoundingClientRect();
    const next = {
      x: rect.left - box.left,
      y: rect.top - box.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
    if (
      area.x === next.x &&
      area.y === next.y &&
      area.width === next.width &&
      area.height === next.height
    )
      return;
    gestures.stopWheel();
    if (manual && layout && plan) {
      // Preserve the world point at the center when a drawer or a resize changes the plot.
      adjustCenter(camera, opticalSpacing(layout), opticalSpacing(layout, next), transition);
    }
    area = next;
    if (!manual && !view?.temporal) frameView(false);
    schedule();
  }
  function inverseDistance() {
    return layout?.orbital ? 0.32 / (layout.branchId ? layout : optics ?? layout).orbitExtent : 0;
  }
  let hoverLink: Link | undefined,
    hoverFrame = 0;
  const wallTime = () => performance.now() / 1000;
  let frozenAt: number | undefined, pausedSeconds = 0;
  const now = () => (frozenAt ?? wallTime()) - pausedSeconds;
  function resumeMotion() {
    if (frozenAt === undefined) return;
    pausedSeconds += wallTime() - frozenAt;
    frozenAt = undefined;
    schedule();
  }
  function schedule() {
    if (!dead && !suspended && visible && !document.hidden && !frame)
      frame = requestAnimationFrame(draw);
  }
  function syncVisibility() {
    const paused = suspended || !visible || document.hidden;
    signals.setPaused(paused);
    if (paused) {
      gestures.stopWheel();
      endNavigation();
      cancelAnimationFrame(frame);
      frame = 0;
    } else schedule();
  }
  function setupGpu() {
    try {
      gpu = createGpu(surface);
    } catch (e) {
      gpu = null;
      console.warn('Carte WebGL indisponible.', e);
    }
    host.dataset.renderer = gpu ? 'webgl2' : 'canvas2d';
    surface.style.visibility = gpu ? 'visible' : 'hidden';
    uploaded = undefined;
    schedule();
  }
  function sortLabels() {
    if (!view || !layout) return;
    const scores = new Uint8Array(layout.nodes.length);
    for (const n of view.nodes)
      scores[n.index] = Number(n.index === selected) * 64 +
        Number(anchorNames.size ? anchorNames.has(n.data.id) : n.index === layout.root || !!n.data.seed) * 32 +
        Number(hasMapName(n.data) || tags?.has(n.data.id)) * 16 + Number(!!n.data.count) * 8 + Number(n.orbitRole === 'foreground') * 4;
    priority = [...view.nodes].sort(
      (a, b) =>
        scores[b.index] - scores[a.index] || b.neighbors - a.neighbors || a.level - b.level || a.index - b.index,
    );
    labelRank = new Uint32Array(layout.nodes.length);
    priority.forEach((node, i) => { labelRank[node.index] = i; });
    labelCandidates = priorLabels = undefined;
    priorSpectrum = undefined;
    rankedCandidates = [];
    spectrumLabels = [];
  }
  function visibleLabels(nodes: MapNode[]) {
    let candidates = priority;
    if (nodes.length * 3 < priority.length) {
      if (labelCandidates !== nodes) {
        labelCandidates = nodes;
        rankedCandidates = [...nodes].sort((a, b) => labelRank[a.index] - labelRank[b.index]);
      }
      candidates = rankedCandidates;
    }
    const mask = view?.spectrumNodes;
    if (!mask) {
      if (priorSpectrum) {
        priorLabels = priorSpectrum = undefined;
        spectrumLabels = [];
      }
      return candidates;
    }
    if (mask !== priorSpectrum || candidates !== priorLabels) {
      // Only repartition existing label priorities when a handle moves.
      const foreground: MapNode[] = [], context: MapNode[] = [];
      for (const n of candidates)
        (mask[n.index] || n.index === selected || n.index === layout?.root || n.data.seed ? foreground : context).push(n);
      spectrumLabels = foreground.concat(context);
      priorLabels = candidates; priorSpectrum = mask;
    }
    return spectrumLabels;
  }
  function clearHover() {
    hover = -1;
    hoverLink = undefined;
    hoverGroup = undefined;
    focus = undefined;
    hint.hidden = true;
    overlay.style.cursor = pan || plan ? 'move' : 'grab';
  }
  function nearest(p: XY, extra = 7) {
    if (!display.nodes) return -1;
    let best = -1,
      min = Infinity,
      depth = -Infinity,
      inside = false;
    if (drawn) picker.visitNodes(p, drawn.nodes, screen, n => {
      const xy = screen[n.index];
      if (!xy || xy.alpha < 0.24) return;
      const distance = (xy.x - p.x) ** 2 + (xy.y - p.y) ** 2;
      const radius = projectedRadius(n, xy, density, selected);
      const hit = distance <= radius * radius;
      if (distance > (radius + extra) ** 2) return;
      const closer =
        layout?.orbital && hit && inside
          ? xy.depth > depth || (xy.depth === depth && distance < min)
          : distance < min;
      if ((hit && !inside) || (hit === inside && closer)) {
        min = distance;
        depth = xy.depth;
        inside = hit;
        best = n.index;
      }
    });
    return best;
  }
  function groupAt(p: XY, nearestNode: number) {
    if (!display.nodes || !visual?.groups.length) return;
    if (nearestNode >= 0 && (nearestNode === layout?.root || nearestNode === selected ||
      layout?.nodes[nearestNode].data.seed || layout?.nodes[nearestNode].data.count)) {
      const xy = screen[nearestNode];
      if (Math.hypot(xy.x - p.x, xy.y - p.y) <= 8) return;
    }
    return markers.at(p);
  }
  function updateHover(refresh = false) {
    const preview = drawn?.ink?.preview;
    const keyboard = layout?.index.get(keyboardNode) ?? -1;
    const nearestNode = at ? (preview ? -1 : nearest(at))
      : display.nodes && nodeSet.has(keyboard) && born(keyboard) ? keyboard : -1;
    const cluster = at ? groupAt(at, nearestNode) : undefined;
    const node = cluster ? -1 : nearestNode;
    const candidate =
      !preview && display.links && at && !cluster && node < 0 && drawn
        ? picker.pick(
            at,
            drawn,
            screen,
            starts,
            motion.matches ? Infinity : now(),
            !!layout?.orbital,
            density, highlight, segments, !!timeline,
          )
        : undefined;
    // A projected stroke is a zoom cue, never a shortcut to an arbitrary pair.
    const link = candidate && !drawn?.ink?.routes?.has(candidate) ? candidate : undefined;
    const changed = node !== hover || link !== hoverLink || cluster !== hoverGroup;
    if (cluster !== hoverGroup || (cluster && !preview && !focus))
      focus = cluster && visual && !preview ? groupFocus(visual, cluster) : undefined;
    hoverGroup = cluster;
    hover = node;
    if (changed || refresh) {
      hoverLink = link;
      hint.classList.toggle('map-group-hint', !!cluster);
      const group = node >= 0 ? layout?.nodes[node].data : undefined;
      const nodeTags = group && display.labels ? tags?.get(group.id) : undefined;
      const wallet = node >= 0 && view?.walletNodes ? translate(view.walletNodes[node] ? 'Wallet dans les bornes' : 'Contrepartie') : '';
      const timed = group && layout?.timeAxis;
      hint.hidden = !link && !group?.count && !nodeTags?.length && !wallet && !timed;
      if (cluster) {
        // The entire group, including its drawing anchor, is replaced by this marker.
        groupCount.textContent = cluster.members.length.toLocaleString(regionalLocale());
        groupAction.textContent = translate('Zoomez pour voir le détail.');
        hint.replaceChildren(groupCount, ' ' + translate('nœuds regroupés'), groupAction);
      } else hint.textContent = [wallet, ...(nodeTags ?? []).map(t => t.title)].filter(Boolean).join(' · ');
      if (group?.count)
        hint.textContent =
          nodeLabel(group, example) +
          (group.groupParents && group.groupParents.length > 1
            ? ' · ' + group.groupParents.length + translate(' parents de découverte')
            : '') +
          translate(choosing ? ' · Choisir ce groupe' : ' · Cliquer ou zoomer pour déplier');
      if (timed) {
        const stamp = layout!.nodes[node].firstActivity;
        const date = stamp ? new Date(stamp).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, ' UTC') : translate('Sans date');
        hint.textContent = [hint.textContent || nodeLabel(group, example) || short(group.value), date].join(' · ');
      }
      if (link && layout) {
        const a = layout.nodes[link.a].data,
          b = layout.nodes[link.b].data;
        hint.textContent = link.flow
          ? (nodeLabel(a, example) || short(a.value)) +
            ' ↔ ' +
            (nodeLabel(b, example) || short(b.value)) +
            ' · ' +
            link.flow.label + (link.flow.muted && !link.flow.unmeasured ? ' · ' + translate('hors spectre') : '')
          : translate(link.data.count ? kindNames[link.data.kind] : 'Participant') +
            ' · ' +
            (nodeLabel(a, example) || short(a.value)) +
            ' → ' +
            (nodeLabel(b, example) || short(b.value)) +
            (link.data.count > 1 ? ' · ' + link.data.count + translate(' événements') : '');
      }
    }
    if (changed)
      overlay.style.cursor = node >= 0 || link || cluster ? 'pointer' : plan || pan ? 'move' : 'grab';
    return changed;
  }
  function draw() {
    frame = 0;
    if (!layout || !view || !ctx || !visible || document.hidden || dead) return;
    gestures.advanceWheel();
    const until = Math.max(pulses.length ? pulses[pulses.length-1].at + 0.65 : 0, frames.until, transition ? transition.time + 0.38 : 0);
    const time = motion.matches ? Math.max(now(), until + 0.001) : now();
    if (transition) {
      const { from, to } = transition,
        k = progress(time, transition.time);
      scale = from[0] + (to[0] - from[0]) * k;
      camera.dx = from[1] + (to[1] - from[1]) * k;
      camera.dy = from[2] + (to[2] - from[2]) * k;
      if (k >= 1) transition = undefined;
    }
    const spacing = opticalSpacing(layout);
    const v = projection(
      width,
      height,
      scale,
      camera,
      spacing.vertical,
      inverseDistance(),
      spacing.horizontal,
    );
    const plot = plotArea(layout);
    v.cx += plot.x + (plot.width - width) / 2;
    v.cy += plot.y + (plot.height - height) / 2;
    if (pinned) {
      const m = frames.nodes[pinned.index], p = project(sample(m, time), v);
      const dx = pinned.pixel.x - p.x, dy = pinned.pixel.y - p.y;
      camera.dx += dx; camera.dy += dy;
      v.cx += dx; v.cy += dy;
      if (time >= m.start + duration) { pinned = undefined; remember(); }
    }
    const current = drawing(layout, view, v, time, plot),
      shape = layout,
      priorDrawn = drawn,
      priorUpload = uploaded;
    lastProjection = v;
    const preview = current.ink?.preview;
    const projected = (id: number) => {
      const s = screen[id];
      if (stamps[id] !== serial) {
        stamps[id] = serial;
        const m = frames.nodes[id],
          p = project(sample(m, time), v);
        s.x = p.x;
        s.y = p.y;
        s.depth = p.depth;
        s.magnification = p.magnification;
        s.alpha = progress(time, m.born);
      }
      return s;
    };
    const nodes: MapNode[] = [],
      links: Link[] = [];
    const point = (n: MapNode) => {
      if (timeline && !timeline.nodeBorn[n.index]) return;
      const p = projected(n.index),
        margin = n.radius * p.magnification + 32;
      if (p.x >= -margin && p.x <= width + margin && p.y >= -margin && p.y <= height + margin)
        nodes.push(n);
    };
    const edge = (l: Link) => {
      if (timeline && (l.replayIndex === undefined || !timeline.edgeBorn[l.replayIndex])) return;
      const path = displayedRoute(l, current.ink?.routes);
      if (
        visibleCurve(
          projected(path.a),
          projected(path.b),
          path.lane,
          path.a === path.b,
          !!shape.orbital,
          width,
          height,
          current.family !== 'relations' && linkDirections(l) ? arrowPadding : 8,
        )
      )
        links.push(l);
    };
    // At overview scale a linear scan is cheaper than traversing the entire
    // spatial tree and sorting the results again by rendering priority.
    const index = v.scale > overviewScale * 2.4 && current.nodes.length + current.links.length > 1200
      ? shape.spatial?.[shape.orbital ? 1 : 0] : undefined;
    const moving = time < frames.until && movingNodes.size > 0;
    const cameraKey = [v.cx,v.cy,v.scale,v.spread,v.horizontal,v.cosY,v.sinY,v.cosP,v.sinP,width,height,dpr].join('/');
    const reuse = timeline ? !!(!moving && replayScene?.index === timeline && replayScene.source === current &&
      replayScene.shape === shape && replayScene.camera === cameraKey)
      : !!(still && still.source === current && still.camera === cameraKey && !gpuChanges.size);
    still = !timeline && time >= frames.until ? { source: current, camera: cameraKey } : undefined;
    if (!reuse) serial++;
    if (!reuse && index && (!moving || movingLinks.size < shape.links.length / 2)) {
      if (!preview && indexedLinks !== current.links) {
        viewLinks.clear();
        current.links.forEach((link, order) => {
          const id = linkIds.get(link.data)!;
          viewLinks.set(id, { link, order });
          // A moving anchor can carry a stationary member's stroke into view
          // before the destination bounds of the spatial index reach the plot.
          const path = moving && current.ink?.routes?.get(link);
          if (path && (movingNodes.has(path.a) || movingNodes.has(path.b))) movingLinks.add(id);
        });
        indexedLinks = current.links;
      }
      const visitNode = (id: number) => {
        if (nodeSet.has(id) && (!visual || visual.membership[id] < 0)) point(shape.nodes[id]);
      };
      const visitLink = (id: number) => {
        const item = viewLinks.get(id);
        if (item) edge(item.link);
      };
      // The tree bounds cover the destination. A moving endpoint can still be on screen on its way there.
      if (display.nodes) {
        visitVisible(index.nodes, v, 64, (id) => {
          if ((!moving || !movingNodes.has(id)) && !customized.has(id)) visitNode(id);
        });
        if (moving) movingNodes.forEach(id=>{if(!customized.has(id))visitNode(id);});
        customized.forEach(visitNode);
        nodes.sort((a, b) => a.index - b.index);
      }
      if (display.links && preview) {
        // Already ordered and bounded by the current viewport. The spatial
        // index contains the much larger set of factual links.
        for (const l of current.links) edge(l);
      } else if (display.links) {
        visitVisible(index.links, v, index.padding + (visual?.padding ?? 0), (id) => {
          if ((!moving || !movingLinks.has(id)) && !customLinks.has(id)) visitLink(id);
        });
        if (moving) movingLinks.forEach(id=>{if(!customLinks.has(id))visitLink(id);});
        customLinks.forEach(visitLink);
        links.sort((a, b) =>
          viewLinks.get(linkIds.get(a.data)!)!.order - viewLinks.get(linkIds.get(b.data)!)!.order,
        );
      }
    } else if (!reuse) {
      if (display.nodes) for (const n of current.nodes) point(n);
      if (display.links) for (const l of current.links) edge(l);
    }
    // Decorations have their own activity clock. Update even if their glyph was culled.
    if (display.nodes) for (const d of decorations.values())
      if (nodeSet.has(d.node.index) && shape.nodes[d.node.index]?.data.id === d.node.data.id) projected(d.node.index);
    if (visual) for (const group of visual.groups) projected(group.anchor);
    const same = <T,>(a: T[], b?: T[]) =>
      !!b && a.length === b.length && a.every((value, i) => value === b[i]);
    let prefix: { nodes: number; links: number } | undefined;
    if (timeline) {
      const sameMembers = reuse || (!!replayScene && replayScene.index === timeline && replayScene.source === current &&
        replayScene.shape === shape && same(nodes,replayScene.candidates) && same(links,replayScene.edges));
      if (!sameMembers) {
        const candidates = nodes.slice(), edges = links.slice();
        const nodeRank = (n: MapNode) => timeline!.nodeBorn[n.index];
        const linkRank = (l: Link) => timeline!.edgeBorn[l.replayIndex!];
        nodes.sort((a,b) => nodeRank(a)-nodeRank(b));
        links.sort((a,b) => linkRank(a)-linkRank(b));
        replayScene = { index: timeline, source: current, shape, camera: cameraKey, candidates, edges,
          view: { ...current, nodes, links }, nodeRanks: Uint32Array.from(nodes,nodeRank),
          linkRanks: Uint32Array.from(links,linkRank) };
      }
      const scene = replayScene!;
      scene.camera = moving ? '' : cameraKey;
      prefix = { nodes: upperBound(scene.nodeRanks, shown), links: upperBound(scene.linkRanks, shown) };
      if (!sameMembers || !drawn || drawn.nodes.length !== prefix.nodes || drawn.links.length !== prefix.links) {
        drawn = { ...current, nodes: scene.view.nodes.slice(0,prefix.nodes), links: scene.view.links.slice(0,prefix.links) };
        starts = drawn.links.map(l => linkBorn(frames,l));
      }
      if (gpu && uploaded !== scene.view) {
        if (gpu.upload(scene.view, frames, shape.nodes, scene.view)) gpuChanges.clear();
        uploaded = scene.view;
      }
    } else {
      replayScene = undefined;
      if (
        !drawn || !reuse && (
        drawn.ink !== current.ink ||
        drawn.family !== current.family ||
        drawn.path !== current.path ||
        drawn.near !== current.near ||
        drawn.spectrumNodes !== current.spectrumNodes ||
        drawn.walletNodes !== current.walletNodes ||
        !same(nodes, drawn.nodes) ||
        !same(links, drawn.links))
      ) {
        const reuseLinks = same(links, drawn?.links);
        drawn = { ...current, nodes: same(nodes, drawn?.nodes) ? drawn!.nodes : nodes, links: reuseLinks ? drawn!.links : links };
        if (!reuseLinks) starts = links.map((l) => linkBorn(frames, l));
      }
      if (gpu && uploaded !== drawn) {
        if (gpu.upload(drawn, frames, shape.nodes, current)) gpuChanges.clear();
        uploaded = drawn;
      }
    }
    const moved = gpuChanges.size > 0;
    if (moved) { gpu?.move(gpuChanges, frames); gpuChanges.clear(); }
    const sameGeometry = reuse && priorDrawn === drawn;
    highlight = selected === layout.root || !born(selected) ? -1 : selected;
    const markerMinimum = layout.timeAxis ? clamp(Math.sqrt(plot.width * plot.height / Math.max(1, view.nodes.length)) / 54, 0.08, 0.24) : 0.24;
    density = markerScale(v.scale, v.spread / (plan ? planVertical : 1), view.nodes.length, markerMinimum);
    // At overview density thousands of overlapping strokes can cover the evidence nodes.
    const linkCount = prefix?.links ?? drawn.links.length;
    const crowded = clamp(Math.sqrt(plot.width * plot.height / (Math.max(1, linkCount) * 1700)), 0.16, 1);
    const adaptive = current.ink ? crowded : 1;
    const backgroundLinkOpacity = layout.timeAxis
      ? Math.min(adaptive, clamp(Math.max(Math.sqrt(180 / Math.max(1, linkCount)), v.scale * Math.min(v.horizontal, v.spread) / 2), 0.1, 1))
      : adaptive;
    segments = preview ? (layout.orbital ? 5 : 8) :
      linkCount > 1200 ? Math.min(20, Math.max(layout.orbital ? 8 : 12, Math.ceil(v.scale * 20))) : 20;
    if (!sameGeometry) {
      picker.clear();
      updateHover();
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (display.nodes || display.links)
      guides(ctx, v, layout, born(selected) && nodeSet.has(selected) ? selected : -1, area, display.nodes && display.labels, blocked);
    if (gpu) {
      // The canvas retains its last image. Moving proof markers use the overlay independently.
      if (moved || !sameGeometry || priorUpload !== uploaded || lastGpuSelection !== highlight || lastGpuPaint < frames.until) {
        gpu.draw(v, time, highlight, dpr, density, backgroundLinkOpacity, segments, prefix);
        lastGpuPaint = time;
        lastGpuSelection = highlight;
      }
    } else
      drawFallback(
        ctx,
        drawn,
        screen,
        frames,
        time,
        highlight,
        starts,
        density,
        layout.nodes,
        !!layout.orbital,
        backgroundLinkOpacity, !!timeline,
      );
    if (timeline && pulses.length) {
      pulses = pulses.filter(p => time - p.at < 0.65);
      for (const pulse of pulses) {
        const i = pulse.index, t = Math.max(0, Math.min(1, (time - pulse.at) / 0.65));
        const a = timeline.senders[i], b = timeline.recipients[i], type = momentTypes[timeline.types[i]];
        const start = projected(a), end = projected(b);
        if (!visibleCurve(start, end, 0, a === b, !!shape.orbital, width, height, 20)) continue;
        const link = replayLinks.get(timeline.edges[i]);
        ctx.save();
        ctx.globalAlpha = 1 - t * 0.55;
        ctx.strokeStyle = ctx.fillStyle = type === 'call' || type === 'approval' ? '#e5c4ff' : '#f1ffde';
        ctx.lineWidth = 2;
        if (display.links && link && current.family !== 'relations') {
          const forward = link.a === a;
          const c = route(forward ? start : end, forward ? end : start, 0, a === b, !!shape.orbital);
          const p = type === 'arrival' ? end : type === 'bridge' ? start : onCurve(c, forward ? t : 1-t);
          ctx.beginPath();
          if (type === 'call') { ctx.moveTo(p.x,p.y-4); ctx.lineTo(p.x+4,p.y); ctx.lineTo(p.x,p.y+4); ctx.lineTo(p.x-4,p.y); ctx.closePath(); ctx.stroke(); }
          else if (type === 'approval') ctx.strokeRect(p.x-3,p.y-3,6,6);
          else { ctx.arc(p.x,p.y,3.3,0,Math.PI*2); ctx.fill(); }
        }
        if (display.nodes) for (const id of a === b ? [a] : [a,b]) if (nodeSet.has(id) && timeline.nodeBorn[id] === i+1) {
          const n = projected(id);
          ctx.beginPath(); ctx.arc(n.x,n.y,6+10*t,0,Math.PI*2); ctx.stroke();
        }
        ctx.restore();
      }
    }
    if (display.links && hoverLink) {
      const c = route(
        screen[hoverLink.a],
        screen[hoverLink.b],
        hoverLink.lane,
        hoverLink.a === hoverLink.b,
        !!layout.orbital,
      );
      ctx.strokeStyle = ctx.fillStyle = linkColor(hoverLink, current);
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.moveTo(c.a.x, c.a.y);
      ctx.bezierCurveTo(c.b.x, c.b.y, c.c.x, c.c.y, c.d.x, c.d.y);
      ctx.stroke();
      if (!timeline && current.family !== 'relations' && progress(time, linkBorn(frames, hoverLink)) >= 0.78)
        drawLinkHeads(ctx, hoverLink, c, linkHalfWidth(hoverLink, density, highlight, current.path));
    }
    const fading = markers.animate(ctx, motion.matches ? Infinity : time, projected, plot);
    if (display.links && focus)
      drawGroupFocus(ctx, focus, plot, layout, drawn, projected, frames, time, density, highlight);
    const placement = display.nodes ? annotations(
      ctx,
      visibleLabels(drawn.nodes),
      screen,
      layout.root,
      selected,
      layout.nodes[hover],
      metrics,
      plot,
      drawn.nodes.length,
      example,
      (id) => stamps[id] === serial && nodeSet.has(id) && born(id) && (!visual || visual.membership[id] < 0),
      display.labels,
      plan ? v.scale / overviewScale : undefined,
      tags, current.spectrumNodes, current.walletNodes, anchorNames, blocked, visual?.groups,
    ) : undefined;
    if (visual?.groups.length && placement) {
      for (const i of visual.reserved) {
        if (stamps[i] === serial)
          placement.reservePoint(screen[i], Math.max(6, projectedRadius(shape.nodes[i], screen[i], density, selected)));
      }
      markers.paint(ctx, visual.groups, screen, plot, placement, display.groupCounts, hoverGroup, focus?.neighbors);
      // Changing only the overlay can also move a marker away from a stationary pointer.
      if (at) {
        const hit = markers.hit(at);
        if (hit?.group !== hoverGroup && updateHover()) schedule();
        if (hit && hit.group === hoverGroup) {
          const position = markers.hintPosition(hit, plot, placement, focus?.neighbors, screen);
          hint.toggleAttribute('data-anchored', !!position);
          if (position) {
            hint.style.setProperty('--group-x', position.x + 'px');
            hint.style.setProperty('--group-y', position.y + 'px');
            hint.style.setProperty('--group-width', position.width + 'px');
          }
          if (hint.hidden) hint.hidden = false;
        }
      }
    }
    if (onProof && display.links && display.labels)
      proofAmounts(ctx, drawn.links, screen, !!layout.orbital, area, placement);
    if(arrangement) {
      ctx.strokeStyle='#8ccaff';ctx.lineWidth=2;
      for(const id of arrangement.ids) {
        const i=layout.index.get(id);if(i===undefined || !nodeSet.has(i)) continue;
        const p=projected(i);ctx.beginPath();ctx.arc(p.x,p.y,11,0,Math.PI*2);ctx.stroke();
      }
      const rect=arrangement.rectangle;
      if(rect){const w=rect.end.x-rect.start.x,h=rect.end.y-rect.start.y;
        ctx.fillStyle='#73bfff25';ctx.fillRect(rect.start.x,rect.start.y,w,h);ctx.strokeRect(rect.start.x,rect.start.y,w,h);}
    }
    if (layout.timeAxis && (display.nodes || display.links)) drawTimeAxis(ctx, v, layout.timeAxis, area);
    overview.draw(layout, v, plot, display, view, nodeSet, timeline, shown);
    if (display.nodes && decorations.size) signals.paint(decorations, screen, width, height, dpr, density, selected);
    const status = preview || gestures.wheelAnchor ? 'navigating' : time < until || fading ? 'revealing' : 'idle';
    if (host.dataset.motion !== status) host.dataset.motion = status;
    if (gestures.wheelAnchor || ((time < until || fading) && frozenAt === undefined)) schedule();
  }
  function frameView(animate: boolean, targets?: MapNode[], incremental = false) {
    if (!layout || !view) return;
    const spacing = opticalSpacing(layout);
    const plot = plotArea(layout);
    const exact = !!(layout.orbital || onProof || framing || targets || customized.size ||
      (plan && (spacing.horizontal !== 1 || planVertical !== 1)) ||
      layout.nodes.length > 60 || layout.nodes.some(n => n.data.count));
    const box = targets ? focusArea(plot, blocked) : plot;
    const limit = targets ? Math.max(maxFitScale, scale, revealed ? Math.min(128 * maxFitScale, scale * 8) : 0) : maxFitScale;
    const frame = projectedFrame(layout, targets ?? view.nodes, box, spacing, camera, inverseDistance(), !!onProof, exact, limit);
    const target = frame.target;
    const dx = frame.dx + box.x - plot.x + (box.width - plot.width) / 2;
    const dy = frame.dy + box.y - plot.y + (box.height - plot.height) / 2;
    // Keep a live overview steady while successive discoveries still fit its current framing.
    if (
      incremental &&
      Math.abs(target / scale - 1) < 0.035 &&
      Math.hypot(dx - camera.dx, dy - camera.dy) < 12
    )
      return;
    if (!targets) overviewScale = target;
    const to = [target, dx, dy];
    if (animate && transition && to.every((v, i) => Math.abs(v - transition!.to[i]) < 0.001))
      return;
    transition = undefined;
    if (
      animate &&
      !motion.matches &&
      (Math.abs(scale - target) > 0.0005 ||
        Math.abs(camera.dx - dx) + Math.abs(camera.dy - dy) > 0.5)
    )
      transition = { time: now(), from: [scale, camera.dx, camera.dy], to };
    else {
      scale = target;
      camera.dx = dx;
      camera.dy = dy;
    }
  }
  function frameTargets(targets: MapNode[], reveal?: ReadonlySet<string>) {
    pinned = undefined;
    if (!targets.length) return false;
    gestures.stopWheel();
    if (reveal || revealed) {
      revealed = reveal;
      resetDensity();
    }
    pivotId = targets.length === 1 ? targets[0].data.id : undefined;
    pivot = { x: 0, y: 0, z: 0 };
    for (const n of targets) {
      pivot.x += n.point.x / targets.length;
      pivot.y += n.point.y / targets.length;
      pivot.z += n.point.z / targets.length;
    }
    // Absorb the current zoom so an animated focus starts at the same apparent scale.
    scale *= camera.zoom;
    camera.zoom = 1;
    manual = true;
    frameView(true, targets);
    remember();
    schedule();
    return true;
  }
  function fit() {
    gestures.stopWheel();
    endNavigation();
    pinned = undefined;
    if (revealed) { revealed = undefined; resetDensity(); }
    if (layout && !layout.branchId) optics = liveMetrics(layout);
    camera = initialCamera();
    if (plan) {
      camera.yaw = 0;
      camera.pitch = 0;
    }
    manual = false;
    pivot = undefined;
    pivotId = undefined;
    frameView(false);
    at = null;
    keyboardNode = '';
    clearHover();
    remember();
    schedule();
  }
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight,
      ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (w < 1 || h < 1 || (w === width && h === height && ratio === dpr)) return;
    width = w;
    height = h;
    dpr = ratio;
    for (const c of [overlay, surface]) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
    }
    readArea();
    if (!manual) frameView(false);
    schedule();
  }
  function pick(p: XY, pointerType?: string) {
    if (!drawn || !layout) return;
    const id = nearest(p);
    const cluster = groupAt(p, id);
    if (cluster && onOverlap) {
      onOverlap(cluster.members.map(i => layout!.nodes[i].data.id), true);
      return;
    }
    if (id >= 0) {
      if (layout.orbital && onOverlap && !choosing) {
        const touchRadius = pointerType === 'touch' ? 6 : 0;
        const hits: MapNode[] = [];
        picker.visitNodes(p, drawn.nodes, screen, n => {
          const s = screen[n.index];
          if (s.alpha >= 0.24 && Math.hypot(s.x - p.x, s.y - p.y) <= Math.max(touchRadius, projectedRadius(n, s, density, selected))) hits.push(n);
        });
        if (hits.length > 1) {
          hits.sort((a, b) => screen[b.index].depth - screen[a.index].depth || a.index - b.index);
          onOverlap(hits.map(n => n.data.id));
          return;
        }
      }
      keyboardNode = layout.timeAxis ? layout.nodes[id].data.id : '';
      onNode(layout.nodes[id].data);
      return;
    }
    const link = display.links && picker.pick(
      p,
      drawn,
      screen,
      starts,
      motion.matches ? Infinity : now(),
      !!layout.orbital,
      density, highlight, segments, !!timeline,
    );
    if (link && drawn.ink?.routes?.has(link)) return;
    if (!link) {
      keyboardNode = '';
      onClearSelection();
    } else if (timeline && inspectMoment && link.replayIndex !== undefined) {
      const edge = link.replayIndex;
      const events = timeline.edgeEvents.subarray(timeline.edgeOffsets[edge], timeline.edgeOffsets[edge+1]);
      const at = upperBound(events, shown - 1) - 1;
      if (at >= 0) inspectMoment(events[at]);
    } else if (link?.data.eventId && onProof) onProof(link.data.eventId);
    else if (link?.data.eventId && !link.data.count && !link.flow?.pair.events)
      onPair(link.data.from, link.data.to, true, link.data.eventId);
    else if (link?.flow) onPair(link.flow.pair.a, link.flow.pair.b);
    else
      onPair(layout.nodes[link.a].data.id, layout.nodes[link.b].data.id, !link.data.count);
  }
  function applyPositions(changes:PositionChange[]) {
    if(!layout?.anchors || !sourceLayout || layout.timeAxis || layout.branchId)return;
    let updated = false;
    for(const {node,position} of changes) {
      const i=layout.index.get(node);if(i===undefined)continue;
      const p=position??sourceLayout.nodes[i].point;
      const current = layout.nodes[i].point;
      if (customized.has(i) === !!position && p.x === current.x && p.y === current.y && p.z === current.z) continue;
      updated = true;
      layout.nodes[i]={...layout.nodes[i],point:p,...(layout.orbital?{orbit:p}:{})};
      const m={...frames.nodes[i],from:p,to:p};
      frames.nodes[i]=m;frames.byId.set(node,m);gpuChanges.add(i);
      if (position) customized.add(i);
      else customized.delete(i);
      for (const index of incident[i] ?? []) {
        const {a,b} = layout.links[index];
        if (customized.has(a) || customized.has(b)) customLinks.add(index);
        else customLinks.delete(index);
      }
    }
    if (updated) { resetDensity(); picker.clear(); schedule(); }
    return updated;
  }
  function applySaved() {
    if(!layout?.anchors || !sourceLayout || layout.timeAxis || layout.branchId)return;
    const mode=layout.orbital?'orbit':'plan';
    const changes:PositionChange[]=storedPositions.filter(p=>p.mode===mode).map(p=>({node:p.node,position:p}));
    const changed=new Set(changes.map(c=>c.node));
    for(const i of customized) {
      const id=layout.nodes[i]?.data.id;if(id&&!changed.has(id))changes.push({node:id,position:null});
    }
    const updated = applyPositions(changes);
    if (changes.length) { updateExtents(layout); overview.invalidate(); schedule(); }
    return updated;
  }
  const arrangement=organize?bindArrangement(overlay,{
    ...organize, pick:p=>{const n=layout?.nodes[nearest(p)];return n && !n.data.count?n.data.id:undefined;},
    within:(a,b)=>(drawn?.nodes??[]).filter(n=>!n.data.count && screen[n.index].x>=Math.min(a.x,b.x) && screen[n.index].x<=Math.max(a.x,b.x)
      && screen[n.index].y>=Math.min(a.y,b.y) && screen[n.index].y<=Math.max(a.y,b.y)).map(n=>n.data.id),
    position:id=>{const i=layout?.index.get(id);return i===undefined?undefined:layout!.nodes[i].point;},
    keyboard: () => {
      const i = layout?.index.get(keyboardNode) ?? selected;
      const node = layout?.nodes[i];
      return node && !node.data.count && nodeSet.has(i) && born(i) ? node.data.id : undefined;
    },
    projection:()=>lastProjection,
    preview:applyPositions,restore:applySaved,draw:schedule,
  }):undefined;
  const gestures = bindGestures(overlay, {
    camera: () => camera,
    center,
    reducedMotion: () => motion.matches,
    pan: () => pan || plan,
    manual: () => {
      pinned = undefined;
      remember();
      manual = true;
      transition = undefined;
    },
    draw: navigate,
    fit,
    pick,
    rotate: (dx, dy) => {
      const spacing = layout && opticalSpacing(layout);
      const axes = () =>
        projection(
          width,
          height,
          scale,
          camera,
          spacing?.vertical ?? 1,
          inverseDistance(),
          spacing?.horizontal ?? 1,
        );
      const before = pivot && project(pivot, axes());
      camera.yaw += dx;
      camera.pitch = clamp(camera.pitch + dy, -1.45, 1.45);
      if (pivot && before) {
        const after = project(pivot, axes());
        camera.dx += before.x - after.x;
        camera.dy += before.y - after.y;
      }
    },
    pinch: (center) => {
      if (center) {
        const n = layout?.nodes[nearest(center, 20)]?.data;
        pinchGroup = n?.count ? n.id : '';
        zoomUsed = false;
        zoomSum = 1;
        zoomGroup = pinchGroup;
      } else pinchGroup = undefined;
    },
    detailZoom: (factor, p, target) => {
      if (revealed && factor < 1 && target < 0.8) {
        revealed = undefined;
        resetDensity();
      }
      const time = performance.now();
      if (pinchGroup === undefined && time - lastWheel > 360) {
        zoomUsed = false;
        zoomSum = 1;
        zoomGroup = '';
      }
      lastWheel = time;
      if (!display.nodes || choosing || zoomUsed || !layout || !view) return;
      const picked =
        layout.nodes[
          pinchGroup === undefined ? nearest(p, 18) : (layout.index.get(pinchGroup) ?? -1)
        ]?.data;
      if (!picked?.count) {
        zoomSum = 1;
        zoomGroup = '';
        return;
      }
      if (zoomGroup !== picked.id) {
        zoomGroup = picked.id;
        zoomSum = 1;
      }
      zoomSum = Math.max(1, zoomSum * factor);
      if (zoomSum >= 1.35) {
        zoomUsed = true;
        onNode(picked, 'zoom');
      }
    },
    activate: () => {
      const id = layout?.index.get(keyboardNode);
      if (display.nodes && layout && id !== undefined && nodeSet.has(id) && born(id)) onNode(layout.nodes[id].data);
    },
    hover: (p) => {
      if (p) keyboardNode = '';
      at = p;
      if (!hoverFrame)
        hoverFrame = requestAnimationFrame(() => {
          hoverFrame = 0;
          if (updateHover()) schedule();
        });
    },
    step: (dir) => {
      if (!display.nodes || !view?.nodes.length) return;
      const candidates = timeline ? view.nodes.filter(n => born(n.index)) : view.nodes;
      if (!candidates.length) return;
      const i = candidates.findIndex((n) =>
        keyboardNode ? n.data.id === keyboardNode : n.index === selected,
      );
      const n = candidates[(i + dir + candidates.length) % candidates.length].data;
      keyboardNode = n.id;
      at = null;
      if (!choosing && !n.count) onNode(n);
      schedule();
    },
  });
  const ro = new ResizeObserver(() => {
    resize();
    readArea();
  });
  ro.observe(host);
  ro.observe(safeArea);
  window.addEventListener('pagehide', flush, { signal: events.signal });
  resize();
  const io = new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    syncVisibility();
  });
  io.observe(host);
  surface.addEventListener(
    'webglcontextlost',
    (event) => {
      event.preventDefault();
      gpu = null;
      host.dataset.renderer = 'canvas2d';
      surface.style.visibility = 'hidden';
      schedule();
    },
    { signal: events.signal },
  );
  surface.addEventListener('webglcontextrestored', setupGpu, { signal: events.signal });
  document.addEventListener('visibilitychange', syncVisibility, { signal: events.signal });
  motion.addEventListener('change', schedule, { signal: events.signal });
  setupGpu();
  const pressed = new Set<number>();
  let deferred: Parameters<typeof updateScene> | undefined;
  host.addEventListener('pointerdown', e => {
    if ((e.target !== overlay && e.target !== mini) || (e.button !== 0 && e.button !== 1)) return;
    gestures.stopWheel();
    pressed.add(e.pointerId);
    if (layout?.orbital && !timeline && !motion.matches && frozenAt === undefined && frames.until > now())
      frozenAt = wallTime();
  }, { capture: true, signal: events.signal });
  function releaseScene() {
    resumeMotion();
    queueMicrotask(() => { if (!dead && !pressed.size && deferred) updateScene(...deferred); });
  }
  const release = (e: PointerEvent) => {
    if (pressed.delete(e.pointerId) && !pressed.size) releaseScene();
  };
  window.addEventListener('blur', () => { pressed.clear(); releaseScene(); }, { signal: events.signal });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    window.addEventListener(name, release, { capture: true, signal: events.signal });
  }
  function updateScene(next: Layout, visibleView: MapView, selection: string, newFraming: string, newScope = '') {
    const changed = sourceLayout !== next,
      hadLayout = !!layout?.nodes.length;
    const scopeChanged = detailScope !== newScope;
    const nextPlan = !next.orbital;
    const nextMode: CameraMode = next.orbital ? 'orbit' : next.timeAxis ? 'chronology' : 'plan';
    const switching = !!layout && cameraMode !== nextMode;
    const branchChanged = layout?.branchId !== next.branchId;
    if (pressed.size && changed && !branchChanged && !switching && layout?.orbital && next.orbital && framing === newFraming) {
      deferred = [next, visibleView, selection, newFraming, newScope];
      return;
    }
    deferred = undefined;
    if (switching || branchChanged || newFraming !== framing || !next.nodes.length) gestures.stopWheel();
    if (switching || scopeChanged || branchChanged || newFraming !== framing) revealed = undefined;
    if (switching || branchChanged) resumeMotion();
    if (switching || branchChanged || selected < 0 || layout?.nodes[selected]?.data.id !== selection) pinned = undefined;
    let restored = false;
    let previousSpacing: Spacing | undefined;
    if (scopeChanged && !switching && manual && plan && layout) previousSpacing = opticalSpacing(layout);
    detailScope = newScope;
    if (next.nodes.length && (switching || branchChanged || !hadLayout)) {
      if (hadLayout && !layout?.branchId) saved[cameraMode] = snapshot();
      const previous = branchChanged && !switching ? returnCamera ?? (!next.branchId ? saved[nextMode] : undefined)
        : saved[nextMode];
      returnCamera = undefined;
      restored = !!previous && (branchChanged && !switching || previous.framing === newFraming);
      camera = restored ? { ...previous!.camera } : initialCamera();
      if (nextPlan) {
        camera.pitch = 0;
        camera.yaw = 0;
      }
      manual = restored && previous!.manual;
      pivot = restored ? previous!.pivot : undefined;
      pivotId = restored ? previous!.pivotId : undefined;
      if (restored) {
        scale = previous!.scale;
        overviewScale = previous!.overviewScale || scale;
        if (manual && nextPlan) {
          previousSpacing = {
            horizontal: previous!.horizontal ?? preferences.planSpacing / 100,
            vertical: previous!.spread ?? 0,
          };
        }
        framing = previous!.framing;
        if (!manual && !branchChanged) restored = false;
      }
      transition = undefined;
    }
    plan = nextPlan;
    cameraMode = nextMode;
    if (changed) {
      sourceLayout=next;
      if(next.anchors) {
        next={...next,nodes:[...next.nodes]};
      }
      anchorNames=new Map();
      for(const a of next.anchors??[]){const names=anchorNames.get(a.node);if(names)names.push(a.name);else anchorNames.set(a.node,[a.name]);}
      customized.clear();customLinks.clear();gpuChanges.clear();
      incident=next.anchors && !next.timeAxis ? next.nodes.map(()=>[] as number[]):[];
      if(incident.length)next.links.forEach((l,i)=>{incident[l.a].push(i);if(l.a!==l.b)incident[l.b].push(i);});

      host.dataset.motion = 'revealing';
      const time = now();
      const priorPosition = frames.byId.get(selection)?.to;
      const heldPixel = !branchChanged && !switching && !next.branchId && next.orbital && !transition && !gestures.wheelAnchor &&
        newFraming === framing && selected >= 0 && layout?.nodes[selected]?.data.id === selection &&
        stamps[selected] === serial && screen[selected]?.alpha >= 0.24 ? { x: screen[selected].x, y: screen[selected].y } : undefined;
      frames = advance(next, branchChanged ? emptyFrame() : frames, time, motion.matches || branchChanged);
      layout = next;
      if (next.anchors) applySaved();
      // Measure the placed layout. Only a new scope, an explicit fit or a new
      // projection should change a project's reference during live discovery.
      if (!next.branchId && (!optics || switching || !hadLayout || scopeChanged))
        optics = liveMetrics(next);
      if (previousSpacing && manual && plan) {
        const after = opticalSpacing(next);
        if (!previousSpacing.vertical) previousSpacing.vertical = after.vertical;
        adjustCenter(camera, previousSpacing, after);
      }
      if (heldPixel && priorPosition) {
        const index = next.index.get(selection), dest = index === undefined ? undefined : next.nodes[index].point;
        if (index !== undefined && dest && (dest.x !== priorPosition.x || dest.y !== priorPosition.y || dest.z !== priorPosition.z))
          pinned = { index, pixel: heldPixel };
        else if (pinned && index !== undefined) pinned.index = index;
      }
      stamps = new Uint32Array(next.nodes.length);
      linkIds = new Map(next.links.map((l, i) => [l.data, i]));
      movingNodes.clear();
      movingLinks.clear();
      if (next.spatial && !motion.matches) {
        frames.nodes.forEach(({ from, to, start }, i) => {
          if (start + duration > time && (from.x !== to.x || from.y !== to.y || from.z !== to.z))
            movingNodes.add(i);
        });
        if (movingNodes.size)
          next.links.forEach((l, i) => {
            if (movingNodes.has(l.a) || movingNodes.has(l.b)) movingLinks.add(i);
          });
      }
      uploaded = drawn = undefined;
      if (pivotId) {
        const index = next.index.get(pivotId);
        pivot = index === undefined ? undefined : next.nodes[index].point;
        if (index === undefined) pivotId = undefined;
      }
      screen = new Array(next.nodes.length);
      for (const i of next.discoveryOrder) screen[i] = { x: 0, y: 0, alpha: 0, depth: 0, magnification: 1 };
      if (metrics.size > 1200) metrics.clear();
    }
    if (view?.links !== visibleView.links || changed) {
      replayLinks.clear();
      indexedLinks = undefined;
      viewLinks.clear();
      for (const link of visibleView.links)
        if (link.replayIndex !== undefined) replayLinks.set(link.replayIndex, link);
    }
    if (view?.nodes !== visibleView.nodes || changed)
      nodeSet = new Set(visibleView.nodes.map((n) => n.index));
    arrangement?.prune(id => nodeSet.has(next.index.get(id) ?? -1));
    const candidate = next.index.get(selection) ?? -1;
    const nextSelected = nodeSet.has(candidate) ? candidate : -1;
    if (pinned && pinned.index !== nextSelected) pinned = undefined;
    const labelsChanged = view?.nodes !== visibleView.nodes || selected !== nextSelected;
    if (changed || view !== visibleView || selected !== nextSelected) resetDensity();
    view = visibleView;
    selected = nextSelected;
    picker.clear();
    clearHover();
    if (branchChanged && !switching) {
      framing = newFraming;
      if (!restored) {
        camera = { ...initialCamera(), yaw: 0, pitch: 0 };
        pivot = undefined;
        pivotId = undefined;
        manual = false;
        frameView(false);
      }
    } else if (newFraming !== framing) {
      framing = newFraming;
      manual = false;
      pivot = undefined;
      pivotId = undefined;
      camera.zoom = 1;
      frameView(hadLayout);
    } else if (changed && !manual && !restored && !pinned && (!next.anchors || !hadLayout || switching || scopeChanged || next.timeAxis))
      frameView(hadLayout && !switching, undefined, hadLayout && !switching);
    if (labelsChanged || changed) sortLabels();
    schedule();
  }
  return {
    update: updateScene,
    captureCamera: snapshot,
    returnToCamera(value?: CameraView) { returnCamera = value; },
    fit,
    readArea,
    exclude(rects: readonly ViewportArea[]) {
      blocked = rects;
      schedule();
    },
    positions(rows: NodePosition[], ready = true) {
      const first = ready && !positionsReady;
      positionsReady = ready;
      storedPositions = rows;
      if (!layout || layout.branchId || layout.timeAxis) return;
      const before = opticalSpacing(layout);
      if (!applySaved() || !first) return;
      optics = liveMetrics(layout);
      if (manual && plan) adjustCenter(camera, before, opticalSpacing(layout), transition);
      if (!manual && !view?.temporal) frameView(false);
    },
    restorePositions:applySaved,
    organize(value: boolean, busy: boolean, add: boolean) {
      if (organizing !== value) { organizing = value; resetDensity(); schedule(); }
      arrangement?.mode(value, busy, add);
    },
    inspectGroups() {
      if (!layout || !visual?.groups.length) return;
      onOverlap?.(visual.groups.flatMap(group => group.members.map(i => layout!.nodes[i].data.id)), true);
    },
    frameMembers(ids: string[]) {
      const members = new Set(ids);
      return !!view && frameTargets(view.nodes.filter(n => members.has(n.data.id) && born(n.index)), members);
    },
    selectNodes(ids:string[], keepSeeds=false){arrangement?.replace(ids, keepSeeds);},
    transformSelection(action:ArrangementTransform){arrangement?.transform(action);},
    setPlanSpacing(widthPercent: number, heightPercent: number) {
      const nextWidth = widthPercent / 100, nextHeight = heightPercent / 100;
      if (nextWidth === planSpacing && nextHeight === planVertical) return;
      if (plan) {
        gestures.stopWheel();
        // Keep the world coordinate at the center of the usable map under the same pixel.
        camera.dx *= nextWidth / planSpacing;
        camera.dy *= nextHeight / planVertical;
        manual = true;
        transition = undefined;
      }
      planSpacing = nextWidth;
      planVertical = nextHeight;
      remember();
      navigate();
    },
    setDisplay(next: MapDisplay) {
      const membershipChanged = display.nodes !== next.nodes || display.links !== next.links ||
        display.density !== next.density || display.linkFamily !== next.linkFamily;
      if (!membershipChanged && display.labels === next.labels && display.groupCounts === next.groupCounts) return;
      if (display.groupCounts !== next.groupCounts) markers.clear();
      display = next;
      if (membershipChanged) {
        endNavigation();
        revealed = undefined;
        resetDensity();
        replayScene = undefined;
        picker.clear();
        if (!display.nodes) {
          keyboardNode = '';
          signals.paint(noDecorations, screen, width, height, dpr, density, selected);
        }
        if (!display.nodes && !display.links) pulses = [];
      }
      updateHover(true);
      schedule();
    },
    replay(data: ReplayIndex | undefined, count: number, generation: number, inspect: (at: number) => void) {
      const reset = data !== timeline || generation !== seekGeneration || count < shown;
      if (reset) pulses = [];
      if (data && count && (display.links || display.nodes) && (reset || count > shown) && !motion.matches) {
        const time = now(), active = new Set<number>(), recent: number[] = [];
        const first = Math.max(reset ? count - 1 : shown, count - 512);
        for (let i = count - 1; i >= first && recent.length < 48; i--) {
          const direction = Number(data.senders[i] > data.recipients[i]);
          const key = (data.edges[i] * 2 + direction) * 16 + data.types[i];
          if (!active.has(key)) {
            active.add(key);
            recent.push(i);
          }
        }
        // Share trails in dense bursts, keeping opposite directions and simultaneous timestamps.
        const earliest = data.times[recent.at(-1)!], span = data.times[count - 1] - earliest;
        const batch = recent.reverse().map(i => ({
          at: time - (span ? 0.08 * (data.times[count - 1] - data.times[i]) / span : 0),
          index: i,
        }));
        pulses = [...pulses.filter(p => time - p.at < 0.65), ...batch].slice(-80);
      }
      if (timeline !== data) resetDensity();
      timeline = data;
      shown = count;
      seekGeneration = generation;
      inspectMoment = inspect;
      if (data || reset) schedule();
    },
    setTags(next: typeof tags) {
      const previous = tags;
      if (next === previous || (!previous?.size && !next?.size)) return;
      tags = next;
      resetDensity();
      // Changing ink or text only repaints the label canvas. Ranking depends on tagged IDs.
      if (previous?.size !== next?.size || (next && [...next.keys()].some(id => !previous?.has(id))))
        sortLabels();
      if (hover >= 0) updateHover(true);
      schedule();
    },
    decorate(next: Map<string, Decoration>) {
      if (decorations.size !== next.size || [...next.keys()].some(id => !decorations.has(id))) {
        resetDensity();
        schedule();
      }
      decorations = next;
      if (!display.nodes) return;
      if (lastProjection)
        for (const { node } of next.values()) {
          const m = frames.nodes[node.index],
            s = screen[node.index];
          if (m && s && stamps[node.index] !== serial) {
            const time = motion.matches ? frames.until + 1 : now();
            Object.assign(s, project(sample(m, time), lastProjection), {
              alpha: progress(time, m.born),
            });
          }
        }
      signals.paint(next, screen, width, height, dpr, density, selected);
    },
    refreshLabels() {
      metrics.clear();
      if (hover >= 0 || hoverLink || hoverGroup) updateHover(true);
      schedule();
    },
    frame(id: string, group: boolean, previous?: Set<string>) {
      if (!layout || !view) return false;
      let targets = view.nodes.filter((n) => born(n.index) && (
        group
          ? !n.data.count && mapGroupId(n.data) === id && !previous?.has(n.data.id)
          : n.data.id === id),
      );
      if (!targets.length && group) targets = view.nodes.filter((n) => n.data.id === id && born(n.index));
      return frameTargets(targets);
    },
    frameSelection() {
      if (!view || !arrangement?.ids.size) return false;
      return frameTargets(view.nodes.filter(n => arrangement.ids.has(n.data.id) && born(n.index)));
    },
    zoom: gestures.zoom,
    mode(move: boolean, pick: boolean) {
      pan = move;
      if (choosing !== pick) resetDensity();
      choosing = pick;
      overlay.style.cursor = plan || pan ? 'move' : 'grab';
      schedule();
    },
    suspend(value: boolean) {
      suspended = value;
      if (!value) readArea();
      syncVisibility();
    },
    dispose() {
      flush();
      dead = true;
      endNavigation();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(hoverFrame);
      ro.disconnect();
      io.disconnect();
      events.abort();
      arrangement?.dispose();
      gestures.dispose();
      overview.dispose();
      signals.dispose();
      gpu?.dispose();
      const gl = gpu && surface.getContext('webgl2');
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      gpu = null;
    },
  };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { vertex, type Graph, type GraphEdge, type GraphNode } from '../packages/core/model.ts';
import { emptyPair } from '../packages/core/flows.ts';
import { layoutGraph, visibleGraph, type Layout, type Link, type MapView } from '../apps/web/src/map/layout.ts';
import { initialCamera, project, projection, onCurve, route, type Projection, type XY } from '../apps/web/src/map/geometry.ts';
import { prepareSynthesis, sameDensityLevel } from '../apps/web/src/map/visual-density.ts';
import { linkWindow, type LinkNavigation } from '../apps/web/src/map/link-navigation.ts';
import { buildTimePlan, chronologicalLayout, timeColumnAt } from '../apps/web/src/map/chronological-plan.ts';
import { arrowAt, arrowHead, linkDirections } from '../apps/web/src/map/arrows.ts';
import { EdgePicker } from '../apps/web/src/map/picking.ts';
import { focusArea, projectedFrame } from '../apps/web/src/map/framing.ts';
import { labelPlacement } from '../apps/web/src/map/label-placement.ts';
import { mapSpace } from '../apps/web/src/map/use-map-space.ts';
import { GroupMarkers } from '../apps/web/src/map/group-markers.ts';
import { displayedRoute, projectLinks } from '../apps/web/src/map/visual-links.ts';
import { groupFocus } from '../apps/web/src/map/group-focus.ts';
import { withoutHiddenNodes } from '../apps/web/src/map/node-visibility.ts';
import { signalLocator } from '../apps/web/src/map/signals.ts';

const camera = { ...initialCamera(), yaw: 0, pitch: 0 };
const projectAt = (scale: number) => projection(1280, 720, scale, camera);

function markerCanvas() {
  const dots: { color: string; alpha: number; glow: number; radius: number }[] = [];
  const painted: string[] = [];
  let glow = 0, radius = 0, gradients = 0;
  const ctx = {
    save() {}, restore() {}, beginPath() {}, arc() {}, roundRect() {}, stroke() {}, translate() {},
    createRadialGradient() { gradients++; return { addColorStop() {} }; },
    scale(x: number) { radius = x; },
    fillRect(this: CanvasRenderingContext2D) { glow = this.globalAlpha; },
    fill(this: CanvasRenderingContext2D) {
      dots.push({ color: String(this.fillStyle), alpha: this.globalAlpha, glow, radius });
      glow = radius = 0;
    },
    fillText(text: string) { painted.push(text); },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, dots, painted, get gradients() { return gradients; } };
}

test('Auto · le cœur et le halo comparent les effectifs de toute la carte au zoom courant', () => {
  const markers = new GroupMarkers();
  const area = { x: 0, y: 0, width: 320, height: 16 };
  function draw(sizes: number[], counts = false, hover = -1, alpha = 1, hidden = -1) {
    const groups = sizes.map((size, anchor) => ({ anchor, members: new Array<number>(size) }));
    const points = sizes.map((_, i) => ({ x: i === hidden ? -20 : 15 + i * 30, y: 8, alpha, depth: 0, magnification: 1 }));
    const { ctx, dots } = markerCanvas();
    markers.paint(ctx, groups, points, area, labelPlacement(area), counts, groups[hover]);
    points.forEach((point, i) => assert.equal(markers.at(point), i === hidden ? undefined : groups[i]));
    for (const dot of dots) assert.equal(dot.alpha, alpha);
    return dots;
  }
  const sizes = [3, 4, 5, 10, 30, 120, 500, 5000, 50000];
  const dots = draw(sizes);
  assert.equal(dots.length, sizes.length);
  const brightness = dots.map(({ color }) => {
    const [r, g, b] = color.match(/\d+/g)!.map(Number);
    return .2126 * r + .7152 * g + .0722 * b;
  });
  for (let i = 1; i < sizes.length; i++) {
    assert.ok(brightness[i] > brightness[i - 1]);
    assert.ok(dots[i].glow > dots[i - 1].glow && dots[i].radius > dots[i - 1].radius);
  }
  const small = draw([3, 4, 5]);
  assert.deepEqual(small[0], dots[0]);
  assert.deepEqual(small[2], dots.at(-1));
  assert.ok(small[2].glow > .85 && small[2].radius >= 12);
  assert.deepEqual(draw([3, 4, 5, 50000], false, -1, 1, 3), draw([3, 4, 5, 50000]).slice(0, 3));
  assert.ok(draw([3, 4, 5, 50000])[2].glow < small[2].glow);
  assert.deepEqual(draw([5, 3, 4, 4]), [small[2], small[0], small[1], small[1]]);
  assert.deepEqual(draw([5, 5]), [draw([5])[0], draw([5])[0]]);
  assert.deepEqual(draw(sizes, true), dots); // Not enough height for badges.
  assert.equal(draw([3, 5], false, -1, .5)[1].glow, small[2].glow / 2);
  assert.notEqual(draw([3, 5], false, 1)[1].color, small[2].color);
});

test('Auto · les pastilles et les points partagent l’échelle et réutilisent leurs dégradés', () => {
  const markers = new GroupMarkers(), canvas = markerCanvas();
  const area = { x: 0, y: 0, width: 320, height: 128 };
  const groups = [30, 12, 3].map((n, anchor) => ({ anchor, members: new Array<number>(n) }));
  const points = [75, 110, 255].map(x => ({ x, y: 65, alpha: 1, depth: 0, magnification: 1 }));
  markers.paint(canvas.ctx, groups, points, area, labelPlacement(area), false);
  const [big, middle, small] = canvas.dots.map(d => d.glow);
  assert.ok(big > middle && middle > small);
  const gradients = canvas.gradients;
  markers.paint(canvas.ctx, groups, points, area, labelPlacement(area), true);
  assert.deepEqual(canvas.painted, ['30', '3']);
  assert.deepEqual(canvas.dots.slice(3).map(d => d.glow), [big, small, middle]);
  assert.equal(canvas.gradients, gradients);
});

test('Un effectif masqué ne réserve aucun libellé et seule la zone du repère reste cliquable', () => {
  const markers = new GroupMarkers();
  const area = { x: 0, y: 0, width: 280, height: 180 };
  const anchor = { x: 100, y: 60, alpha: 1, depth: 0, magnification: 1 };
  const group = { anchor: 0, members: [0, 1, 2, 3] };
  const { ctx, painted } = markerCanvas();
  const edge = { x: anchor.x + 9, y: anchor.y };
  markers.paint(ctx, [group], [anchor], area, labelPlacement(area), true);
  assert.equal(markers.at(edge), group);
  assert.deepEqual(painted, ['4']);
  const free = labelPlacement(area);
  markers.paint(ctx, [group], [anchor], area, free, false, group);
  assert.equal(markers.at(anchor), group);
  assert.equal(markers.at(edge), undefined);
  assert.equal(free.count, 0);
  assert.deepEqual(painted, ['4']);
  markers.paint(ctx, [group], [anchor], area, labelPlacement(area, [area]), false);
  assert.equal(markers.at(anchor), undefined);
});

test('Le survol suit le repère dans la zone utile et évite les colonnes de points et les panneaux', () => {
  const markers = new GroupMarkers();
  const plot = { x: 150, y: 80, width: 520, height: 240 };
  const points = [200, 176, 224].map(y => ({ x: 410, y, alpha: 1, depth: 0, magnification: 1 }));
  const groups = points.map((_, anchor) => ({ anchor, members: [anchor, anchor + 3, anchor + 6] }));
  const { ctx } = markerCanvas();
  const placement = labelPlacement(plot);
  markers.paint(ctx, groups, points, plot, placement, false);
  const hit = markers.hit(points[0])!;
  const right = markers.hintPosition(hit, plot, placement)!;
  assert.ok(right.x > plot.width / 2);
  assert.equal(right.y, plot.height / 2);
  const panel = { x: 425, y: 80, width: 245, height: 240 };
  const left = markers.hintPosition(hit, plot, labelPlacement(plot, [panel]))!;
  assert.ok(left.x < plot.width / 2);
  assert.equal(left.y, plot.height / 2);
  const corner = { ...hit, x: plot.x + 1, y: plot.y + 1 };
  const below = markers.hintPosition(corner, plot, placement)!;
  assert.ok(below.x >= 90 && below.y > 24);
  assert.equal(markers.hintPosition(hit, plot, labelPlacement(plot, [plot])), undefined);
  assert.equal(placement.count, 0);
});

test('Les repères priment sur les adresses et le détail évite le voisinage direct', () => {
  const plot = { x: 0, y: 0, width: 720, height: 300 };
  const labels = labelPlacement(plot);
  const p = { x: 360, y: 150, alpha: 1, depth: 0, magnification: 1 };
  labels.reserveGroup(p);
  assert.equal(labels.place(p, 90, 2, 'address'), undefined);
  assert.equal(labels.crowded(p), false);
  const markers = new GroupMarkers();
  markers.paint(markerCanvas().ctx, [{ anchor: 0, members: [0, 2, 3] }], [p], plot, labels, false);
  const hint = markers.hintPosition(markers.hit(p)!, plot, labels, new Set([1]), [p, { ...p, y: 120 }]);
  assert.ok(hint!.y > p.y);
  labels.reserveGroup({ ...p, x: p.x + 8 });
  assert.ok(labels.crowded(p));
  assert.equal(labels.place(p, 21, 0, 'group'), undefined);
});

function fan(count: number, mixed = false): Graph {
  const root = { ...vertex('eth', 'root'), depth: 0, seed: true };
  const nodes: GraphNode[] = [root], edges: GraphEdge[] = [];
  for (let i = 1; i < count; i++) {
    const parent = mixed && i % 4 === 2 ? nodes[i - 1] : root;
    const node = { ...vertex(mixed && i % 3 === 0 ? 'bsc' : 'eth', 'member-' + i),
      depth: parent.depth + 1, parent: parent.id };
    nodes.push(node);
    const [a, b] = mixed && i % 5 === 0 ? [node, parent] : [parent, node];
    edges.push({ id: String(i), from: a.id, to: b.id, count: i % 9 + 1,
      kind: mixed && i % 11 === 0 ? 'call' : 'transfer', eventId: 'receipt-' + i });
  }
  return { nodes, edges, totalEvents: edges.length, totalNodes: nodes.length, grouped: false };
}

const viewOf = (layout: Layout, selected = layout.root) =>
  visibleGraph(layout, '', layout.nodes[selected].data.id, false, false, true);

const navigation: LinkNavigation = {
  plot: { x: 0, y: 0, width: 1280, height: 720 }, target: { x: 250, y: 360 }, dpr: 1, canvas: false,
};

test('Auto · le zoom privilégie le chemin inspecté et les preuves majeures sans modifier le graphe', () => {
  const graph = fan(4000, true);
  graph.edges[50].majorTransfer = true;
  graph.edges[54].kind = 'bridge';
  const shape = layoutGraph(graph, graph.nodes[0].id);
  for (const n of shape.nodes) n.point = n.index === shape.root ? { x: 0, y: 0, z: 0 }
    : { x: (n.index % 80 - 40) * 13, y: (Math.floor(n.index / 80) - 25) * 12, z: 0 };
  const selected = shape.index.get(graph.nodes[2].id)!;
  const view = viewOf(shape, selected);
  const original = JSON.stringify(view);
  const prepare = prepareSynthesis(shape, view, selected, new Set(), false);
  const v = projectAt(1), idle = prepare(v);
  const moving = prepare(v, navigation);
  assert.ok(moving.view.ink?.preview);
  assert.equal(prepare({ ...v, cx: v.cx + 9 }, navigation), moving);
  assert.equal(moving.membership, idle.membership);
  const visible = new Set(moving.view.links);
  assert.equal(visible.size, moving.view.links.length);
  assert.ok(visible.size <= linkWindow(v, 1, navigation).limit + 4);
  for (const i of [0, 1, 50, 54]) assert.ok(visible.has(view.links.find(l => l.data.id === graph.edges[i].id)!));
  assert.deepEqual(idle.view.links.filter(l => visible.has(l)), moving.view.links);
  const aimed = (x: number) => prepare(v, { ...navigation, target: { x, y: 360 } }).view.links;
  const left = (links: Link[]) => links.filter(l => [l.a, l.b].some(i => shape.nodes[i].point.x < -300)).length;
  assert.ok(left(aimed(250)) > left(aimed(1030)));
  const fallback = prepare(v, { ...navigation, dpr: 2, canvas: true });
  assert.ok(fallback.view.links.length < visible.size);
  assert.equal(prepare(v), idle);
  assert.equal(idle.view.links.length, view.links.length);
  assert.equal(JSON.stringify(view), original);
});

test('Auto · un déplacement vers une zone peu chargée garde tous ses liens, même parallèles', () => {
  const graph = fan(2000);
  const shape = layoutGraph(graph, graph.nodes[0].id);
  const v = projectAt(1);
  const view = viewOf(shape);
  for (const n of shape.nodes) n.point = { x: n.index < 20 ? 3000 : 0, y: 0, z: 0 };
  // Two disconnected areas and coincident strokes at the destination.
  const links = view.links.slice(0, 15).map(l => ({ ...l, a: 1, b: 2, tree: false }));
  view.links = links.concat(view.links.filter(l => l.b > 20).map(l => ({ ...l, a: 20, tree: false })));
  const prepare = prepareSynthesis(shape, view, shape.root, new Set(), false);
  const crowded = prepare(v, navigation);
  assert.ok(crowded.view.links.length < 800);
  assert.ok(crowded.view.links.every(l => l.a === 20));
  const sparse = prepare({ ...v, cx: v.cx - 3000 }, navigation);
  assert.equal(sparse.view.links.length, links.length);
  assert.ok(links.every(l => sparse.view.links.includes(l)));
  assert.equal(prepare(v).view.links.length, view.links.length);
  const small = prepareSynthesis(shape, { ...view, links }, shape.root, new Set(), false);
  assert.equal(small(v, navigation), small(v));
});

test('Auto · l’aperçu conserve les groupes et retrouve les tracés du zoom final dans les trois vues', () => {
  const graph = fan(2500, true);
  const base = layoutGraph(graph, graph.nodes[0].id);
  const chrono = chronologicalLayout(base, buildTimePlan(base, graph.nodes.map((n, i) => [n.id, 100000 + (i % 7) * 86400000])));
  const orbit = { ...base, orbital: true, nodes: base.nodes.map(n => ({ ...n, point: n.orbit })) };
  for (const shape of [base, chrono, orbit]) {
    const raw = viewOf(shape);
    const prepare = prepareSynthesis(shape, raw, shape.root, new Set());
    const v = projectAt(.05);
    const preview = prepare(v, navigation);
    const idle = prepare(v);
    assert.ok(preview.groups.length);
    assert.equal(preview.groups, idle.groups);
    assert.equal(preview.membership, idle.membership);
    assert.equal(preview.view.nodes, idle.view.nodes);
    const closer = projectAt(.12);
    const next = prepare(closer, navigation);
    assert.notEqual(next.membership, preview.membership);
    const restored = prepare(closer);
    const direct = prepareSynthesis(shape, raw, shape.root, new Set())(closer);
    assert.equal(restored.membership, next.membership);
    assert.deepEqual(restored.stats, direct.stats);
    assert.deepEqual(restored.view.links, direct.view.links);
  }
});

test('Un masquage suit les identifiants, préserve les descendants et exclut entrées, sorties, boucles et repères', () => {
  const graph = fan(50, true);
  const [root, target, child] = graph.nodes;
  assert.equal(child.parent, target.id);
  graph.edges.push(
    { id: 'loop', from: target.id, to: target.id, kind: 'call', count: 2 },
    { id: 'back', from: target.id, to: root.id, kind: 'approval', count: 3 },
    { id: 'outside', from: child.id, to: root.id, kind: 'transfer', count: 4 },
  );
  const hidden = new Map([[target.id, 'source']]);
  for (const data of [graph, { ...graph, nodes: graph.nodes.slice().reverse() }]) {
    const layout = layoutGraph(data, root.id);
    for (const family of ['relations', 'transactions', 'both'] as const) {
      const source = visibleGraph(layout, '', target.id, false, false, true, family);
      assert.equal(withoutHiddenNodes(layout, source), source);
      assert.equal(withoutHiddenNodes(layout, source, new Map([['unknown', 'source']])), source);
      const view = withoutHiddenNodes(layout, source, hidden);
      const targetIndex = layout.index.get(target.id)!;
      assert.equal(view.selectedIndex, undefined);
      assert.deepEqual(view.nodes, source.nodes.filter(n => n.index !== targetIndex));
      assert.ok(view.nodes.some(n => n.data.id === child.id));
      assert.deepEqual(view.links, source.links.filter(l => l.a !== targetIndex && l.b !== targetIndex));
      assert.equal(view.available, view.links.length);
      const reduced = prepareSynthesis(layout, view, -1, new Set())(projectAt(0.01));
      assert.equal(reduced.membership[targetIndex], -1);
      assert.equal(reduced.view.nodes.some(n => n.index === targetIndex), false);
      assert.equal(source.nodes.length, graph.nodes.length);
    }
    const all = viewOf(layout);
    const rootHidden = withoutHiddenNodes(layout, all, new Map([[root.id, 'source']]));
    assert.ok(rootHidden.nodes.some(n => n.data.id === target.id));
    assert.ok(rootHidden.links.some(l => l.data.id === 'loop'));
    const visible = new Map(all.nodes.map(n => [n.data.id, n]));
    assert.equal(signalLocator(visible, layout.index, true, hidden)({ ...target, label: target.label ?? null }), undefined);
  }
});

test('La synthèse conserve réseau, direction, niveau, calendrier, témoins, marques et contreparties', () => {
  const graph = fan(420, true);
  graph.nodes[11].label = 'Trésorerie';
  graph.nodes[12].count = 123;
  graph.nodes[15].seed = true;
  const base = layoutGraph(graph, graph.nodes[0].id);
  const dates: [string, number][] = graph.nodes.slice(0, 320).map((n, i) => [n.id, 100000 + (i % 5) * 86400000]);
  const chrono = chronologicalLayout(base, buildTimePlan(base, dates));
  const orbit: Layout = { ...base, orbital: true, nodes: base.nodes.map(n => ({ ...n, point: n.orbit,
    orbitRole: n.index === 4 ? 'counterparty' : 'foreground' })) };
  for (const shape of [base, chrono, orbit]) {
    const selected = shape.index.get(graph.nodes[2].id)!;
    const view = viewOf(shape, selected);
    view.spectrumNodes = Uint8Array.from(shape.nodes, n => n.index % 2);
    view.walletNodes = Uint8Array.from(shape.nodes, n => Number(n.index % 3 === 1));
    const pinned = new Set([graph.nodes[8].id, graph.nodes[9].id]);
    const original = JSON.stringify(view);
    const synthesize = prepareSynthesis(shape, view, selected, pinned);
    const far = projectAt(0.0001);
    const first = synthesize(far);
    assert.ok(first.groups.length && first.stats.grouped > 30);
    assert.equal(first.membership.length, shape.nodes.length);
    assert.equal(first.view.nodes.length + first.stats.grouped, shape.nodes.length);
    for (const n of shape.nodes) {
      if (n.data.seed || n.data.count || n.data.label || view.path.has(n.index) ||
          pinned.has(n.data.id) || n.orbitRole === 'counterparty') assert.equal(first.membership[n.index], -1);
    }
    const seen = new Set(first.view.nodes.map(n => n.index));
    for (const [j, g] of first.groups.entries()) {
      assert.ok(g.members.length >= 3 && g.members.includes(g.anchor));
      const bands = new Set<string>();
      for (const i of g.members) {
        const n = shape.nodes[i];
        assert.equal(first.membership[i], j);
        assert.equal(seen.has(i), false);
        seen.add(i);
        const lane = shape.timeAxis ? [timeColumnAt(n.point.x, shape.timeAxis), !!n.firstActivity]
          : shape.orbital ? n.orbitRole : [n.level, n.side];
        bands.add(JSON.stringify([lane, n.data.chain, view.spectrumNodes[i], view.walletNodes[i]]));
      }
      assert.equal(bands.size, 1);
    }
    assert.equal(seen.size, shape.nodes.length);
    const accounted = new Set<Link>();
    const anchor = (i: number) => first.groups[first.membership[i]]?.anchor ?? i;
    for (const link of first.view.links) {
      const path = first.view.ink!.routes?.get(link);
      if (!path) {
        assert.ok(first.membership[link.a] < 0 && first.membership[link.b] < 0);
        accounted.add(link);
        continue;
      }
      assert.equal(path.sources[0], link);
      for (const source of path.sources) {
        assert.ok(!accounted.has(source));
        accounted.add(source);
        assert.equal(path.a, anchor(source.a));
        assert.equal(path.b, anchor(source.b));
        assert.equal(link.data.kind, source.data.kind);
      }
      for (const id of [path.a, path.b]) {
        const group = first.groups[first.membership[id]];
        if (group) assert.ok(groupFocus(first, group)?.neighbors.has(id === path.a ? path.b : path.a));
      }
    }
    assert.equal(accounted.size + first.stats.internalLinks, view.links.length);
    assert.equal(synthesize({ ...far, cx: -4567, cy: 2890, scale: far.scale * 1.18 }), first);
    assert.equal(sameDensityLevel(far, { ...far, scale: far.scale * 1.3 }), false);
    assert.equal(sameDensityLevel(far, { ...far, sinY: 0.1 }), false);
    const close = synthesize(projectAt(24));
    assert.ok(close.stats.grouped < first.stats.grouped);
    assert.deepEqual(synthesize(far).groups, first.groups);
    assert.equal(JSON.stringify(view), original);
    assert.equal(prepareSynthesis(shape, view, selected, pinned, false)(far).stats.grouped, 0);
  }
});

for (const count of [420, 2000, 12000, 50000]) {
  test('Densité · ' + count + ' nœuds, conservation des preuves et réutilisation en déplacement', t => {
    const graph = fan(count);
    const shape = layoutGraph(graph, graph.nodes[0].id);
    const source = viewOf(shape);
    const links = new Set(source.links);
    const initial = projectAt(0.005);
    const start = performance.now();
    const prepare = prepareSynthesis(shape, source, -1, new Set());
    const overview = prepare(initial);
    const elapsed = Math.round(performance.now() - start);
    const { groups, view, stats, membership } = overview;
    assert.equal(stats.grouped + view.nodes.length, count);
    assert.ok(groups.length > 0 && groups.length < count / 3);
    assert.equal(membership.byteLength, count * Int32Array.BYTES_PER_ELEMENT);
    assert.equal(source.nodes.length, count);
    assert.equal(view.links.length + stats.omittedLinks, source.links.length);
    for (const l of view.links) {
      assert.ok(links.has(l));
      assert.ok(l.data.eventId);
      assert.equal(shape.nodes[l.a].data.id, l.data.from);
      assert.equal(shape.nodes[l.b].data.id, l.data.to);
    }
    for (let step = 0; step < 100; step++) {
      const current = prepare({ ...initial, scale: initial.scale * (1 + 0.1 * Math.sin(step)), cx: step * 30 });
      assert.equal(current, overview);
    }
    const closer = prepare(projectAt(2));
    assert.ok(closer.stats.grouped < stats.grouped);
    t.diagnostic(JSON.stringify({ count, groups: groups.length, projectedLinks: view.links.length, firstPassMs: elapsed }));
  });
}

test('Auto · mêmes extrémités, sens, nature et spectre, sans fausse boucle ni perte de preuve', () => {
  const graph = fan(10), shape = layoutGraph(graph, graph.nodes[0].id);
  const source = viewOf(shape).links;
  const groups = [{ anchor: 1, members: [1, 2, 3] }, { anchor: 5, members: [4, 5, 6] }];
  const membership = Int32Array.of(-1, 0, 0, 0, 1, 1, 1, -1, -1, -1);
  const edge = (i: number, a: number, b: number, band: number, arrows = 1): Link => ({
    ...source[i], a, b,
    flow: { pair: { ...emptyPair(String(a), String(b)), events: 1 }, kindMask: 1,
      arrows, band, width: 1 + band / 40, label: String(100 + i) },
  });
  const same = edge(0, 2, 4, 36), reversed = edge(1, 6, 3, 36, 2);
  const opposite = edge(2, 3, 5, 36, 2), both = edge(3, 2, 5, 36, 3);
  const otherBand = edge(4, 2, 6, 37), mixed = edge(5, 1, 6, 36);
  mixed.flow!.kindMask = 3;
  const internal = edge(6, 2, 3, 36), muted = edge(7, 3, 4, 36), important = edge(8, 3, 4, 36);
  muted.flow!.muted = true;
  const links = [same, reversed, opposite, both, otherBand, mixed, internal, muted, important];
  const original = JSON.stringify(links);
  const projected = projectLinks(links, new Set([important]), groups, membership);
  assert.equal(projected.links.length, 7);
  assert.equal(projected.internalLinks, 1);
  assert.equal(projected.bundledLinks, 2);
  assert.equal(projected.routes.size, 7);
  assert.deepEqual(projected.routes.get(reversed)!.sources, [reversed, same]);
  assert.equal(projected.adjacent.get(1)?.length, 7);
  assert.deepEqual(projected.adjacent.get(1), projected.adjacent.get(5));
  assert.ok(projected.routes.get(important)?.sources.length === 1);
  assert.equal(new Set([...projected.routes.values()].map(r => r.a < r.b ? r.lane : -r.lane)).size, 7);
  assert.equal(JSON.stringify(links), original);
  const missing = [same, reversed].map(link => ({ ...link, flow: { ...link.flow!, band: -1, unmeasured: true } }));
  assert.equal(projectLinks(missing, new Set(), groups, membership).bundledLinks, 0);
});

test('Auto · les anneaux sortants disparaissent en 150 ms et ne redeviennent jamais interactifs', () => {
  const graph = fan(10), shape = layoutGraph(graph, graph.nodes[0].id);
  const synth = prepareSynthesis(shape, viewOf(shape), -1, new Set());
  const far = synth(projectAt(.0001)), close = synth(projectAt(10));
  assert.equal(far.groups.length, 1);
  assert.equal(close.groups.length, 0);
  const markers = new GroupMarkers(), canvas = markerCanvas();
  const plot = { x: 0, y: 0, width: 500, height: 250 };
  const p = { x: 210, y: 105, alpha: 1, depth: 0, magnification: 1 };
  markers.paint(canvas.ctx, far.groups, shape.nodes.map(() => p), plot, labelPlacement(plot), false);
  assert.equal(markers.at(p), far.groups[0]);
  markers.zoom(far, close, 1);
  assert.ok(markers.animate(canvas.ctx, 1.075, () => p, plot));
  assert.equal(markers.at(p), undefined);
  assert.equal(markers.animate(canvas.ctx, 1.151, () => p, plot), false);
  markers.zoom(close, far, 2);
  markers.clear();
  assert.equal(markers.animate(canvas.ctx, 2.01, () => p, plot), false);
});

test('Auto · le pointage suit la même courbe que le rendu au lieu du membre masqué', () => {
  const graph = fan(10), shape = layoutGraph(graph, graph.nodes[0].id);
  const scene = prepareSynthesis(shape, viewOf(shape), -1, new Set())(projectAt(.0001));
  const link = scene.view.links[0], path = displayedRoute(link, scene.view.ink?.routes);
  assert.notEqual(path.b, link.b);
  const points = shape.nodes.map(n => ({ x: n.index === shape.root ? 0 : 240, y: n.index === link.b ? 100 : 0 }));
  const picker = new EdgePicker();
  assert.equal(picker.pick({ x: 110, y: 0 }, scene.view, points, [0], 1, false, 1, -1), link);
  assert.equal(picker.pick({ x: 120, y: 50 }, scene.view, points, [0], 1, false, 1, -1), undefined);
});

function collisions(shape: Layout, links: Link[], v: Projection, hidden?: Set<Link>) {
  const centres: XY[] = [];
  let overlap = 0;
  for (const link of links) {
    if (hidden?.has(link)) continue;
    const a = project(shape.nodes[link.a].point, v), b = project(shape.nodes[link.b].point, v);
    const curve = route(a, b, link.lane, false, !!shape.orbital);
    const dir = linkDirections(link), at = arrowAt(!!link.flow, dir);
    for (const t of dir === 3 ? [at, 1 - at] : [dir === 2 ? 1 - at : at]) {
      const p = onCurve(curve, t);
      if (centres.some(q => Math.hypot(q.x - p.x, q.y - p.y) < 10)) overlap++;
      centres.push(p);
    }
  }
  return overlap;
}

test('Les collisions secondaires baissent de moitié au minimum sans inverser ou fractionner les échanges', t => {
  const graph = fan(420);
  graph.edges[50].majorTransfer = true;
  graph.edges[54].kind = 'bridge';
  const shape = layoutGraph(graph, graph.nodes[0].id);
  for (const n of shape.nodes) n.point = n.index === shape.root ? { x: 0, y: 0, z: 0 }
    : { x: 310, y: (n.index - 210) * 1.1, z: 0 };
  const selected = shape.index.get(graph.nodes[43].id)!;
  const raw = viewOf(shape, selected);
  const links: Link[] = raw.links.map((link, i) => ({
    ...link, groupParent: i % 4 === 0,
    flow: { pair: { ...emptyPair(link.data.from, link.data.to), events: 3, majorTransfer: i === 6 },
      arrows: 1 + i % 3, width: 1 + i % 4, label: String(i) },
  }));
  const v = projectAt(1);
  for (const list of [raw.links, links]) {
    const source: MapView = { ...raw, links: list };
    const prepare = prepareSynthesis(shape, source, selected, new Set(), false);
    const { view, stats } = prepare(v);
    const ink = view.ink!;
    assert.equal(view.links.length, source.links.length);
    assert.ok(ink.hidden.size > 0);
    const secondary = list.filter(link => !ink.strong.has(link));
    const before = collisions(shape, secondary, v), after = collisions(shape, secondary, v, ink.hidden);
    t.diagnostic('Superpositions de flèches secondaires avant et après · ' + before + ' → ' + after);
    assert.ok(before > 100 && 2 * after <= before);
    let omitted = 0;
    for (const link of list) {
      assert.ok(view.links.includes(link));
      if (link.a === selected || link.b === selected || link.data.majorTransfer ||
          link.flow?.pair.majorTransfer || link.data.kind === 'bridge') {
        assert.ok(ink.strong.has(link));
        assert.ok(!ink.hidden.has(link));
      }
      if (ink.hidden.has(link)) omitted += linkDirections(link) === 3 ? 2 : 1;
    }
    assert.equal(stats.hiddenHeads, omitted);
    assert.equal(prepare(projectAt(100)).stats.hiddenHeads, 0);
    const relations = prepareSynthesis(shape, { ...source, family: 'relations' }, selected, new Set(), false);
    assert.equal(relations(v).stats.hiddenHeads, 0);
  }
});

test('Le pointage respecte les ailes visibles, la relecture et les changements de caméra', () => {
  const graph = fan(2);
  const shape = layoutGraph(graph, graph.nodes[0].id);
  const view = viewOf(shape), link = view.links[0];
  const points = shape.nodes.map(n => ({ x: n.index === link.a ? 0 : 240, y: 0 }));
  link.flow = { pair: { ...emptyPair(link.data.from, link.data.to), events: 1 }, width: 4.5, arrows: 1, label: '1' };
  const picker = new EdgePicker();
  const head = arrowHead(route(points[link.a], points[link.b], link.lane, false), 240, 4.5, 1, false, 4.5)!;
  const wing = { x: head.point.x + head.tip - head.length + 1, y: head.half * 0.9 };
  assert.equal(picker.pick(wing, view, points, [0], 1, false, 1, -1), link);
  const muted = { ...view, ink: { strong: new Set<Link>(), hidden: new Set([link]) } };
  assert.equal(picker.pick(wing, muted, points, [0], 1, false, 1, -1), undefined);
  assert.equal(picker.pick(wing, view, points, [0], 1, false, 1, -1, 20, true), undefined);
  assert.equal(picker.pick({ x: 150, y: 0 }, muted, points, [0], 1, false, 1, -1), link);
  picker.clear();
  points.forEach(p => { p.x -= 100000; });
  assert.equal(picker.pick({ x: -99900, y: 0 }, view, points, [0], 1, false, 1, -1), link);
});

test('Un pointeur à la jonction de quatre cellules ne visite jamais deux fois le même nœud', () => {
  const graph = fan(2), shape = layoutGraph(graph, graph.nodes[0].id);
  const picker = new EdgePicker(), node = { ...shape.nodes[0], radius: 1 };
  for (const scale of [1, 2, 4]) {
    const point = { x: 28 * 48 * scale, y: 7 * 48 * scale };
    const hits: number[] = [];
    picker.visitNodes(point, [{ ...node, radius: 11 * scale - 10 }], [point], n => hits.push(n.index));
    assert.deepEqual(hits, [node.index]);
  }
});

test('Cadrage ciblé et libellés évitent les contrôles sans toucher au cadrage global', () => {
  const stage = { x: 10, y: 45, width: 850, height: 420 };
  const tool = { x: 10, y: 45, width: 300, height: 380 };
  const area = focusArea(stage, [tool]);
  assert.ok(area.x >= tool.x + tool.width && area.width >= 500);
  assert.equal(focusArea(stage, []), stage);
  const strip = [{ ...tool, width: 85, height: 190 }, { ...tool, x: 95, width: 765, height: 190 }];
  const below = { ...stage, y: 241, height: 224 };
  assert.deepEqual(focusArea(stage, strip), below);
  assert.deepEqual(focusArea(stage, strip.reverse()), below);
  const labels = labelPlacement(stage, [tool]);
  assert.equal(labels.place({ x: 100, y: 100 }, 44, 5, 'selected'), undefined);
  labels.reservePoint({ x: 400, y: 200 }, 10);
  assert.equal(labels.place({ x: 400, y: 200 }, 30, 0, 'group'), undefined);
  const graph = fan(4), shape = layoutGraph(graph, graph.nodes[0].id);
  const targets = shape.nodes.slice(1);
  for (const node of targets) node.point = { x: 9000, y: 5, z: 0 };
  const frame = projectedFrame(shape, targets, area, { vertical: 1, horizontal: 1 }, camera, 0, false, true, 30);
  assert.equal(frame.target, 30);
  assert.equal(frame.dx, -9000 * frame.target);
  assert.ok(mapSpace(380, 380, 70, true).reduceFlow);
  assert.ok(!mapSpace(1040, 640, 65, false).reduceFlow);
  const normal = mapSpace(376, 635, 69, true, true);
  assert.equal(normal.brief, false);
  assert.equal(normal.flowHeight, 291);
  const short = mapSpace(361, 603, 69, true, true);
  assert.equal(short.brief, true);
  assert.ok(short.flowHeight >= 290);
  assert.equal(short.flowHeight + 69 + 43 + 160, 603);
  assert.equal(mapSpace(361, 603, 69, true, false).brief, false);
  assert.equal(mapSpace(600, 400, 56, true, true).brief, false);
});

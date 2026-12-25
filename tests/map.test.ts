import test from 'node:test';
import assert from 'node:assert/strict';
import {
  vertex,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type Kind,
} from '../packages/core/model.ts';
import {
  layoutGraph,
  visibleGraph,
  onSelectedPath,
  overviewLinkBudget,
  networks,
  type MapView,
} from '../apps/web/src/map/layout.ts';
import { advance, emptyFrame, onCurve, planAxes, route, sample } from '../apps/web/src/map/geometry.ts';
import { buildTimePlan, chronologicalLayout } from '../apps/web/src/map/chronological-plan.ts';
import { timeAxisLabels } from '../apps/web/src/map/time-axis.ts';
import type { MapDates } from '../packages/core/map-view.ts';
import { weightedView, prepareFlows, fullFlowRange, lastFlowBand } from '../apps/web/src/map/flow-view.ts';
import { packWeights, unpackWeights, weightIndices } from '../apps/web/src/map/flow-packet.ts';
import { filterCapturedLinks, type LinkFamily } from '../apps/web/src/map/link-family.ts';
import { withoutHiddenNodes } from '../apps/web/src/map/node-visibility.ts';
import { arrowHead, hitsArrow, linkHalfWidth } from '../apps/web/src/map/arrows.ts';
import { EdgePicker } from '../apps/web/src/map/picking.ts';
import { assetKey, emptyPair, type FlowMap } from '../packages/core/flows.ts';

const node = (
  name: string,
  depth: number,
  parent?: string,
  type: GraphNode['type'] = 'address',
): GraphNode => ({ ...vertex('eth', name, type), parent, depth });
const root = node('root', 0),
  left = node('left', 1, root.id),
  right = node('right', 1, root.id, 'contract'),
  child = node('child', 2, left.id);
const edge = (a: GraphNode, b: GraphNode, kind: Kind = 'transfer'): GraphEdge => ({
  id: a.id + b.id + kind,
  from: a.id,
  to: b.id,
  kind,
  count: 1,
  eventId: 'proof',
});
const linkA = edge(left, root),
  linkB = edge(root, right),
  linkC = edge(child, left);
function graph(nodes: GraphNode[], edges: GraphEdge[]): Graph {
  return { nodes, edges, totalEvents: edges.length, totalNodes: nodes.length, grouped: false };
}
test('Les familles distinguent rôles, opérations observées et rattachements communs sans modifier le voisinage', () => {
  const grouped = { ...right, groupParents: [left.id] };
  const receipt = { ...edge(root, right, 'call'), count: 0 };
  const attachment = edge(left, right, 'bridge');
  const role = { ...edge(left, child, 'call'), count: 0 };
  const call = edge(child, left, 'call');
  const cross = edge(child, right, 'approval'), loop = edge(right, right, 'operation');
  const edges = [cross, receipt, call, linkA, role, attachment, loop];
  const layout = layoutGraph(graph([root, left, grouped, child], edges), root.id);
  const read = (family: LinkFamily) => visibleGraph(layout, '', root.id, false, false, true, family);
  const ids = (v: MapView) => v.links.map(l => l.data.id).sort();
  assert.deepEqual(ids(read('relations')), [receipt, linkA, role, attachment].map(e => e.id).sort());
  assert.deepEqual(ids(read('transactions')), [cross, call, linkA, attachment, loop].map(e => e.id).sort());
  assert.deepEqual(ids(read('both')), edges.map(e => e.id).sort());
  assert.equal(read('relations').nodes, layout.nodes);
  const direct = visibleGraph(layout, 'context', left.id, true, false, true, 'transactions');
  assert.equal(direct.available, 0);
  assert.deepEqual(direct.nodes.map(n => n.data.id).sort(), [left.id, child.id].sort());

  const base = read('both');
  const data: FlowMap = {
    revision: 1, assets: [], period: { from: 1, to: 10 },
    pairs: [cross, call, linkA, attachment, loop].map((e, i) =>
      ({ ...emptyPair(e.from, e.to), ab: 1, transactions: i + 1, events: i + 1 })),
  };
  const flow = (family: LinkFamily) => prepareFlows(layout, base, data, { metric: 'transactions', asset: '', family })(fullFlowRange, true, false);
  const both = flow('both'), relations = flow('relations'), transactions = flow('transactions');
  assert.equal(both.links.length, 5);
  assert.equal(relations.links.length, 3);
  assert.equal(transactions.links.length, 5);
  assert.ok(transactions.links.every(l => l.data.count > 0));
  assert.deepEqual(relations.periodNodes, both.periodNodes);
  assert.deepEqual(relations.scale, both.scale);
  assert.equal(relations.flowStats!.measured, 3);
  assert.equal(relations.flowStats!.playable, both.flowStats!.playable);
  const packet = packWeights(both, weightIndices(layout, data));
  const restored = unpackWeights(layout, base, data, packet);
  const capture = { ...restored, links: restored.links.map((link, replayIndex) => ({ ...link, replayIndex })) };
  const displayed = filterCapturedLinks(capture, 'relations');
  assert.deepEqual(ids(displayed), ids(relations));
  assert.ok(displayed.links.some((l, i) => l.replayIndex !== i));
  for (const l of displayed.links) assert.equal(l.data, capture.links[l.replayIndex!].data);
});
test('Le plan par relation élargit progressivement les colonnes quand les branches remplissent la carte', () => {
  function axesFor(branches: number) {
    const nodes = [root], edges: GraphEdge[] = [];
    for (let i = 0; i < branches; i++) {
      const parent = node('parent-' + i, 1, root.id), leaf = node('leaf-' + i, 2, parent.id);
      nodes.push(parent, leaf);
      edges.push(edge(root, parent), edge(parent, leaf));
    }
    return planAxes(layoutGraph(graph(nodes, edges), root.id), 1412, 628);
  }
  assert.equal(axesFor(2).horizontal, 1);
  const before = axesFor(39), after = axesFor(40); // 79 puis 81 nœuds
  assert.ok(before.horizontal > 2);
  assert.ok(after.horizontal > before.horizontal && after.horizontal / before.horizontal < 1.05);
  assert.equal(after.vertical, before.vertical);
});
test('Le plan chronologique aligne les périodes UTC, isole les dates inconnues et conserve la filiation', () => {
  const graphNodes = [root, left, right, child];
  const base = layoutGraph(graph(graphNodes, [linkA, linkB, linkC]), root.id);
  const positions = base.nodes.map(n => ({ ...n.point }));
  const first = Date.UTC(2026, 11, 1, 23), last = Date.UTC(2026, 11, 9);
  const dates: MapDates = [[left.id, first], [root.id, first + 20], [right.id, last]];
  const temporal = chronologicalLayout(base, buildTimePlan(base, dates));
  const read = (id: string) => temporal.nodes[base.index.get(id)!];
  assert.deepEqual(temporal.timeAxis?.columns.map(c => c?.period ?? null), [Date.UTC(2026, 11, 1), last, null]);
  assert.equal(temporal.timeAxis?.undated, 1);
  assert.equal(read(left.id).point.x, read(root.id).point.x);
  assert.ok(read(left.id).point.y < read(root.id).point.y);
  assert.ok(read(left.id).point.x < read(right.id).point.x && read(right.id).point.x < read(child.id).point.x);
  assert.equal(read(root.id).firstActivity, first + 20);
  assert.equal(read(child.id).firstActivity, undefined);
  assert.equal(temporal.links, base.links);
  assert.deepEqual(base.nodes.map(n => n.point), positions);
  assert.deepEqual(buildTimePlan(base, dates), buildTimePlan(base, dates.toReversed()));
  assert.deepEqual(buildTimePlan(base, [[root.id, 0], [left.id, NaN]]).axis.columns, [null]);
  assert.equal(buildTimePlan(base, [[root.id, first], [left.id, first + 4]]).axis.columns.length, 3);
});
test('Une journée dense se répartit en colonnes successives et conserve les horodatages simultanés ensemble', () => {
  const all = Array.from({ length: 205 }, (_, i) => node('time-' + i, 1));
  const data = graph(all, []), base = layoutGraph(data, all[0].id);
  const day = Date.UTC(2026, 11, 11);
  const dates: MapDates = all.map((n, i) => [n.id, i < 5 ? day - (5 - i) * 86400000 : day + Math.floor(i / 3) * 1000]);
  const plan = buildTimePlan(base, dates);
  const busy = plan.axis.columns.filter(c => c?.period === day);
  assert.ok(busy.length > 8);
  assert.ok(plan.rows <= 18);
  for (let i = 1; i < busy.length; i++) assert.ok(busy[i]!.first > busy[i - 1]!.last);
  const drawn = chronologicalLayout(base, plan);
  const x = (n: GraphNode) => drawn.nodes[drawn.index.get(n.id)!].point.x;
  for (let i = 1; i < all.length; i++) {
    assert.ok(x(all[i]) >= x(all[i - 1]));
    if (dates[i][1] === dates[i - 1][1]) assert.equal(x(all[i]), x(all[i - 1]));
  }
});
test('Dix mille nœuds gardent des positions distinctes avec des milliers de dates identiques ou inconnues', () => {
  const all = Array.from({ length: 10_000 }, (_, i) => node('dense-' + i, 1));
  const base = layoutGraph(graph(all, []), all[0].id), day = Date.UTC(2026, 11, 1);
  const dates: MapDates = all.slice(0, 8500).map((n, i) => [
    n.id, i === 8499 ? day + 3 * 86400000 : day + Math.max(0, i - 4095) * 1000,
  ]);
  const plan = buildTimePlan(base, dates), { axis } = plan;
  assert.ok(plan.rows <= 100);
  assert.deepEqual(axis.extent, [day, day + 3 * 86400000]);
  assert.equal(axis.undated, 1500);
  assert.deepEqual(plan.positions, buildTimePlan(base, dates.toReversed()).positions);
  const coordinate = (i: number) => plan.positions.subarray(3 * base.index.get(all[i].id)!, 3 * base.index.get(all[i].id)! + 3);
  const occupied = new Set<string>(), horizontal = new Set<number>();
  for (let i = 0; i < all.length; i++) {
    const [x, y, stamp] = coordinate(i);
    occupied.add([x, y].join('/'));
    if (i < dates.length) {
      assert.equal(stamp, dates[i][1]);
      if (i && stamp > dates[i - 1][1]) assert.ok(x >= coordinate(i - 1)[0]);
      horizontal.add(x);
    } else {
      assert.equal(stamp, 0);
      assert.ok(x > coordinate(8499)[0]);
    }
  }
  assert.equal(occupied.size, all.length);
  assert.ok(horizontal.size > 4000);
  const labels = timeAxisLabels(axis);
  assert.equal(labels.periods.at(-1)?.label, 'Sans date');
  assert.equal(labels.periods.filter(p => p.undated).length, 1);
  assert.ok(labels.periods[0].ticks[0].end - labels.periods[0].ticks[0].start >= 39);
  assert.ok(labels.periods.at(-1)!.end > labels.periods.at(-1)!.start);
});
test('la filiation enregistrée dirige la disposition même en présence de cycles, de liens inverses et de participants Bitcoin à même profondeur', () => {
  const tx = node('same-depth', 1, left.id, 'transaction');
  const data = graph(
    [child, root, right, left, tx],
    [edge(right, child, 'call'), linkB, linkC, linkA, edge(left, tx)],
  );
  const layout = layoutGraph(data, root.id);
  const p = (n: GraphNode) => layout.nodes[layout.index.get(n.id)!];
  assert.equal(p(child).parent, p(left).index);
  assert.ok(p(child).point.x < p(left).point.x);
  assert.ok(p(child).point.z < p(left).point.z && p(left).point.z < p(root).point.z);
  assert.ok(p(left).point.x < 0 && p(right).point.x > 0);
  assert.ok(p(tx).point.x < p(left).point.x);
  assert.equal(p(right).glyph, 1);
  assert.equal(p(tx).glyph, 2);
  assert.equal(p(left).color, networks.eth);
  assert.deepEqual(
    layoutGraph(
      { ...data, nodes: [...data.nodes].reverse(), edges: [...data.edges].reverse() },
      root.id,
    ).nodes,
    layout.nodes,
  );
  const filtered = visibleGraph(layout, 'call', left.id, false);
  assert.deepEqual(
    filtered.links.map((l) => l.data.kind),
    ['call'],
  );
  const neighbors = visibleGraph(layout, '', left.id, true);
  assert.ok(neighbors.links.every((l) => l.a === p(left).index || l.b === p(left).index));
  assert.ok(!neighbors.nodes.includes(p(right)));
});
test('arrivées progressives au parent, positions continues pendant les révisions et réduction du mouvement', () => {
  const first = layoutGraph(graph([root, left], [linkA]), root.id),
    m = advance(first, emptyFrame(), 10, false);
  const next = layoutGraph(graph([root, left, child], [linkA, linkC]), root.id),
    fresh = advance(next, m, 10.15, false);
  assert.deepEqual(fresh.byId.get(left.id), m.byId.get(left.id));
  const appearing = fresh.byId.get(child.id)!;
  assert.deepEqual(appearing.from, sample(fresh.byId.get(left.id)!, appearing.born));
  const before = sample(fresh.byId.get(child.id)!, 10.25);
  assert.notDeepEqual(before, fresh.byId.get(child.id)!.to);
  const immediate = advance(next, fresh, 11, true);
  assert.deepEqual(sample(immediate.byId.get(child.id)!, 11), fresh.byId.get(child.id)!.to);
  const a = { x: 20, y: 25 },
    b = { x: 80, y: 100 };
  assert.notDeepEqual(onCurve(route(a, b, -1, false), 0.5), onCurve(route(a, b, 1, false), 0.5));
  assert.notDeepEqual(onCurve(route(a, a, 0, true), 0.5), a);
});
test('un portefeuille à nombreuses contreparties conserve ses générations et sépare ses boucles par type', () => {
  const peers = Array.from({ length: 160 }, (_, i) => node('pair' + i, 1, root.id));
  const loops = [edge(root, root, 'approval'), edge(root, root, 'call')];
  const layout = layoutGraph(
    graph([root, ...peers], [...peers.map((p) => edge(root, p)), ...loops]),
    root.id,
  );
  const leaves = layout.nodes.filter((n) => n.parent === layout.root);
  assert.equal(leaves.length, 160);
  assert.equal(new Set(leaves.map((n) => n.point.z)).size, 1);
  assert.ok(new Set(leaves.map((n) => n.point.x)).size > 1);
  assert.ok(leaves.every((n) => n.point.x > 0 && n.level === 1));
  assert.equal(new Set(leaves.map((n) => n.point.x + ',' + n.point.y)).size, leaves.length);
  const returns = layout.links.filter((l) => l.a === l.b);
  assert.equal(new Set(returns.map((l) => Math.abs(l.lane))).size, 2);
});
test('une vue dense préserve sa filiation et les compteurs, puis permet de retrouver les liens de la sélection', () => {
  const row = Array.from({ length: 48 }, (_, i) => node('n' + i, 1, root.id));
  const links = [
    ...row.map((n) => edge(root, n)),
    ...row.flatMap((a, i) => row.slice(i + 1).map((b) => edge(a, b, 'approval'))),
  ];
  const l = layoutGraph(graph([root, ...row], links), root.id),
    view = visibleGraph(l, '', root.id, false);
  assert.equal(view.links.length, overviewLinkBudget);
  assert.equal(view.available, links.length);
  const mask = new Map([[row[46].id, 'source'], [row[47].id, 'source']]);
  // The connecting edge belongs to both masked vertices, including when omitted by density.
  assert.equal(withoutHiddenNodes(l, view, mask).available, links.length - 2 * row.length + 1);
  assert.equal(view.links.filter((e) => e.tree).length, row.length);
  const relations = visibleGraph(l, '', root.id, false, false, false, 'relations');
  assert.equal(relations.links.length, row.length);
  assert.equal(relations.canSimplify, false);
  assert.equal(relations.available, row.length);
  const local = visibleGraph(l, 'approval', row[11].id, true);
  assert.equal(local.links.length, 47);
});

test('la vue allégée conserve un transfert individuel majeur même avec une seule transaction', () => {
  const peers = Array.from({ length: 48 }, (_, i) => node('dense-' + i, 1, root.id));
  const cross = peers.flatMap((from, i) => peers.slice(i + 1).map(to => ({ ...edge(from, to), count: 40 })));
  const last = cross[cross.length - 1];
  last.count = 1;
  const graphData = graph([root, ...peers], [...peers.map(n => edge(root, n)), ...cross]);
  const sparse = (g: Graph) => visibleGraph(layoutGraph(g, root.id), '', '', false);
  assert.ok(!sparse(graphData).links.some(l => l.data.id === last.id));
  const peak = { ...last, majorTransfer: true };
  graphData.edges[graphData.edges.length - 1] = peak;
  assert.ok(sparse(graphData).links.some(l => l.data.id === peak.id));
  const full = layoutGraph(graphData, root.id);
  const links = visibleGraph(full, '', peers[47].id, false, false, true);
  const flows = { revision: 1, assets: [], pairs: cross.map(l => ({
    ...emptyPair(l.from, l.to), transactions: l.count, events: l.count, ab: l.count,
  })) };
  const essential = weightedView(full, links, flows, 'transactions', '', false, false);
  assert.ok(essential.available > essential.links.length);
  assert.ok(essential.links.some(l => l.data.id === peak.id));
  assert.equal(essential.links.filter(l => l.a === links.selectedIndex || l.b === links.selectedIndex).length, 48);
  const hidden = new Map([[peers[36].id, 'source']]);
  for (const range of [fullFlowRange, { min: 1, max: lastFlowBand }]) {
    const partial = weightedView(full, links, flows, 'transactions', '', false, false, range);
    const packet = packWeights(partial, weightIndices(full, flows));
    const visible = withoutHiddenNodes(full, unpackWeights(full, links, flows, packet), hidden);
    const all = withoutHiddenNodes(full, weightedView(full, links, flows, 'transactions', '', true, false, range), hidden);
    assert.equal(visible.available, links.available - 48);
    assert.equal(visible.flowStats!.measured, all.flowStats!.measured);
    assert.equal(visible.flowMatches, all.flowMatches);
    assert.equal(visible.flowStats!.drawnMatches, visible.links.filter(l => !l.flow!.muted && !l.flow!.unmeasured).length);
    assert.ok(visible.available >= visible.flowStats!.measured);
    assert.equal(visible.flowStats!.playable, partial.flowStats!.playable);
  }
});

function reachable(view: MapView, start: number) {
  const adjacency = new Map(view.nodes.map((n) => [n.index, [] as number[]]));
  for (const { a, b } of view.links) {
    adjacency.get(a)!.push(b);
    adjacency.get(b)!.push(a);
  }
  const found = new Set([start]);
  // Set iteration also visits vertices appended during the walk.
  for (const here of found) for (const next of adjacency.get(here)!) found.add(next);
  return found;
}

test('Flux applique la même échelle de couleur et d’épaisseur à la mesure, à l’actif et aux liens de la vue', () => {
  const peers = ['a', 'b', 'c', 'd'].map((name) => node(name, 1, root.id));
  const edges = peers.map((peer) => edge(root, peer));
  const layout = layoutGraph(graph([root, ...peers], edges), root.id);
  const view = visibleGraph(layout, '', root.id, false, false, true);
  const assets = ['ETH', 'USDC'].map((symbol) => ({ id: symbol, symbol, decimals: 0 }));
  const data: FlowMap = {
    revision: 1,
    assets,
    pairs: [1, 10, 100].map((transactions, i) => ({
      ...emptyPair(edges[i].from, edges[i].to),
      transactions, events: transactions, ab: transactions,
      volumes: [0, 1].map((asset) => ({
        asset, ab: String(asset === 0 ? 100 / transactions : i ? 5 : 0), ba: '0',
        abKnown: asset === 0 || i ? 1 : 0, abUnknown: asset === 1 && !i ? 1 : 0,
        baKnown: 0, baUnknown: 0, missing: asset === 1 && !i ? 1 : 0,
      })),
    })),
  };
  const styles = (map: MapView) => map.links.map((link) => [link.color, link.flow!.width]);
  const low = ['#2686ff', 1], mid = ['#2fff4e', 2.75], high = ['#ff3339', 4.5];
  const neutral = ['#63788a', 0];
  const measured = weightedView(layout, view, data, 'transactions', '', true, false);
  assert.deepEqual(styles(measured), [low, mid, high, neutral]);
  assert.equal(measured.scale!.min, '1');
  assert.equal(measured.scale!.max, '100');
  const volume = weightedView(layout, view, data, 'volume', assetKey(assets[0]), true, false);
  assert.deepEqual(styles(volume), [high, mid, low, neutral]);
  const uniform = weightedView(layout, view, data, 'volume', assetKey(assets[1]), true, false);
  assert.deepEqual(styles(uniform), [neutral, mid, mid, neutral]);
  assert.deepEqual(uniform.scale, { min: '5 USDC', max: '5 USDC', uniform: true, swatch: mid[0] });
  assert.equal(uniform.links[0].flow!.label, 'Montant inconnu');
  const subset = { ...view, links: view.links.slice(1, 3) };
  assert.deepEqual(styles(weightedView(layout, subset, data, 'transactions', '', true, true)), [low, high]);
  const unknown = weightedView(layout, view, data, 'volume', '', true, false);
  assert.deepEqual(styles(unknown), [neutral, neutral, neutral, neutral]);
  assert.equal(unknown.scale, undefined);
  assert.equal(unknown.flowMatches, 0);
  assert.equal(unknown.flowStats!.playable, 0);
  const centered = prepareFlows(layout, view, { ...data, pairs: [data.pairs[1]] }, { metric: 'volume', asset: assetKey(assets[0]), locked: volume.flowStats!.domain });
  const stable = centered(fullFlowRange, true, false);
  assert.deepEqual(stable.scale, volume.scale);
  assert.deepEqual(styles(stable)[1], mid);
  const overflow = prepareFlows(layout, view, data, { metric: 'volume', asset: assetKey(assets[0]), locked: ['2','20'] })(fullFlowRange,true,false);
  assert.ok(overflow.flowStats!.below && overflow.flowStats!.above);
  assert.deepEqual(styles(overflow)[0], high);
  const partialData = structuredClone(data);
  Object.assign(partialData.pairs[0].volumes[0], { missing:1, abUnknown:1 });
  Object.assign(partialData.pairs[1].volumes[0], { ab:'0', undated:true });
  const partial = prepareFlows(layout, view, partialData, { metric: 'volume', asset: assetKey(assets[0]) })(fullFlowRange,true,false);
  assert.equal(partial.links[0].flow!.label, '≥ 100 ETH');
  assert.equal(partial.links[1].flow!.label, '0 ETH');
  assert.equal(partial.flowMatches, 2);
  assert.equal(partial.flowStats!.playable, 2);
  assert.deepEqual(partial.flowStats!.domain, ['0','1']);
  const emptyBand = prepareFlows(layout, view, partialData, { metric: 'volume', asset: assetKey(assets[0]) })({ min: 20, max: 30 },true,false);
  assert.equal(emptyBand.flowMatches, 0);
  assert.equal(emptyBand.flowStats!.bounds, undefined);
  const select = prepareFlows(layout, view, data, { metric: 'transactions', asset: '' });
  const middle = lastFlowBand / 2;
  const singleColor = select({ min: middle, max: middle }, false, false);
  const colored = (m: MapView) => styles({ ...m, links: m.links.filter(l => !l.flow!.muted) });
  assert.deepEqual(colored(singleColor), [mid]);
  assert.equal(singleColor.flowMatches, 1);
  assert.equal(singleColor.available, 4);
  assert.deepEqual(new Set(singleColor.links.map(l => l.data)), new Set(view.links.map(l => l.data)));
  assert.ok(singleColor.links.slice(0, 3).every(l => l.flow!.muted && l.color === '#86939e' && l.flow!.width <= 1));
  assert.deepEqual([...singleColor.spectrumNodes!], layout.nodes.map(n => Number([root.id, peers[1].id].includes(n.data.id))));
  assert.deepEqual(singleColor.flowExtent, ['10', '10']);
  assert.deepEqual(singleColor.scale, measured.scale);
  assert.equal(singleColor.nodes, view.nodes);
  assert.deepEqual(colored(select({ min: 0, max: middle }, false, false)), [low, mid]);
  assert.deepEqual(colored(select({ min: middle, max: lastFlowBand }, false, false)), [mid, high]);
  const emptyRange = select({ min: 1, max: middle - 1 }, false, false);
  assert.equal(emptyRange.flowMatches, 0);
  assert.equal(emptyRange.links.length, 4);
  assert.ok(emptyRange.links.every(l => l.flow?.muted));
  const inPeriod = prepareFlows(layout, view, { ...data, period: { from: 0, to: 1 }, pairs: data.pairs.slice(0, 2) }, { metric: 'transactions', asset: '' })({ min: 0, max: 0 }, true, false);
  assert.equal(inPeriod.links.length, 2);
  assert.equal(inPeriod.flowMatches, 1);
  assert.deepEqual([...inPeriod.periodNodes!], layout.nodes.map(n => Number([root.id, peers[0].id, peers[1].id].includes(n.data.id))));
  assert.deepEqual(styles(select(fullFlowRange, false, false)), styles(measured));
  assert.deepEqual(unpackWeights(layout, view, data, packWeights(singleColor, weightIndices(layout, data))), singleColor);
  const uniformRange = prepareFlows(layout, view, data, { metric: 'volume', asset: assetKey(assets[1]) });
  assert.equal(uniformRange({ min: middle, max: middle }, true, true).flowMatches, 2);
  assert.equal(uniformRange({ min: middle + 1, max: lastFlowBand }, true, true).flowMatches, 0);
});

test('Flux conserve la filiation et donne priorité aux plus gros volumes exacts, dans les deux sens', () => {
  const peers = Array.from({ length: 900 }, (_, i) => node('wallet' + i, 1, root.id));
  const branches = peers.map((p) => edge(root, p));
  const cross = peers.map((p, i) => edge(p, peers[(i + 1) % peers.length]));
  const last = cross.at(-1)!;
  const opposite = edge(peers[0], peers[peers.length - 1], 'approval');
  const layout = layoutGraph(graph([root, ...peers], [...branches, ...cross, opposite]), root.id);
  const view = visibleGraph(layout, '', root.id, false, false, true);
  const asset = { id: 'eth:asset', symbol: 'T', decimals: 0 };
  const data: FlowMap = {
    revision: 1,
    assets: [asset],
    pairs: cross.map((link, i) => ({
      ...emptyPair(link.from, link.to),
      transactions: 1,
      transactionsAB: 1,
      transactionsBA: 1,
      events: 2,
      ab: 1,
      ba: 1,
      volumes: [
        {
          asset: 0,
          ab: String(900719925474099300001n + BigInt(i)),
          ba: '2',
          missing: 0,
          abKnown: 1,
          baKnown: 1,
          abUnknown: 0,
          baUnknown: 0,
        },
      ],
    })),
  };
  const v = weightedView(layout, view, data, 'volume', assetKey(asset), false, false);
  assert.equal(v.available, branches.length + cross.length);
  assert.equal(v.links.filter((l) => l.tree).length, 900);
  assert.equal(reachable(v, layout.root).size, 901);
  const ranked = v.links.filter((l) => !l.tree);
  assert.equal(ranked.length, 120);
  assert.equal(ranked[0].color, '#ff3339');
  assert.ok(ranked[0].flow!.width > ranked.at(-1)!.flow!.width);
  assert.ok(ranked.every((l) => BigInt(l.flow!.pair.volumes[0].ab) >= 900719925474099300781n));
  assert.equal(
    ranked.filter((l) => l.flow?.pair.a === last.from && l.flow.pair.b === last.to).length,
    1,
  );
  assert.ok(ranked.every((l) => l.flow?.arrows === 3));
  const lowest = weightedView(layout, view, data, 'volume', assetKey(asset), false, false, { min: 0, max: 0 });
  assert.ok(lowest.links.length > 0);
  const shown = new Set(ranked.map((l) => l.data));
  const prominent = lowest.links.filter(l => !l.flow!.muted);
  assert.ok(prominent.length && prominent.every((l) => l.color === '#2686ff' && !l.tree && !shown.has(l.data)));
  assert.ok(prominent.some((l) => l.flow!.pair.volumes[0].ab === '900719925474099300001'));
  assert.equal(lowest.links.length, v.links.length);
  assert.equal(reachable(lowest, layout.root).size, 901);
  assert.deepEqual(lowest.scale, v.scale);
});

test('les flèches suivent la courbe, se séparent dans les deux sens et leurs ailes sont cliquables', () => {
  const layout = layoutGraph(graph([root, right], [linkB]), root.id);
  const raw = layout.links[0];
  const link = { ...raw, flow: { pair: { ...emptyPair(linkB.from, linkB.to), events: 2 }, width: 4.5, label: '', arrows: 3 } };
  const view = { ...visibleGraph(layout, '', '', false), links: [link] };
  const points = [{ x: 0, y: 0 }, { x: 200, y: 0 }];
  const curve = route(points[0], points[1], 0, false);
  const standard = arrowHead(curve, 200, -1, 1, false, linkHalfWidth(raw, 0.24, -1, view.path))!;
  assert.equal(standard.length, 9);
  assert.equal(standard.tip, 4.5 * 1.2);
  assert.equal(standard.half, 2.94);
  const path = new Set([raw.a, raw.b]);
  const selectedStroke = linkHalfWidth(raw, 1, raw.b, path);
  const selectedHead = arrowHead(curve, 200, -1, 1, false, selectedStroke)!;
  assert.ok(selectedHead.length > standard.length && selectedHead.half >= selectedStroke + 2);
  const thin = linkHalfWidth(link, 0.24, -1, view.path), thick = linkHalfWidth(link, 1, -1, view.path);
  const distant = arrowHead(curve, 200, 4.5, 3, false, thin)!;
  const forward = arrowHead(curve, 200, 4.5, 3, false, thick)!;
  const reverse = arrowHead(curve, 200, 4.5, 3, true, thick)!;
  assert.equal(distant.length, 20.75 * 0.78);
  assert.ok(forward.half >= 2 * thick && forward.length > distant.length);
  assert.equal(reverse.length, forward.length);
  assert.ok(forward.point.x > reverse.point.x && forward.dx > 0 && reverse.dx < 0);
  const short = arrowHead(curve, 25, 4.5, 3, false, thick)!;
  assert.ok(short.length <= 25 * 0.32 && short.half >= thick + 2);
  assert.equal(arrowHead(curve, 200, 4.5, 1, true, thick), undefined);
  const wing = { x: forward.point.x + forward.tip - forward.length + 1, y: forward.half * 0.9 };
  assert.equal(hitsArrow(wing, forward), true);
  const picker = new EdgePicker();
  assert.equal(picker.pick(wing, view, points, [0], 1, false, 1, -1), link);
  assert.equal(picker.pick(wing, view, points, [0], 1, false, 0.24, -1), undefined);
  assert.equal(picker.pick({ ...wing, y: forward.half + 2 }, view, points, [0], 1, false, 1, -1), undefined);
  picker.clear();
  assert.equal(picker.pick(wing, { ...view, family: 'relations' }, points, [0], 1, false, 1, -1), undefined);
});

test('au-delà de 850 branches, chaque nœud garde son chemin réel, y compris en filiation et en liens directs', () => {
  const peers = Array.from({ length: 1000 }, (_, i) => node('pair-' + i, 1, root.id));
  const relay = node('relai', 2, peers[0].id),
    tip = node('participant', 3, relay.id, 'transaction');
  const role = { ...edge(relay, tip, 'call'), count: 0, eventId: undefined };
  const branches = peers.map((p, i) => (i % 2 ? edge(root, p) : edge(p, root)));
  const secondary = peers.map((p, i) => edge(p, peers[(i + 1) % peers.length], 'approval'));
  const edges = [...secondary, role, ...branches, edge(relay, peers[0])];
  const layout = layoutGraph(graph([root, ...peers, relay, tip], edges), root.id);
  for (const tree of [false, true]) {
    const view = visibleGraph(layout, '', tip.id, false, tree);
    assert.equal(view.links.length, view.nodes.length - 1);
    assert.equal(view.canSimplify, !tree);
    assert.equal(view.outsideRoot, 0);
    assert.equal(reachable(view, layout.root).size, view.nodes.length);
    const trail = view.links.filter((l) => onSelectedPath(l, view.path));
    assert.deepEqual(
      new Set(trail.map((l) => l.data.id)),
      new Set([branches[0].id, edge(relay, peers[0]).id, role.id]),
    );
    assert.deepEqual(view.links.slice(-3), trail);
    assert.equal(trail.find((l) => l.data.id === role.id)?.data.count, 0);
    assert.equal(trail.find((l) => l.data.id === branches[0].id)?.data.from, peers[0].id);
  }
  const direct = visibleGraph(layout, '', root.id, true);
  assert.equal(direct.links.length, peers.length);
  assert.equal(reachable(direct, layout.root).size, direct.nodes.length);
  assert.equal(direct.canSimplify, false);
  assert.equal(visibleGraph(layout, '', tip.id, false, false, true).links.length, edges.length);
});

test('un filtre dense conserve toutes les composantes réelles et la preuve d’une boucle isolée', () => {
  const peers = Array.from({ length: 960 }, (_, i) => node('n-' + i, 1, root.id)),
    loopNode = node('boucle', 1, root.id);
  const links = [...peers, loopNode].map((n) => edge(root, n));
  const loop = edge(loopNode, loopNode, 'approval');
  for (let i = 1; i < peers.length; i++) {
    links.push(edge(peers[i - 1], peers[i], 'approval'));
    if (i > 1) links.push(edge(peers[i - 2], peers[i], 'approval'));
  }
  const l = layoutGraph(graph([root, ...peers, loopNode], [...links, loop]), root.id);
  const view = visibleGraph(l, 'approval', peers[0].id, false);
  assert.equal(view.links.length, peers.length + 1);
  assert.ok(l.links.filter(link => link.data.kind==='approval' && link.data.from===peers[0].id).every(link=>view.links.includes(link)));
  assert.ok(view.links.every((e) => e.data.kind === 'approval'));
  assert.ok(view.links.some((e) => e.data === loop));
  assert.equal(view.outsideRoot, peers.length + 1);
  assert.equal(reachable(view, l.root).size, 1);
  assert.equal(reachable(view, l.index.get(peers[0].id)!).size, peers.length);
  assert.equal(view.path.size, 0);
});

test('une filiation incomplète ou cyclique utilise seulement les liens observés et conserve les vrais îlots', () => {
  const a = node('a', 1),
    b = node('b', 2),
    c = node('c', 3),
    island = node('îlot', 1),
    other = node('autre', 2, island.id);
  a.parent = b.id;
  b.parent = a.id;
  c.parent = island.id;
  island.parent = root.id;
  const l = layoutGraph(
    graph([root, a, b, c, island, other], [edge(root, a), edge(a, b), edge(c, b), edge(other, island)]),
    root.id,
  );
  const view = visibleGraph(l, '', c.id, false, true);
  assert.equal(view.nodes.length, 6);
  assert.equal(view.links.length, 4);
  assert.equal(view.outsideRoot, 2);
  assert.deepEqual(
    [...reachable(view, l.root)].map((i) => l.nodes[i].data.id).sort(),
    [root.id, a.id, b.id, c.id].sort(),
  );
  assert.deepEqual(
    [...view.path].map((i) => l.nodes[i].data.id),
    [c.id, b.id, a.id, root.id],
  );
  assert.equal(visibleGraph(l, '', other.id, false).path.size, 0);
});

test('les 8 049 points du dossier TRON de référence se distribuent sur des sphères locales et gardent leur filiation', () => {
  const sizes = [28, 3611, 4409],
    center = node('racine-tron', 0),
    nodes = [center],
    links: GraphEdge[] = [];
  let parents = [center];
  for (const [level, size] of sizes.entries()) {
    const layer: GraphNode[] = [];
    for (let i = 0; i < size; i++) {
      const parent = parents[i % parents.length],
        n = node('p' + level + '-' + i, level + 1, parent.id);
      n.orbitSlot = Math.floor(i / parents.length);
      layer.push(n);
      links.push(edge(parent, n));
    }
    nodes.push(...layer);
    parents = layer;
  }
  const g = graph(nodes, links),
    l = layoutGraph(g, center.id),
    v = visibleGraph(l, '', center.id, false);
  assert.equal(l.nodes.length, 8049);
  assert.equal(v.links.length, 8048);
  assert.equal(reachable(v, l.root).size, 8049);
  const family = l.nodes.filter((n) => n.parent === l.root);
  const span = (dim: 'x' | 'y' | 'z') =>
    Math.max(...family.map((n) => n.orbit[dim])) - Math.min(...family.map((n) => n.orbit[dim]));
  assert.ok(span('z') > Math.min(span('x'), span('y')) * 0.5);
  assert.equal(new Set(family.map((n) => [n.orbit.x, n.orbit.y, n.orbit.z].join('/'))).size, 28);
  assert.ok(family.every((n) => n.shellRadius && n.shellRadius > 0));
  const later = node('new', 1, center.id);
  later.orbitSlot = 28;
  const grown = layoutGraph(graph([...nodes, later], [...links, edge(center, later)]), center.id);
  for (const old of family)
    assert.deepEqual(grown.nodes[grown.index.get(old.data.id)!].orbit, old.orbit);
  const first = g.nodes[1],
    second = g.nodes[2];
  const partial = layoutGraph(graph([center, second], [edge(center, second)]), center.id),
    both = layoutGraph(
      graph([center, first, second], [edge(center, first), edge(center, second)]),
      center.id,
    );
  assert.deepEqual(
    partial.nodes[partial.index.get(second.id)!].orbit,
    both.nodes[both.index.get(second.id)!].orbit,
  );
});

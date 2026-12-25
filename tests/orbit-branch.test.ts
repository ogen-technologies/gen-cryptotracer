import test from 'node:test';
import assert from 'node:assert/strict';
import { vertex, type Graph, type GraphNode, type GraphEdge } from '../packages/core/model.ts';
import { layoutGraph, visibleGraph } from '../apps/web/src/map/layout.ts';
import { orbitLayout } from '../apps/web/src/map/orbit.ts';
import { branchScene, orbitForest } from '../apps/web/src/map/orbit-branch.ts';
import { placesOf } from '../apps/web/src/map/project-placement.ts';
import { packLayout, unpackLayout } from '../apps/web/src/map/layout-packet.ts';
import { buildReplay } from '../apps/web/src/map/replay-index.ts';

function fixture() {
  const nodes: GraphNode[] = [], edges: GraphEdge[] = [];
  function connect(a: GraphNode, b: GraphNode) {
    edges.push({ id: String(edges.length), from: a.id, to: b.id, count: 1, kind: 'transfer', eventId: 'proof-' + edges.length });
  }
  function add(name: string, parent?: GraphNode, orbitSlot?: number) {
    const n = { ...vertex('tron', name), depth: parent ? parent.depth + 1 : 0, parent: parent?.id, orbitSlot };
    nodes.push(n);
    if (parent) connect(parent, n);
    return n;
  }
  const graph = (): Graph => ({ nodes, edges, totalEvents: edges.length, totalNodes: nodes.length, grouped: false });
  return { graph, add, connect };
}
test('An orbital branch retains canonical proof and replay indices, batches children and excludes unrevealed descendants', () => {
  const f = fixture(), root = f.add('root'), hub = f.add('hub', root), ext = f.add('external', root);
  const children = Array.from({ length: 93 }, (_, i) => f.add('child-' + i, hub, i));
  const inner = f.add('grandchild', children[2]); f.connect(children[0], ext); f.connect(children[2], ext);
  const g = f.graph(), base = orbitLayout(layoutGraph(g, root.id)), forest = orbitForest(base);
  const ids = (n: GraphNode) => base.index.get(n.id)!;
  const full = visibleGraph(base, '', '', false, false, true), visible = new Set(base.nodes.map(n => n.index));
  const first = branchScene(base, full, forest, visible, ids(hub), 80);
  assert.equal(first.total, 93); assert.equal(first.children.length, 80); assert.equal(first.outside, 2);
  assert.equal(first.view.nodes.length, 83); assert.equal(first.view.links.length, 83);
  assert.equal(first.layout.nodes[ids(ext)].orbitRole, 'counterparty');
  assert.ok(first.view.links.every(l => full.links.includes(l)));
  assert.ok(!first.view.nodes.some(n => n.index === ids(inner) || n.index === ids(children[80])));
  assert.notDeepEqual(first.layout.nodes[ids(hub)].point, base.nodes[ids(hub)].point);
  const all = branchScene(base, full, forest, visible, ids(hub), Infinity);
  assert.equal(all.children.length, 93);
  assert.deepEqual(all.layout.nodes[ids(children[0])].point, first.layout.nodes[ids(children[0])].point);
  const only = { ...full, links: full.links.filter(l => l.a !== ids(ext) && l.b !== ids(ext)) };
  assert.equal(branchScene(base, only, forest, visible, ids(hub), 80).outside, 1);
  const links = full.links.map((l, replayIndex) => ({ ...l, replayIndex }));
  const time = buildReplay([], [], base.nodes.length).index;
  time.nodeBorn.fill(1);
  time.edgeBorn = Uint32Array.from(links, l => l.b === ids(ext) || l.a === ids(ext) ? 20 : 2);
  const replay = branchScene(base, { ...full, links }, forest, visible, ids(hub), 80, time);
  assert.equal(replay.timeline!.nodeBorn[ids(ext)], 20);
  assert.equal(time.nodeBorn[ids(ext)], 1);
  assert.equal(replay.childRanks!.length, 93);
  assert.equal(replay.timeline!.nodeRanks.length, 83);
  assert.ok(replay.view.links.every(l => links[l.replayIndex!].data === l.data));
});
test('Multiple investigation points retain their own orbital parents through the worker packet', () => {
  const f = fixture(), a = f.add('a'), b = f.add('b', a), c = f.add('c', b), d = f.add('d', c);
  const g = { ...f.graph(), anchors: [a, d].map(n => ({ id: n.id, node: n.id, name: n.value })) };
  const base = layoutGraph(g, a.id), unpacked = unpackLayout(packLayout(base, g), g);
  for (const n of base.nodes) {
    const out = unpacked.nodes[n.index];
    assert.equal(out.orbitParent, n.orbitParent); assert.equal(out.orbitRadius, n.orbitRadius);
    assert.deepEqual(out.orbit, n.orbit);
  }
  const id = (n: GraphNode) => base.index.get(n.id)!;
  assert.equal(base.nodes[id(d)].orbitParent, -1);
  assert.equal(base.nodes[id(c)].orbitParent, id(d));
  assert.equal(base.nodes[id(c)].parent, id(b));
});
test('A growing family spreads settled neighboring branches as units and stabilizes at the next revision', () => {
  const f = fixture(), root = f.add('root');
  const hubs = Array.from({ length: 24 }, (_, i) => f.add('hub-' + i, root, i));
  const children = hubs.map(hub => Array.from({ length: 16 }, (_, i) => f.add(hub.value + '-' + i, hub, i)));
  const graph = () => ({ ...f.graph(), anchors: [{ id: 'source', node: root.id, name: 'Source' }] });
  const first = layoutGraph(graph(), root.id);
  for (let i = 0; i < 250; i++) f.add('new-' + i, children[0][i % 16], Math.floor(i / 16));
  const grown = layoutGraph(graph(), root.id, placesOf(first)), again = layoutGraph(graph(), root.id, placesOf(grown));
  let translated = 0;
  for (const [k, h] of hubs.entries()) {
    const before = first.nodes[first.index.get(h.id)!], after = grown.nodes[grown.index.get(h.id)!];
    assert.deepEqual(after.point, before.point);
    if (k === 0 || Math.hypot(after.orbit.x - before.orbit.x, after.orbit.y - before.orbit.y, after.orbit.z - before.orbit.z) < .01) continue;
    translated++;
    for (const n of children[k]) {
      const a = first.nodes[first.index.get(n.id)!].orbit, b = grown.nodes[grown.index.get(n.id)!].orbit;
      for (const axis of ['x','y','z'] as const) assert.ok(Math.abs((b[axis] - a[axis]) - (after.orbit[axis] - before.orbit[axis])) < .00001);
    }
  }
  assert.ok(translated > 0);
  for (const n of grown.nodes) assert.deepEqual(n.orbit, again.nodes[n.index].orbit);
});

test('A filtered or removed pivot falls back to its visible orbital ancestor even after a direct jump', async () => {
  const { effectScope, shallowRef, nextTick } = await import('vue');
  const { useOrbitBranches } = await import('../apps/web/src/map/use-orbit-branches.ts');
  const f = fixture(), root = f.add('root'), a = f.add('parent', root), b = f.add('pivot', a);
  f.add('leaf', b);
  const shape = orbitLayout(layoutGraph(f.graph(), root.id)), all = visibleGraph(shape, '', '', false);
  const selected = shallowRef(b.id), drawing = shallowRef({ layout: shape, view: all });
  const scope = effectScope();
  try {
    const nav = scope.run(() => useOrbitBranches({
      drawing: () => drawing.value, enabled: () => true, timeline: () => undefined, count: () => 0,
      selected: () => selected.value, select: id => { selected.value = id; },
      camera: () => ({ scale: 1.8, manual: true, framing: '', camera: { dx: 19, dy: 8, yaw: .3, pitch: .4, zoom: 2 } }),
      restore: () => {},
    }, shallowRef([])))!;
    nav.open();
    assert.equal(nav.scene.value?.layout.branchId, b.id);
    drawing.value = { layout: shape, view: { ...all, nodes: all.nodes.filter(n => n.data.id !== b.id) } };
    await nextTick();
    assert.equal(nav.scene.value?.layout.branchId, a.id);
    assert.equal(selected.value, a.id);
    drawing.value = { layout: shape, view: { ...all, nodes: [] } };
    await nextTick();
    assert.equal(nav.scene.value, undefined);
    assert.equal(nav.visits.value.length, 0);
  } finally { scope.stop(); }
});

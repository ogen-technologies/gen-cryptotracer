import test from 'node:test';
import assert from 'node:assert/strict';
import { vertex, type Graph, type GraphEdge } from '../packages/core/model.ts';
import { layoutGraph, visibleGraph } from '../apps/web/src/map/layout.ts';
import { placesOf } from '../apps/web/src/map/project-placement.ts';
import { transformSelection, worldOffset } from '../apps/web/src/map/arrange.ts';
import { arrangementGraph, selectNeighbours } from '../apps/web/src/map/arrange-selection.ts';
import { emptyPair } from '../packages/core/flows.ts';
import { project, projection } from '../apps/web/src/map/geometry.ts';

test('A 10,000-node project keeps both projections fixed when a third investigation point joins two components', () => {
  const size = 10_000,
    half = size / 2;
  const nodes = Array.from({ length: size }, (_, i) => ({
    ...vertex('tron', 'account-' + i),
    depth: i % half ? 1 : 0,
  }));
  function edge(i: number, a: number, b: number): GraphEdge {
    return { id: 'move-' + i, from: nodes[a].id, to: nodes[b].id, count: 1, kind: 'transfer' };
  }
  const edges = Array.from({ length: 25_000 }, (_, i) => {
    const n = i % size,
      base = n < half ? 0 : half;
    const peer = base + ((n - base + (1 + Math.floor(i / size)) * 3 + 4) % half);
    return edge(i, n, peer);
  });
  const anchors = [0, half].map((n) => ({
    id: 'layer-' + n,
    node: nodes[n].id,
    name: 'Point ' + n,
  }));
  const graph: Graph = {
    nodes,
    edges,
    anchors,
    totalNodes: size,
    totalEvents: edges.length,
    grouped: false,
  };
  const first = layoutGraph(graph, nodes[0].id);
  assert.equal(visibleGraph(first, '', '', false).components, 2);
  assert.notDeepEqual(
    first.nodes[first.index.get(anchors[0].node)!].orbit,
    first.nodes[first.index.get(anchors[1].node)!].orbit,
  );
  const old = placesOf(first);
  const added = { ...vertex('tron', 'new'), depth: 0 };
  const next = layoutGraph(
    {
      ...graph,
      nodes: [...nodes, added],
      anchors: [...anchors, { id: 'third', node: added.id, name: 'Third' }],
      edges: [
        ...edges,
        edge(edges.length, 0, half),
        { ...edge(edges.length + 1, 1, 2), from: added.id },
      ],
    },
    nodes[0].id,
    old,
  );
  assert.equal(visibleGraph(next, '', '', false).components, 1);
  for (const n of next.nodes)
    if (n.data.id !== added.id) {
      assert.deepEqual(n.point, old.get(n.data.id)!.point);
      assert.deepEqual(n.orbit, old.get(n.data.id)!.orbit);
    }
  const place = next.nodes[next.index.get(added.id)!];
  for (const field of ['point', 'orbit'] as const) {
    assert.ok(Object.values(place[field]).every(Number.isFinite));
    assert.ok(
      first.nodes.every(
        (n) =>
          Math.hypot(
            n[field].x - place[field].x,
            n[field].y - place[field].y,
            n[field].z - place[field].z,
          ) > 1,
      ),
    );
  }
});

test('Dragging in a stretched plan or rotated orbit follows the pointer at constant depth', () => {
  const p = { x: 22, y: -12, z: 5 };
  for (const [yaw, pitch, distance] of [
    [0, 0, 0],
    [1.3, -0.56, 0.003],
  ])
    for (const stretch of [1, 2, 4]) {
      const camera = projection(
        890,
        510,
        0.7,
        { zoom: 2.4, yaw, pitch, dx: 65, dy: 18 },
        1.6,
        distance,
        stretch,
      );
      const start = project(p, camera),
        delta = worldOffset(p, 37, -12, camera);
      const end = project({ x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z }, camera);
      assert.ok(Math.abs(end.x - start.x - 37) < 1e-8);
      assert.ok(Math.abs(end.y - start.y + 12) < 1e-8);
      assert.ok(Math.abs(end.depth - start.depth) < 1e-8);
    }
});

test('Connected primary nodes share generation columns, including after expanding a compact project', () => {
  const nodes = Array.from({length: 62}, (_, i) => ({...vertex('tron', 'account-' + i), depth: i < 2 ? 0 : 1}));
  const [a, b, hub] = nodes;
  const edges = nodes.slice(1).map((node, i): GraphEdge => ({
    id: 'edge-' + i, from: i < 2 ? a.id : hub.id, to: node.id, count: 1, kind: 'transfer',
  }));
  const graph: Graph = {nodes, edges, grouped:false, totalNodes:nodes.length, totalEvents:edges.length};
  const anchors = [a,b].map(n => ({id:n.id, node:n.id, name:n.value}));
  const canonical = layoutGraph(graph, a.id);
  const project = layoutGraph({...graph, anchors, nodes:[...nodes].reverse(), edges:[...edges].reverse()}, 'atlas');
  for (const n of canonical.nodes) {
    const placed = project.nodes[project.index.get(n.data.id)!];
    assert.deepEqual(placed.point, n.point);
    assert.equal(placed.parent, n.parent);
  }
  const leaves = project.nodes.filter(n => n.level === 2);
  assert.ok(new Set(leaves.map(n => n.point.x)).size >= 2);
  assert.equal(new Set(leaves.map(n => n.point.x + '/' + n.point.y)).size, leaves.length);
  const initial = placesOf(project);
  const moved = initial.get(b.id)!;
  initial.set(b.id, {point:{x:999,y:999,z:0}, orbit:{x:321,y:0,z:100}});
  const refreshed = layoutGraph({...graph,anchors}, a.id, initial, true);
  const again = refreshed.nodes[refreshed.index.get(b.id)!];
  assert.deepEqual(again.point,moved.point);
  assert.deepEqual(again.orbit,initial.get(b.id)!.orbit);
});

test('Neighbourhood selection follows observed directions with multiple origins, exact levels, tips and cycles', () => {
  const nodes = ['X','A','B','C','D','T','G'].map((value, i) => ({...vertex('tron', value), depth: i ? 1 : 0, ...(value === 'G' ? {count:5} : {})}));
  const by = (id: string) => nodes.find(n => n.value === id)!.id;
  const edges = [['X','A'], ['A','B'], ['B','X'], ['C','X'], ['D','C'], ['X','T'], ['B','G'], ['D','T'], ['T','T']].map(([a,b], i): GraphEdge =>
    ({ id: 'edge-' + i, from:by(a), to:by(b), kind:'transfer', count:i === 7 ? 0 : 1 }));
  const l = layoutGraph({nodes, edges, totalEvents:8, totalNodes:7, grouped:true},by('X'));
  const graph = arrangementGraph(l.nodes,l.links);
  const select = (direction: 'both'|'incoming'|'outgoing', from: number, to: number, terminals: boolean, seeds = ['X']) =>
    selectNeighbours(graph,seeds.map(by),{direction,from,to,terminals,includeSeeds:false}).sort();
  assert.deepEqual(select('outgoing',1,2,true), ['A','B','T'].map(by).sort());
  assert.deepEqual(select('outgoing',1,2,false), [by('A')]);
  assert.deepEqual(select('incoming',2,2,true), ['A','D'].map(by).sort());
  assert.deepEqual(select('both',1,1,true,['X','C','G']), ['A','B','D','T'].map(by).sort());
  const bidirectional = arrangementGraph(l.nodes, [{...l.links[0],flow:{pair:emptyPair(by('X'),by('A')),width:1,arrows:3,label:''}}]);
  assert.deepEqual([...bidirectional.incoming.get(by('X'))!],[by('A')]);
});

test('Alignment and equal spacing operate in screen space while preserving each node’s depth', () => {
  const original = new Map([['A',{x:-40,y:20,z:0}],['B',{x:-29,y:49,z:31}],['C',{x:80,y:-20,z:10}]]);
  for (const [yaw,pitch,distance] of [[0,0,0],[0.8,-0.23,0.002]]) {
    const camera=projection(860,430,0.9,{zoom:2,yaw,pitch,dx:1,dy:3},1.6,distance,2);
    for (const action of ['row','column','space-x','space-y'] as const) {
      const positions = new Map(original);
      for (const change of transformSelection(original,camera,action)) positions.set(change.node,change.position!);
      const axis=action === 'column' || action === 'space-x' ? 'x' : 'y';
      const values = [...positions].map(([id,p]) => {
        const after=project(p,camera), before=project(original.get(id)!,camera);
        assert.ok(Math.abs(after.depth-before.depth)<1e-8);
        return after[axis];
      }).sort((a,b)=>a-b);
      assert.ok(Math.abs(action.startsWith('space') ? values[0]+values[2]-2*values[1] : values[2]-values[0])<1e-8);
    }
  }
});

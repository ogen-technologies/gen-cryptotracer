import type { Graph } from '../../../../packages/core/model.ts';
import { colors, networks, structuralPriority, type Layout, type Link, type MapNode } from './layout.ts';
import { indexScene, type SceneIndex } from './visibility.ts';

const nodeStride = 17;

export interface LayoutPacket {
  meta: Pick<Layout, 'root' | 'levelWidth' | 'orbitExtent' | 'extentX' | 'extentY' | 'aspect'>;
  nodes: Float64Array;
  edges: Float64Array;
  priorities: Uint8Array;
  order: Uint32Array;
  spatial: [SceneIndex, SceneIndex];
}
export function packLayout(layout: Layout, graph: Graph): LayoutPacket {
  const sources = new Map(graph.nodes.map((n, i) => [n, i])),
    relations = new Map(graph.edges.map((e, i) => [e, i]));
  const nodes = new Float64Array(layout.nodes.length * nodeStride),
    edges = new Float64Array(layout.links.length * 6);
  for (const n of layout.nodes)
    nodes.set(
      [
        sources.get(n.data)!,
        n.point.x,
        n.point.y,
        n.point.z,
        n.orbit.x,
        n.orbit.y,
        n.orbit.z,
        n.shellRadius ?? 0,
        n.parent,
        n.level,
        n.side,
        n.glyph,
        n.radius,
        n.neighbors,
        n.index,
        n.orbitParent,
        n.orbitRadius,
      ],
      nodeStride * n.index,
    );
  layout.links.forEach((l, i) =>
    edges.set(
      [relations.get(l.data)!, l.a, l.b, l.lane, Number(l.tree), Number(!!l.groupParent)],
      6 * i,
    ),
  );
  const { root, levelWidth, orbitExtent, extentX, extentY, aspect } = layout;
  return {
    meta: { root, levelWidth, orbitExtent, extentX, extentY, aspect },
    nodes,
    edges,
    priorities: Uint8Array.from(layout.links, structuralPriority),
    order: Uint32Array.from(layout.discoveryOrder),
    spatial: [indexScene(layout, false), indexScene(layout, true)],
  };
}
export function layoutBuffers(packet: LayoutPacket) {
  return [
    packet.nodes,
    packet.edges,
    packet.priorities,
    packet.order,
    ...packet.spatial.flatMap((s) => [s.nodes.bounds, s.nodes.ids, s.links.bounds, s.links.ids]),
  ].map((a) => a.buffer as ArrayBuffer);
}
export function unpackLayout(p: LayoutPacket, graph: Graph): Layout {
  const nodes: MapNode[] = [],
    links: Link[] = [],
    index = new Map<string, number>(),
    v = p.nodes,
    e = p.edges;
  for (let i = 0; i < v.length; i += nodeStride) {
    const data = graph.nodes[v[i]],
      id = nodes.length;
    index.set(data.id, id);
    nodes.push({
      data,
      index: id,
      point: { x: v[i + 1], y: v[i + 2], z: v[i + 3] },
      orbit: { x: v[i + 4], y: v[i + 5], z: v[i + 6] },
      shellRadius: v[i + 7] || undefined,
      parent: v[i + 8],
      orbitParent: v[i + 15],
      orbitRadius: v[i + 16],
      level: v[i + 9],
      side: v[i + 10],
      glyph: v[i + 11],
      radius: v[i + 12],
      neighbors: v[i + 13],
      color: id === p.meta.root ? colors.root : networks[data.chain],
    });
  }
  for(const anchor of graph.anchors ?? []) {
    const i=index.get(anchor.node);
    if(i!==undefined) nodes[i].color=colors.root;
  }
  for (let i = 0; i < e.length; i += 6) {
    const data = graph.edges[e[i]];
    links.push({
      data,
      a: e[i + 1],
      b: e[i + 2],
      lane: e[i + 3],
      tree: !!e[i + 4],
      groupParent: !!e[i + 5],
      priority: p.priorities[i / 6],
      color: colors[data.count ? data.kind : 'context'],
    });
  }
  return {
    ...p.meta,
    anchors:graph.anchors,
    nodes,
    links,
    index,
    discoveryOrder: Array.from(p.order),
    spatial: p.spatial,
  };
}

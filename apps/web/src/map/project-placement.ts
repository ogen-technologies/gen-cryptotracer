import type { Graph, GraphEdge, GraphNode } from '../../../../packages/core/model.ts';
import { spreadGrowingFamilies } from './orbit-spacing.ts';
import { colors, type Layout, type MapNode, type Point } from './layout.ts';

type Tree = (graph: Graph, root: string, withOrbit?: boolean) => Layout;
export type Places = Map<string, { point: Point; orbit: Point; orbitRadius?: number; orbitParent?: string | null }>;
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const diff = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

/** Each connected component gets one discovery tree in Plan, even when it contains several primary nodes. */
function placePlanComponents(graph: Graph, layout: Layout, tree: Tree, roots: number[]) {
  const component = new Int32Array(layout.nodes.length);
  const parts: { nodes: GraphNode[]; edges: GraphEdge[]; root: string }[] = [];
  for (const i of layout.discoveryOrder) {
    const node = layout.nodes[i];
    if (node.parent < 0) {
      component[i] = parts.length;
      parts.push({ nodes: [], edges: [], root: node.data.id });
    } else component[i] = component[node.parent];
    parts[component[i]].nodes.push(node.data);
  }
  if (parts.length <= 1) return;
  for (const i of [...roots].reverse()) parts[component[i]].root = layout.nodes[i].data.id;
  const byEdge = new Map(layout.links.map(link => [link.data, link]));
  for (const link of layout.links) {
    parts[component[link.a]].edges.push(link.data);
    link.tree = false;
  }
  const columns = Math.ceil(Math.sqrt(parts.length));
  let x = 0, y = 0, height = 0;
  let firstOrigin: Point | undefined;
  layout.discoveryOrder = [];
  parts.forEach((part, index) => {
    const cell = tree({ ...graph, nodes: part.nodes, edges: part.edges, anchors: undefined }, part.root, false);
    if (index && index % columns === 0) { x = 0; y += height + 128; height = 0; }
    let left = 0, right = 0, top = 0, bottom = 0;
    for (const { point } of cell.nodes) {
      left = Math.min(left, point.x); right = Math.max(right, point.x);
      top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
    }
    const origin = { x: x - left, y: y - top, z: 0 };
    firstOrigin ??= origin;
    const offset = diff(origin, firstOrigin);
    for (const i of cell.discoveryOrder) {
      const n = cell.nodes[i], target = layout.nodes[layout.index.get(n.data.id)!];
      target.point = add(n.point, offset);
      target.level = n.level;
      target.side = n.side;
      target.parent = n.parent < 0 ? -1 : layout.index.get(cell.nodes[n.parent].data.id)!;
      layout.discoveryOrder.push(target.index);
    }
    for (const link of cell.links) if (link.tree) byEdge.get(link.data)!.tree = true;
    x += right - left + 180;
    height = Math.max(height, bottom - top);
  });
}

/** Divide the observed adjacency among the nearest investigation points; cross-point edges remain evidence. */
export function arrangeProject(graph: Graph, layout: Layout, tree: Tree) {
  const anchors = graph.anchors ?? [];
  if (!anchors.length || !layout.nodes.length) return;
  const roots = [
    ...new Set(
      anchors.flatMap((a) => (layout.index.has(a.node) ? [layout.index.get(a.node)!] : [])),
    ),
  ];
  for (const root of roots) {
    layout.nodes[root].radius = 8;
    layout.nodes[root].color = colors.root;
  }
  placePlanComponents(graph, layout, tree, roots);
  if (roots.length < 2) return;
  const adjacent = layout.nodes.map(() => [] as number[]);
  for (const link of layout.links) {
    adjacent[link.a].push(link.b);
    adjacent[link.b].push(link.a);
  }
  const owner = new Int32Array(layout.nodes.length).fill(-1),
    queue = [...roots];
  roots.forEach((root, i) => (owner[root] = i));
  let head = 0;
  function expand() {
    while (head < queue.length) {
      const n = queue[head++];
      for (const other of adjacent[n])
        if (owner[other] === -1) {
          owner[other] = owner[n];
          queue.push(other);
        }
    }
  }
  expand();
  for (let n = 0; n < owner.length; n++)
    if (owner[n] === -1) {
      owner[n] = roots.length;
      roots.push(n);
      queue.push(n);
      expand();
    }
  const parts = roots.map(() => ({ nodes: [] as GraphNode[], edges: [] as GraphEdge[] }));
  for (const node of layout.nodes) parts[owner[node.index]].nodes.push(node.data);
  for (const l of layout.links) {
    if (owner[l.a] === owner[l.b]) parts[owner[l.a]].edges.push(l.data);
  }
  const local = parts.map((p, i) =>
    tree({ ...graph, ...p, anchors: undefined }, layout.nodes[roots[i]].data.id),
  );
  const cols = Math.ceil(Math.sqrt(local.length));
  let orbitX = 0, orbitY = 0, rowHeight = 0;
  for (let i = 0; i < local.length; i++) {
    const cell = local[i];
    if (i && i % cols === 0) {
      orbitX = 0;
      orbitY += rowHeight + 150;
      rowHeight = 0;
    }
    const sphere = {
      x: orbitX + cell.orbitExtent - local[0].orbitExtent,
      y: orbitY + cell.orbitExtent - local[0].orbitExtent,
      z: 0,
    };
    for (const index of cell.discoveryOrder) {
      const n = cell.nodes[index],
        dest = layout.nodes[layout.index.get(n.data.id)!];
      dest.orbit = add(n.orbit, sphere);
      dest.shellRadius = n.shellRadius;
      dest.orbitParent = n.orbitParent < 0 ? -1 : layout.index.get(cell.nodes[n.orbitParent].data.id)!;
      dest.orbitRadius = n.orbitRadius;
    }
    orbitX += cell.orbitExtent * 2 + 180;
    rowHeight = Math.max(rowHeight, 2 * cell.orbitExtent);
  }
}
export function placesOf(layout: Layout): Places {
  return new Map(layout.nodes.map(n => [n.data.id, {
    point: n.point, orbit: n.orbit, orbitRadius: n.orbitRadius,
    orbitParent: layout.nodes[n.orbitParent]?.data.id ?? null,
  }]));
}
// Orbit has its own forest when several collection points share a connected component.
function orbitalForest(nodes: MapNode[]) {
  const children = nodes.map(() => [] as number[]), order: number[] = [];
  for (const n of nodes) {
    if (n.orbitParent < 0) order.push(n.index);
    else children[n.orbitParent].push(n.index);
  }
  for (let i = 0; i < order.length; i++) for (const child of children[order[i]]) order.push(child);
  return { order, children };
}

/** Preserve existing world positions and translate a settled subtree by any extra clearance it needs. */
export function settleProject(layout: Layout, previous?: Places, freshPlan = false) {
  for (const field of ['point', 'orbit'] as const) {
    if (!previous?.size || freshPlan && field === 'point') continue;
    const planned = layout.nodes.map((n) => n[field]);
    const planar = field === 'point';
    const lanes = new Map<string, number>();
    const laneKey = (n: MapNode) => n.parent + '/' + n.side + '/' + (n.side ? planned[n.index].x : planned[n.index].y);
    const occupied = new Map<string, Point[]>(),
      gap = planar ? 22 : 24;
    const cell = (n: number) => Math.floor(n / gap);
    const key = (x: number, y: number, z: number) => x + '/' + y + '/' + z;
    function remember(p: Point) {
      const k = key(cell(p.x), cell(p.y), planar ? 0 : cell(p.z)),
        list = occupied.get(k);
      if (list) list.push(p);
      else occupied.set(k, [p]);
    }
    function crowded(p: Point) {
      for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++)
          for (let z = planar ? 0 : -1; z <= (planar ? 0 : 1); z++)
            if (
              occupied
                .get(key(cell(p.x) + x, cell(p.y) + y, planar ? 0 : cell(p.z) + z))
                ?.some((q) => Math.hypot(q.x - p.x, q.y - p.y, planar ? 0 : q.z - p.z) < gap)
            )
              return true;
      return false;
    }
    const forest = planar ? undefined : orbitalForest(layout.nodes);
    const order = forest?.order ?? layout.discoveryOrder;
    for (const i of order) {
      const n = layout.nodes[i];
      const prior = previous.get(n.data.id);
      if (prior) {
        n[field] = prior[field];
        remember(n[field]);
        if (planar && n.parent >= 0) {
          const lane = laneKey(n);
          if (!lanes.has(lane)) lanes.set(lane, n.side ? prior.point.x : prior.point.y);
        }
      }
    }
    for (const i of order) {
      const n = layout.nodes[i];
      const parent = planar ? n.parent : n.orbitParent;
      if (previous.has(n.data.id)) continue;
      let origin =
        parent >= 0
          ? add(planned[i], diff(layout.nodes[parent][field], planned[parent]))
          : planned[i];
      if (planar && n.parent >= 0) {
        const lane = lanes.get(laneKey(n));
        if (lane !== undefined) origin = n.side ? { ...origin, x: lane } : { ...origin, y: lane };
      }
      let p = origin;
      for (let attempt = 1; crowded(p); attempt++) {
        if (planar) {
          const step = Math.ceil(attempt / 2) * (attempt % 2 ? 32 : -32);
          p = n.side ? { ...origin, y: origin.y + step } : { ...origin, x: origin.x + step };
        } else {
          const angle = attempt * 2.399963, r = gap * Math.sqrt(attempt);
          p = { x: origin.x + Math.cos(angle) * r, y: origin.y + Math.sin(angle) * r, z: origin.z };
        }
      }
      n[field] = p;
      remember(p);
    }
    // A new primary repartitions ownership. Preserve the existing world frame for that revision.
    if (forest && layout.nodes.every(n => n.orbitParent >= 0 || previous.get(n.data.id)?.orbitParent === null))
      spreadGrowingFamilies(layout.nodes, order, forest.children, previous);
  }
  updateExtents(layout);
}
export function updateExtents(layout: Layout) {
  let x = 115,
    y = 75,
    r = 90,
    minX = 0,
    maxX = 0,
    minY = 0,
    maxY = 0;
  for (const n of layout.nodes) {
    x = Math.max(x, Math.abs(n.point.x) + Math.abs(n.point.z) * 0.2);
    y = Math.max(y, Math.abs(n.point.y) + Math.abs(n.point.z) * 0.25);
    minX = Math.min(minX, n.point.x);
    maxX = Math.max(maxX, n.point.x);
    minY = Math.min(minY, n.point.y);
    maxY = Math.max(maxY, n.point.y);
    r = Math.max(r, Math.hypot(n.orbit.x, n.orbit.y, n.orbit.z));
  }
  Object.assign(layout, {
    extentX: x,
    extentY: y,
    orbitExtent: r,
    aspect: Math.max(100, maxX - minX) / Math.max(80, maxY - minY),
  });
}

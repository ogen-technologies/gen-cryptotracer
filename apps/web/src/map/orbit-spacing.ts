import type { MapNode, Point } from './layout.ts';

const length = (p: Point) => Math.hypot(p.x, p.y, p.z);
const key = (x: number, y: number, z: number) => x + '/' + y + '/' + z;
interface Sphere extends Point { radius: number }

// Insert large envelopes first. Each size class needs at most 27 cell lookups per query.
function clearanceGrid() {
  const levels = new Map<number, Map<string, Sphere[]>>();
  return {
    add(p: Sphere) {
      const size = 2 ** Math.ceil(Math.log2(2 * p.radius));
      let cells = levels.get(size);
      if (!cells) levels.set(size, cells = new Map());
      const cell = key(Math.floor(p.x / size), Math.floor(p.y / size), Math.floor(p.z / size));
      const list = cells.get(cell);
      if (list) list.push(p);
      else cells.set(cell, [p]);
    },
    distance(ray: Point, start: number, radius: number) {
      let d = start;
      for (;;) {
        let next = d;
        const x = ray.x * d, y = ray.y * d, z = ray.z * d;
        for (const [size, cells] of levels) {
          const cx = Math.floor(x / size), cy = Math.floor(y / size), cz = Math.floor(z / size);
          for (let i = cx - 1; i <= cx + 1; i++)
            for (let j = cy - 1; j <= cy + 1; j++)
              for (let k = cz - 1; k <= cz + 1; k++) {
                const neighbors = cells.get(key(i, j, k));
                if (!neighbors) continue;
                for (const q of neighbors) {
                  const gap = radius + q.radius, dx = q.x - x, dy = q.y - y, dz = q.z - z;
                  const squared = dx * dx + dy * dy + dz * dz;
                  if (squared >= gap * gap) continue;
                  const along = dx * ray.x + dy * ray.y + dz * ray.z;
                  next = Math.max(next, d + along + Math.sqrt(along * along + gap * gap - squared) + 1);
                }
              }
        }
        if (next === d) return d;
        d = next;
      }
    },
  };
}

function clearFamily(nodes: MapNode[], children: number[][], family: number[], relative: (i: number) => Point,
  move: (i: number, center: Point, before: Point) => void) {
  const hubs = family.filter(i => children[i].length && !nodes[i].data.count);
  if (hubs.length > 1) {
    hubs.sort((a, b) => nodes[b].orbitRadius - nodes[a].orbitRadius ||
      (nodes[a].data.orbitSlot ?? a) - (nodes[b].data.orbitSlot ?? b) || a - b);
    const grid = clearanceGrid();
    for (const i of hubs) {
      const p = relative(i), d = length(p);
      if (!d) continue;
      const ray = { x: p.x / d, y: p.y / d, z: p.z / d };
      // Hollow shells can share outer space. Reserve their dense central region.
      const radius = nodes[i].orbitRadius * 0.35;
      const distance = grid.distance(ray, d, radius);
      const center = distance > d ? { x: ray.x * distance, y: ray.y * distance, z: ray.z * distance } : p;
      if (distance > d) move(i, center, p);
      grid.add({ ...center, radius });
    }
  }
}

/** Resolve in local coordinates, from leaves to roots. Recompose world space once per node. */
export function separateOrbitFamilies(nodes: MapNode[], children: number[][], order: number[]) {
  const offsets = nodes.map(n => {
    n.orbitParent = n.parent;
    if (n.parent < 0) return n.orbit;
    const p = nodes[n.parent].orbit;
    return { x: n.orbit.x - p.x, y: n.orbit.y - p.y, z: n.orbit.z - p.z };
  });
  for (let k = order.length - 1; k >= 0; k--) {
    const id = order[k], parent = nodes[id], family = children[id];
    if (!family.length || parent.data.count) {
      parent.orbitRadius = parent.radius;
      continue;
    }
    // Single glyphs on the original shells already have their own spacing.
    if (family.length > 1) clearFamily(nodes, children, family, i => offsets[i], (i, p) => { offsets[i] = p; });
    const samples: number[] = [];
    for (const i of family) {
      const a = offsets[i];
      samples.push(length(a) + nodes[i].radius);
      if (!nodes[i].data.count) for (const j of children[i]) {
        const b = offsets[j];
        samples.push(Math.hypot(a.x + b.x, a.y + b.y, a.z + b.z) + nodes[j].radius);
      }
    }
    samples.sort((a, b) => a - b);
    parent.orbitRadius = Math.max(parent.radius, samples[Math.ceil(samples.length * 0.9) - 1] ?? 0);
  }
  let extent = 90;
  for (const i of order) {
    const n = nodes[i], p = offsets[i];
    if (n.parent >= 0) {
      const base = nodes[n.parent].orbit;
      n.orbit = { x: base.x + p.x, y: base.y + p.y, z: base.z + p.z };
    }
    extent = Math.max(extent, length(n.orbit));
  }
  return extent;
}


// Only families whose occupied footprint grew need another collision pass. Work from actual
// settled centers so that bursts, merges and previous displacements cannot accumulate drift.
export function spreadGrowingFamilies(nodes: MapNode[], order: number[], children: number[][],
  previous: import('./project-placement.ts').Places) {
  const shifts = new Map<number, Point>();
  for (const id of order) {
    const parent = nodes[id], family = children[id];
    if (family.length < 2 || !family.some(i => {
      const n = nodes[i], old = previous.get(n.data.id);
      return children[i].length && (!old || old.orbitParent === parent.data.id &&
        old.orbitRadius !== undefined && n.orbitRadius > old.orbitRadius + 0.01);
    })) continue;
    const origin = parent.orbit;
    clearFamily(nodes, children, family, i => {
      const p = nodes[i].orbit;
      return { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z };
    }, (i, p, before) => shifts.set(i, { x: p.x - before.x, y: p.y - before.y, z: p.z - before.z }));
  }
  if (!shifts.size) return;
  for (const i of order) {
    const n = nodes[i], parent = shifts.get(n.orbitParent);
    let shift = shifts.get(i);
    if (parent) {
      shift = shift ? { x: shift.x + parent.x, y: shift.y + parent.y, z: shift.z + parent.z } : parent;
      shifts.set(i, shift);
    }
    if (shift) n.orbit = { x: n.orbit.x + shift.x, y: n.orbit.y + shift.y, z: n.orbit.z + shift.z };
  }
}

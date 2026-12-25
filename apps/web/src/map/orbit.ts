import { separateOrbitFamilies } from './orbit-spacing.ts';
import type { Layout, MapNode } from './layout.ts';

// Rotate each family's local axes as well as its longitude. In particular, single-child
// branches should not all grow towards the same global pole.
function orientation(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const sample = () => {
    hash = (hash + 0x9e3779b9) >>> 0;
    let bits = Math.imul(hash ^ (hash >>> 16), 0x21f0aaad);
    bits = Math.imul(bits ^ (bits >>> 15), 0x735a2d97);
    return ((bits ^ (bits >>> 15)) >>> 0) / 4294967296;
  };
  const yaw = sample() * Math.PI * 2,
    cosTilt = sample() * 2 - 1;
  return {
    cosYaw: Math.cos(yaw),
    sinYaw: Math.sin(yaw),
    cosTilt,
    sinTilt: Math.sqrt(1 - cosTilt * cosTilt),
    roll: sample() * Math.PI * 2,
  };
}
// Fixed-capacity shells keep an existing direction when another sibling is revealed.
function direction(slot: number, angle: number) {
  // Grow the radial distance continuously with occupied volume at a fixed slot.
  const shell = Math.cbrt(1 + slot / 12);
  let capacity = 12;
  while (slot >= capacity) {
    slot -= capacity;
    capacity *= 4;
  }
  let stride = Math.floor(capacity * 0.618);
  while (stride % 2 === 0 || stride % 3 === 0) stride++;
  const row = (slot * stride) % capacity;
  const z = 1 - (2 * (row + 0.5)) / capacity,
    azimuth = row * 2.399963229728653 + angle;
  const r = Math.sqrt(1 - z * z);
  return { x: r * Math.cos(azimuth), y: r * Math.sin(azimuth), z, shell };
}
export function placeOrbit(nodes: MapNode[], children: number[][], order: number[], root: number) {
  const subtree = new Float64Array(nodes.length).fill(1);
  for (let i = order.length - 1; i >= 0; i--) {
    const n = nodes[order[i]];
    if (n.parent >= 0) subtree[n.parent] += subtree[n.index];
  }
  const footprints = nodes.map((n) =>
    Math.max(8, 19 * Math.sqrt(children[n.index].length), 16 * Math.cbrt(subtree[n.index]) - 9),
  );
  let extent = 90,
    islands = 0;
  for (const id of order) {
    const parent = nodes[id];
    if (id !== root && parent.parent < 0) {
      const v = direction(islands++, 0);
      const distance = extent + footprints[id] + 150;
      parent.orbit = { x: v.x * distance, y: v.y * distance, z: v.z * distance };
      extent = Math.max(extent, distance);
    }
    const family = children[id];
    if (!family.length) continue;
    const basis = orientation(parent.data.id);
    let spacing = 65;
    const occupied = new Set<number>();
    for (const i of family) {
      spacing = Math.max(spacing, footprints[i] * 1.8 + 45);
      const n = nodes[i];
      if (n.data.parent === parent.data.id && n.data.orbitSlot != null) occupied.add(n.data.orbitSlot);
    }
    // A wide, nested fan needs space for its own satellites at overview scale.
    if (id !== root) spacing *= 1 + 0.3 * Math.min(1, (family.length - 1) / 32);
    if (family.length > 1) parent.shellRadius = spacing;
    let next = 0;
    for (const i of family) {
      const child = nodes[i];
      let slot = child.data.parent === parent.data.id ? child.data.orbitSlot : undefined;
      if (slot == null) {
        while (occupied.has(next)) next++;
        slot = next++;
      }
      const d = direction(slot, basis.roll),
        radius = spacing * d.shell,
        p = parent.orbit;
      // Lean subsequent local spheres away from the core while keeping a full 3D spread.
      const outward = id === root ? 0 : 0.45 / Math.max(1, Math.hypot(p.x, p.y, p.z));
      const tilted = d.x * basis.cosTilt + d.z * basis.sinTilt;
      const x = tilted * basis.cosYaw - d.y * basis.sinYaw + p.x * outward,
        y = tilted * basis.sinYaw + d.y * basis.cosYaw + p.y * outward,
        z = d.z * basis.cosTilt - d.x * basis.sinTilt + p.z * outward;
      const scale = radius / Math.hypot(x, y, z);
      child.orbit = { x: p.x + x * scale, y: p.y + y * scale, z: p.z + z * scale };
      extent = Math.max(extent, Math.hypot(child.orbit.x, child.orbit.y, child.orbit.z));
    }
  }
  return separateOrbitFamilies(nodes, children, order);
}
export function orbitLayout(base: Layout): Layout {
  return {
    ...base,
    orbital: true,
    nodes: base.nodes.map((n) => ({ ...n, point: n.orbit })),
    extentX: base.orbitExtent,
    extentY: base.orbitExtent,
    aspect: 1,
  };
}

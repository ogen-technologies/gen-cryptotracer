import { clamp, type ViewportArea, type XY } from './geometry.ts';

export const labelHeight = 20;
const gap = 4;
export interface LabelBox extends XY {
  width: number;
}
type LabelKind = 'address' | 'name' | 'selected' | 'amount' | 'group';

// Use screen coordinates in both projections. Only labels on nearby rows can collide.
export function labelPlacement(area: ViewportArea, blocked: readonly ViewportArea[] = []) {
  const rows = new Map<number, LabelBox[]>();
  // Occupied group centres have priority over secondary addresses and badges.
  // Keep the grid local to this paint, independent of node-label quotas.
  const cells = new Map<number, XY | null>();
  const pitch = 14;
  const cell = (x: number, y: number) => y * 65536 + x;
  function nearGroup(x: number, y: number, width: number, height: number, except?: XY) {
    if (!cells.size) return false;
    for (let row = Math.floor(y / pitch); row <= Math.floor((y + height) / pitch); row++) {
      for (let col = Math.floor(x / pitch); col <= Math.floor((x + width) / pitch); col++) {
        const p = cells.get(cell(col, row));
        if (p === null || (p && p !== except && p.x >= x && p.x <= x + width && p.y >= y && p.y <= y + height))
          return true;
      }
    }
    return false;
  }
  const right = area.x + area.width,
    bottom = area.y + area.height;
  let count = 0;
  function reserve(box: LabelBox) {
    const row = Math.floor(box.y / (labelHeight + gap));
    const neighbors = rows.get(row);
    if (neighbors) neighbors.push(box);
    else rows.set(row, [box]);
  }
  function free(x: number, y: number, width: number, height: number, allowOverlap = false) {
    if (blocked.some(b => x < b.x + b.width + gap && x + width + gap > b.x &&
        y < b.y + b.height + gap && y + height + gap > b.y)) return false;
    if (allowOverlap) return true;
    const row = Math.floor(y / (labelHeight + gap));
    const last = Math.floor((y + height + gap) / (labelHeight + gap));
    for (let i = row - 1; i <= last; i++) {
      if (rows.get(i)?.some(b => y < b.y + labelHeight + gap && b.y < y + height + gap &&
          b.x < x + width + gap && x < b.x + b.width + gap)) return false;
    }
    return true;
  }
  function place(p: XY, width: number, offset: number, kind: LabelKind) {
    const height = labelHeight;
    if (area.height < height || area.width < 18) return;
    width = Math.min(width, area.width);
    const center = p.x - width / 2;
    let fallback: XY | undefined;
    const accept = (x: number, y: number, force = false) => {
      x = clamp(x, area.x, right - width);
      if (y < area.y || y + height > bottom) return;
      if (!free(x, y, width, height, force)) return;
      if (!force && nearGroup(x - 5, y - 5, width + 10, height + 10, kind === 'group' ? p : undefined)) {
        if (kind === 'name' || kind === 'selected') fallback ??= { x, y };
        return;
      }
      const box = { x, y, width };
      reserve(box);
      count++;
      return box;
    };
    if (kind === 'group') {
      // The badge replaces the dot at the end of its incoming curves. Keep it
      // on that anchor, or fall back to a dot without displacing the routes.
      return accept(center, p.y - height / 2);
    }
    let box = kind === 'amount' ? accept(center, p.y - height / 2) : undefined;
    box ??= accept(center, p.y + offset) ?? accept(center, p.y - offset - height);
    if (!box && kind !== 'address') {
      // Addresses at the same depth in Plan often project onto one column.
      // Keep those public names near their anchors, including when several anchors coincide.
      for (const dy of [0, -24, 24, -48, 48, -72, 72]) {
        const top = p.y - height / 2 + dy;
        box = accept(p.x + offset + gap, top) ?? accept(p.x - offset - gap - width, top);
        if (box) break;
        if (dy) box = accept(center, top);
        if (box) break;
      }
    }
    return (
      box ??
      (fallback && accept(fallback.x, fallback.y, true)) ??
      (kind === 'selected'
        ? accept(center, clamp(p.y + offset, area.y, bottom - height), true)
        : undefined)
    );
  }
  return {
    place,
    free,
    reserveGroup(p: XY) {
      const key = cell(Math.floor(p.x / pitch), Math.floor(p.y / pitch));
      cells.set(key, cells.has(key) ? null : p);
    },
    crowded(p: XY) {
      return nearGroup(p.x - pitch, p.y - pitch, 2 * pitch, 2 * pitch, p);
    },
    reservePoint(p: XY, radius: number) {
      reserve({ x: p.x - radius, y: p.y - labelHeight / 2, width: radius * 2 });
    },
    get count() {
      return count;
    },
  };
}

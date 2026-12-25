/** World coordinates are independent of zoom, viewport and investigation evidence. */
export type ProjectionMode = 'plan' | 'orbit';
export interface Coordinates {
  x: number;
  y: number;
  z: number;
}
export interface NodePosition extends Coordinates {
  node: string;
  mode: ProjectionMode;
}
export interface PositionChange {
  node: string;
  position: Coordinates | null;
}
export interface LayoutEdit {
  mode: ProjectionMode;
  changes: PositionChange[];
  revision: number;
}
export interface ProjectPositions {
  revision: number;
  positions: NodePosition[];
}
export function validPosition(value: unknown): value is Coordinates {
  if (!value || typeof value !== 'object') return false;
  const { x, y, z } = value as Partial<Coordinates>;
  return [x, y, z].every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e9);
}
export function validChanges(value: unknown): value is PositionChange[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (c) =>
        c &&
        typeof c.node === 'string' &&
        c.node &&
        (c.position === null || validPosition(c.position)),
    ) &&
    new Set(value.map((c) => c.node)).size === value.length
  );
}

import { project, type Projection, type XY } from './geometry.ts';
import type { Coordinates, PositionChange } from '../../../../packages/core/project-layout.ts';

export function worldOffset(p: Coordinates, dx: number, dy: number, v: Projection): Coordinates {
  const scale = v.scale * project(p, v).magnification;
  const x = dx / (scale * v.horizontal),
    y = dy / scale,
    z = -y * v.sinP;
  return { x: x * v.cosY - z * v.sinY, y: (y * v.cosP) / v.spread, z: x * v.sinY + z * v.cosY };
}
interface Actions {
  pick(p: XY): string | undefined;
  within(a: XY, b: XY): string[];
  position(id: string): Coordinates | undefined;
  projection(): Projection | undefined;
  preview(changes: PositionChange[]): void;
  restore(): void;
  commit(changes: PositionChange[]): void;
  selected(ids: string[], keepSeeds: boolean): void;
  active(value: boolean): void;
  draw(): void;
  keyboard(): string | undefined;
  undo(): void;
  redo(): void;
  close(): void;
}
export type ArrangementTransform = 'left' | 'right' | 'up' | 'down' | 'row' | 'column' | 'space-x' | 'space-y';
function translate(original: Map<string, Coordinates>, delta: Coordinates): PositionChange[] {
  return [...original].map(([node, p]) => ({
    node, position: { x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z },
  }));
}
export function transformSelection(original: Map<string, Coordinates>, v: Projection, action: ArrangementTransform): PositionChange[] {
  const pivot = original.values().next().value;
  if (!pivot) return [];
  if (action === 'left' || action === 'right' || action === 'up' || action === 'down') {
    const dx = action === 'left' ? -12 : action === 'right' ? 12 : 0;
    const dy = action === 'up' ? -12 : action === 'down' ? 12 : 0;
    return translate(original, worldOffset(pivot, dx, dy, v));
  }
  const horizontal = action === 'column' || action === 'space-x';
  const distribute = action === 'space-x' || action === 'space-y';
  if (original.size < (distribute ? 3 : 2)) return [];
  const cells = [...original].map(([node, p]) => ({ node, p, screen: project(p, v) }));
  const axis = horizontal ? 'x' : 'y';
  cells.sort((a, b) => a.screen[axis] - b.screen[axis] || a.node.localeCompare(b.node));
  const min = cells[0].screen[axis], max = cells[cells.length - 1].screen[axis];
  return cells.flatMap(({ node, p, screen }, i) => {
    const target = distribute ? min + (max - min) * i / (cells.length - 1) : (min + max) / 2;
    const delta = target - screen[axis];
    if (Math.abs(delta) < 0.000001) return [];
    const offset = worldOffset(p, horizontal ? delta : 0, horizontal ? 0 : delta, v);
    return [{ node, position: { x: p.x + offset.x, y: p.y + offset.y, z: p.z + offset.z } }];
  });
}
export function bindArrangement(canvas: HTMLCanvasElement, actions: Actions) {
  const controller = new AbortController(),
    options = { capture: true, signal: controller.signal };
  let enabled = false,
    busy = false, additive = false,
    ids = new Set<string>();
  type Gesture = {
    pointer: number;
    start: XY;
    end: XY;
    node?: string;
    add: boolean;
    moved: boolean;
    touch: boolean;
    original: Map<string, Coordinates>;
    delta?: Coordinates;
    projection: Projection;
  };
  let drag: Gesture | undefined;
  const point = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  function select(next: Set<string>, keepSeeds = false) {
    ids = next;
    actions.selected([...ids], keepSeeds);
    actions.draw();
  }
  function toggle(id: string) {
    const next = new Set(ids);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    select(next);
  }
  function positions() {
    const original = new Map<string, Coordinates>();
    for (const id of ids) {
      const p = actions.position(id);
      if (p) original.set(id, { ...p });
    }
    return original;
  }
  function end(cancel = false) {
    const d = drag;
    if (!d) return;
    drag = undefined;
    if (canvas.hasPointerCapture(d.pointer)) canvas.releasePointerCapture(d.pointer);
    if (cancel) {
      if (d.delta) actions.restore();
    } else if (d.delta) actions.commit(translate(d.original, d.delta));
    else if (d.moved && !d.node)
      select(new Set([...(d.add ? ids : []), ...actions.within(d.start, d.end)]));
    else if (d.node && d.add) toggle(d.node);
    else if (d.node) select(new Set([d.node]));
    else select(new Set());
    actions.active(false);
    actions.draw();
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (!enabled || e.button !== 0) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (busy || drag) return;
      const start = point(e),
        projection = actions.projection();
      if (!projection) return;
      drag = {
        pointer: e.pointerId,
        start,
        end: start,
        node: actions.pick(start),
        add: additive || e.shiftKey || e.ctrlKey || e.metaKey,
        moved: false,
        touch: e.pointerType === 'touch',
        original: new Map(),
        projection,
      };
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      actions.active(true);
    },
    options,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const d = drag;
      if (!d || d.pointer !== e.pointerId) return;
      e.stopImmediatePropagation();
      d.end = point(e);
      const dx = d.end.x - d.start.x,
        dy = d.end.y - d.start.y;
      if (!d.moved) {
        if (Math.hypot(dx, dy) < (d.touch ? 8 : 3)) return;
        d.moved = true;
        if (d.node) {
          if (!ids.has(d.node)) select(new Set([...(d.add ? ids : []), d.node]));
          d.original = positions();
        }
      }
      const pivot = d.node && d.original.get(d.node);
      if (pivot) {
        d.delta = worldOffset(pivot, dx, dy, d.projection);
        actions.preview(translate(d.original, d.delta));
      }
      actions.draw();
    },
    options,
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (drag?.pointer === e.pointerId) {
        e.stopImmediatePropagation();
        end();
      }
    },
    options,
  );
  for (const name of ['pointercancel', 'lostpointercapture'] as const)
    canvas.addEventListener(
      name,
      (e) => {
        if (drag?.pointer === e.pointerId) {
          e.stopImmediatePropagation();
          end(true);
        }
      },
      options,
    );
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (drag) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    { ...options, passive: false },
  );
  canvas.addEventListener(
    'keydown',
    (e) => {
      if (!enabled || busy) return;
      if (e.key === 'Escape') {
        if (drag) end(true);
        else actions.close();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) actions.redo(); else actions.undo();
      }
      else if (e.key === ' ' || e.key === 'Enter') {
        const id = actions.keyboard();
        if (id) toggle(id);
      } else if (e.key.startsWith('Arrow') && ids.size && !e.altKey) {
        const current = positions(),
          pivot = current.values().next().value,
          v = actions.projection();
        if (!pivot || !v) return;
        const step = e.shiftKey ? 24 : 5,
          delta = worldOffset(
            pivot,
            (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step,
            (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * step,
            v,
          );
        const change = translate(current, delta);
        actions.preview(change);
        actions.commit(change);
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    options,
  );
  return {
    get ids() {
      return ids;
    },
    get rectangle() {
      return drag?.moved && !drag.node ? drag : undefined;
    },
    replace(values: Iterable<string>, keepSeeds = false) {
      if (enabled && !busy && !drag) select(new Set(values), keepSeeds);
    },
    transform(action: ArrangementTransform) {
      const projection = actions.projection();
      if (!enabled || busy || drag || !projection) return;
      const changes = transformSelection(positions(), projection, action);
      if (changes.length) { actions.preview(changes); actions.commit(changes); }
    },
    prune(visible: (id: string) => boolean) {
      if (enabled && !drag && [...ids].some(id => !visible(id))) select(new Set([...ids].filter(visible)), true);
    },
    mode(value: boolean, locked: boolean, add: boolean) {
      busy = locked;
      additive = add;
      if (enabled !== value) {
        enabled = value;
        end(true);
        if (!value) select(new Set());
      }
    },
    dispose() {
      end(true);
      controller.abort();
    },
  };
}

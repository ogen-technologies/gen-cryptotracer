import { cameraZoom, clamp, type Camera, type XY } from './geometry.ts';

interface Actions {
  camera: () => Camera;
  pan: () => boolean;
  center: () => XY;
  reducedMotion: () => boolean;
  manual: () => void;
  draw: (target: XY) => void;
  hover: (p: XY | null) => void;
  pick: (p: XY, pointerType?: string) => void;
  fit: () => void;
  step: (direction: number) => void;
  detailZoom: (factor: number, at: XY, target: number) => void;
  pinch: (center: XY | null) => void;
  activate: () => void;
  rotate: (dx: number, dy: number) => void;
}
export function bindGestures(canvas: HTMLCanvasElement, a: Actions) {
  const active = new Map<number, XY>();
  const controller = new AbortController(),
    signal = controller.signal;
  let touchTap: XY | undefined;
  let dragged = false,
    pan = false,
    tapSlop = 3,
    origin: XY = { x: 0, y: 0 };
  const local = (e: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  function setZoom(c: Camera, next: number, anchor: XY) {
    const center = a.center(), k = next / c.zoom;
    c.dx = (anchor.x - center.x) * (1 - k) + c.dx * k;
    c.dy = (anchor.y - center.y) * (1 - k) + c.dy * k;
    c.zoom = next;
  }
  // One destination per canvas. Retarget from the last painted frame so a
  // high-frequency trackpad cannot keep restarting the animation at zero.
  let wheel: {
    anchor: XY; target: number; from: number; distance: number;
    start: number; painted: number; duration: number;
  } | undefined;
  function stopWheel() {
    wheel = undefined;
  }
  function advanceWheel() {
    if (!wheel) return;
    const w = wheel;
    w.painted = performance.now();
    const t = a.reducedMotion() ? 1 : Math.min(1, (w.painted - w.start) / w.duration);
    // Interpolate logarithmic scale. A notch feels the same at every zoom.
    setZoom(a.camera(), t === 1 ? w.target : Math.exp(w.from + w.distance * t * (2 - t)), w.anchor);
    if (t === 1) stopWheel();
  }
  function applyZoom(factor: number, anchor: XY, pixels = 0) {
    const c = a.camera();
    let next = cameraZoom((pixels && wheel ? wheel.target : c.zoom) * factor);
    // A reversal must not keep pushing the camera in its previous direction.
    if (wheel && next !== undefined && (next - c.zoom) * (factor - 1) < 0)
      next = cameraZoom(c.zoom * factor);
    if (next === undefined) return false;
    // Trigger group expansion once per input, never once per animation frame.
    a.detailZoom(factor, anchor, next);
    if (pixels && !active.size && !a.reducedMotion() && next !== c.zoom) {
      const start = wheel?.painted ?? performance.now(), from = Math.log(c.zoom);
      wheel = {
        anchor, target: next, from, distance: Math.log(next) - from, start, painted: start,
        duration: clamp(48 + Math.abs(pixels) * 1.35, 56, 160),
      };
    } else {
      stopWheel();
      setZoom(c, next, anchor);
    }
    return true;
  }
  function zoom(factor: number, anchor = a.center(), pixels = 0) {
    a.manual();
    if (applyZoom(factor, anchor, pixels)) a.draw(anchor);
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      touchTap = undefined;
      if (e.button !== 0 && e.button !== 1) return;
      const p = local(e);
      if (!active.size) {
        origin = p;
        dragged = false;
        tapSlop = e.pointerType === 'touch' ? 8 : 3;
        pan = e.shiftKey || e.button === 1 || a.pan();
      } else dragged = true;
      active.set(e.pointerId, p);
      if (active.size === 2) {
        const [a1, a2] = active.values();
        a.pinch({ x: (a1.x + a2.x) / 2, y: (a1.y + a2.y) / 2 });
      }
      canvas.setPointerCapture(e.pointerId);
      a.hover(null);
      canvas.focus({ preventScroll: true });
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const p = local(e),
        last = active.get(e.pointerId);
      if (!last) {
        if (!active.size && e.pointerType !== 'touch') a.hover(p);
        return;
      }
      if (!dragged && Math.hypot(p.x - origin.x, p.y - origin.y) < tapSlop) return;
      dragged = true;
      a.manual();
      const c = a.camera();
      let target = p;
      if (active.size === 2) {
        const other = [...active].find(([id]) => id !== e.pointerId)![1];
        const before = Math.hypot(last.x - other.x, last.y - other.y),
          after = Math.hypot(p.x - other.x, p.y - other.y);
        if (before > 2 && after > 2)
          applyZoom(after / before, { x: (last.x + other.x) / 2, y: (last.y + other.y) / 2 });
        target = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
        c.dx += (p.x - last.x) / 2;
        c.dy += (p.y - last.y) / 2;
      } else if (active.size === 1) {
        if (pan || a.pan()) {
          c.dx += p.x - last.x;
          c.dy += p.y - last.y;
        } else {
          a.rotate((p.x - last.x) * 0.007, (p.y - last.y) * 0.007);
        }
      }
      active.set(e.pointerId, p);
      a.draw(target);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (!active.delete(e.pointerId)) return;
      if (active.size === 1) a.pinch(null);
      const p = local(e);
      if (!dragged && !active.size && e.button === 0 && Math.hypot(p.x - origin.x, p.y - origin.y) < tapSlop) {
        if (e.pointerType === 'touch') touchTap = p;
        else a.pick(p, e.pointerType);
      }
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    },
    { signal },
  );
  for (const name of ['pointercancel', 'lostpointercapture'] as const)
    canvas.addEventListener(
      name,
      (e) => {
        if (active.delete(e.pointerId)) {
          dragged = true;
          if (active.size < 2) a.pinch(null);
        }
      },
      { signal },
    );
  // A touch emits a compatibility click after pointerup. Opening a dialog before that
  // click would immediately activate whichever row appears underneath the finger.
  canvas.addEventListener('click', () => {
    const p = touchTap;
    touchTap = undefined;
    if (p) a.pick(p, 'touch');
  }, { signal });
  canvas.addEventListener('pointerleave', () => a.hover(null), { signal });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const delta =
        e.deltaMode === 1
          ? e.deltaY * 16
          : e.deltaMode === 2
            ? e.deltaY * canvas.clientHeight
            : e.deltaY;
      const pixels = clamp(delta, -600, 600);
      if (pixels) zoom(Math.exp(-pixels * 0.0018), local(e), pixels);
    },
    { passive: false, signal },
  );
  canvas.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Home') a.fit();
      else if (e.key === 'Enter' || e.key === ' ') a.activate();
      else if (e.key === '+' || e.key === '=') zoom(1.25);
      else if (e.key === '-') zoom(0.8);
      else if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key))
        a.step(e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1);
      else return;
      e.preventDefault();
    },
    { signal },
  );
  return {
    zoom, advanceWheel, stopWheel,
    get wheelAnchor() { return wheel?.anchor; },
    dispose() { stopWheel(); controller.abort(); },
  };
}

import { onBeforeUnmount, onMounted, shallowRef, watch, type ShallowRef } from 'vue';
import { focusArea } from './framing.ts';
import type { ViewportArea } from './geometry.ts';

interface Elements {
  host: ShallowRef<HTMLElement | null>;
  toolbar: ShallowRef<HTMLElement | null>;
  footer: ShallowRef<HTMLElement | null>;
  window: ShallowRef<HTMLElement | null>;
}

export interface MapSpace {
  toolbar: number;
  reserve: number;
}

/** The map stays usable beside an editor, or below its collapsed heading. */
export function mapSpace(width: number, height: number, footer: number, chronology: boolean, summary = false) {
  const beside = width >= 600; // 300 px editor, gap and a 260 px wide plot
  const headroom = chronology ? 30 : 0;
  const bottom = chronology ? 5 + 38 : 7; // camera inset and up to two rows of time ticks
  const margins = bottom + (chronology ? 26 : 7);
  const reserve = footer + margins + headroom + 160 + (beside ? 0 : 72);
  const controls = height - footer - margins - headroom;
  // On narrow screens the editor starts at the top of the viewport. Keep
  // the timeline and 160px of plot below it, even with a two-row footer.
  const room = height - footer - bottom - 160;
  const notes = headroom + (summary ? 42 : 0);
  const brief = !beside && room - notes < 290; // closed editors, including replay
  return {
    reserve,
    brief,
    flowHeight: Math.max(80, room - (brief ? 0 : notes)),
    reduceFlow: controls < (beside ? 214 : 160 + 214),
    reducePlacement: width < 556 && controls < 160 + 235,
  };
}

/**
 * Read the DOM once for a panel or viewport change, never from the animation loop.
 * Editor contents affect label exclusions only, never the camera or the fold decision.
 */
export function useMapSpace(elements: Elements, active: () => boolean, chronology: () => boolean,
  report: (size: MapSpace) => void, exclude: (blocks: ViewportArea[]) => void) {
  const reduceFlow = shallowRef(false), reducePlacement = shallowRef(false), brief = shallowRef(false);
  onMounted(() => {
    const host = elements.host.value!, footer = elements.footer.value!;
    const toolbar = elements.toolbar.value!, safe = elements.window.value!;
    const viewport = host.querySelector<HTMLElement>('.map-viewport')!;
    const context = viewport.querySelector<HTMLElement>('.map-context')!;
    const hint = viewport.querySelector<HTMLElement>('.map-hint')!;
    const floating = '.arrangement-panel,.map-link-options,.plan-spacing';
    let lastSize: MapSpace | undefined;
    let previous: ViewportArea[] = [];
    let request = 0;
    function measure() {
      request = 0;
      if (!active() || !viewport.clientWidth) return;
      const frame = host.getBoundingClientRect();
      const bounds = safe.getBoundingClientRect();
      const height = Math.ceil(footer.getBoundingClientRect().height);
      const space = mapSpace(viewport.clientWidth, viewport.clientHeight, height, chronology(),
        !!context.querySelector('.map-summary'));
      viewport.style.setProperty('--flow-height', space.flowHeight + 'px');
      const size = { toolbar: Math.ceil(toolbar.getBoundingClientRect().height), reserve: space.reserve };
      const blocks: ViewportArea[] = [];
      const clip = context.getBoundingClientRect();
      function add(item: Element, limit = bounds) {
        const rect = item.getBoundingClientRect();
        const x = Math.max(bounds.left, limit.left, rect.left), y = Math.max(bounds.top, limit.top, rect.top);
        const width = Math.min(bounds.right, limit.right, rect.right) - x;
        const height = Math.min(bounds.bottom, limit.bottom, rect.bottom) - y;
        if (width > 0 && height > 0) blocks.push({ x: x - frame.left, y: y - frame.top, width, height });
      }
      for (const item of context.children) add(item, clip);
      for (const item of viewport.querySelectorAll(floating)) add(item);
      const box = { x: bounds.left - frame.left, y: bounds.top - frame.top, width: bounds.width, height: bounds.height };
      const open = focusArea(box, blocks);
      const top = open.y - box.y + 4;
      hint.style.setProperty('--hint-center', (open.x - box.x + open.width / 2) + 'px');
      hint.style.setProperty('--hint-width', open.width + 'px');
      hint.style.setProperty('--hint-top', top + 'px');
      reduceFlow.value = space.reduceFlow;
      reducePlacement.value = space.reducePlacement;
      brief.value = space.brief;
      if (!lastSize || size.toolbar !== lastSize.toolbar || size.reserve !== lastSize.reserve) {
        lastSize = size;
        report(size);
      }
      if (blocks.length !== previous.length || blocks.some((rect, i) => {
        const other = previous[i];
        return rect.x !== other.x || rect.y !== other.y || rect.width !== other.width || rect.height !== other.height;
      })) {
        previous = blocks;
        exclude(blocks);
      }
    }
    const schedule = () => { if (!request) request = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    const fixed = [toolbar, viewport, safe, context, footer];
    const observeTools = () => {
      observer.disconnect();
      for (const item of fixed) observer.observe(item);
      for (const item of context.children) observer.observe(item);
      for (const item of viewport.querySelectorAll(floating)) observer.observe(item);
      schedule();
    };
    const tools = new MutationObserver(observeTools);
    tools.observe(viewport, { childList: true });
    tools.observe(context, { childList: true });
    for (const controls of footer.querySelectorAll('.map-display-tools,.map-nav'))
      tools.observe(controls, { childList: true });
    context.addEventListener('scroll', schedule, { passive: true });
    observeTools();
    watch([active, chronology], () => { lastSize = undefined; schedule(); }, { flush: 'post' });
    onBeforeUnmount(() => {
      cancelAnimationFrame(request);
      observer.disconnect();
      tools.disconnect();
      context.removeEventListener('scroll', schedule);
    });
  });
  return { reduceFlow, reducePlacement, brief };
}

import { watch, type ShallowRef } from 'vue';

/** Keep each page's reading position while its asynchronously loaded content regains its height. */
export function usePanelScroll(
  body: ShallowRef<HTMLElement | null>,
  content: ShallowRef<HTMLElement | null>,
  page: () => string | undefined,
  memory: () => Map<string, number>,
) {
  watch(
    [body, content, page, memory],
    ([el, inner, key, positions], _, cleanup) => {
      if (!el || !inner || key === undefined) return;
      const target = positions.get(key) ?? 0;
      let restoring = true;
      const observer = new ResizeObserver(restore);
      function release() {
        restoring = false;
        observer.disconnect();
      }
      function restore() {
        if (!restoring) return;
        el!.scrollTop = target;
        if (Math.abs(el!.scrollTop - target) < 1) release();
      }
      const save = () => {
        if (!restoring) positions.set(key, el.scrollTop);
      };
      observer.observe(inner);
      restore();
      el.addEventListener('scroll', save, { passive: true });
      el.addEventListener('pointerdown', release);
      el.addEventListener('wheel', release, { passive: true });
      el.addEventListener('keydown', release);
      cleanup(() => {
        observer.disconnect();
        el.removeEventListener('scroll', save);
        el.removeEventListener('pointerdown', release);
        el.removeEventListener('wheel', release);
        el.removeEventListener('keydown', release);
      });
    },
    { flush: 'post', immediate: true },
  );
}

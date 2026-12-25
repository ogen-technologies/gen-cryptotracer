import { computed, shallowRef, watch } from 'vue';
import { type MapDetail } from '../../../../packages/core/map-view.ts';
import type { ViewPreferences } from '../workspace/preferences.ts';

export function useMapDetail(
  id: () => string,
  { readCaseView, rememberCase }: Pick<ViewPreferences, 'readCaseView' | 'rememberCase'>,
) {
  const initial = computed(() => readCaseView(id()).detail);
  const history = shallowRef<{ id: string; views: MapDetail[]; at: number }>();
  const preview = shallowRef<{ id: string; value: MapDetail }>();
  const current = computed(() => (history.value?.id === id() ? history.value : undefined));
  const detail = computed(() =>
    current.value ? current.value.views[current.value.at] : initial.value,
  );
  watch(id, () => { preview.value = undefined; }, { flush: 'sync' });
  watch(detail, (value) => {
    if (current.value && id()) rememberCase(id(), { detail: value });
  });
  function change(value: MapDetail, replace = false) {
    preview.value = undefined;
    const last = current.value ?? { views: [initial.value], at: 0 };
    if (JSON.stringify(last.views[last.at]) === JSON.stringify(value)) return;
    const views = [
      ...last.views.slice(Math.max(0, last.at - 38), last.at + (replace ? 0 : 1)),
      value,
    ];
    history.value = { id: id(), views, at: views.length - 1 };
  }
  function move(step: number) {
    preview.value = undefined;
    const h = current.value;
    if (h?.views[h.at + step]) history.value = { ...h, at: h.at + step };
  }
  return {
    change,
    move,
    // A requested batch must never reach browser storage or navigation history
    // until the server has actually returned the corresponding graph.
    stage(value?: MapDetail) {
      preview.value = value ? { id: id(), value } : undefined;
    },
    get detail() {
      return preview.value?.id === id() ? preview.value.value : detail.value;
    },
    get previous() {
      const h = current.value;
      return h?.views[h.at - 1];
    },
    get next() {
      const h = current.value;
      return h?.views[h.at + 1];
    },
  };
}

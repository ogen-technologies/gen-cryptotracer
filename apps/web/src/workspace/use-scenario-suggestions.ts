import { onScopeDispose, shallowRef, watch } from 'vue';
import type { ScenarioSuggestion } from '../../../../packages/core/simulation.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { query } from '../api.ts';

export function useScenarioSuggestions(base: () => string, visible: () => boolean, report: (message: string) => void) {
  const { call } = useAtlasServices();
  const hints = shallowRef<ScenarioSuggestion[]>([]),
    hintCursor = shallowRef<number | null>(0),
    examined = shallowRef(0),
    searching = shallowRef(false);
  let searchAbort: AbortController | undefined;
  async function findHints() {
    if (searching.value || hintCursor.value === null) return;
    const controller = new AbortController();
    searchAbort = controller;
    searching.value = true;
    report('');
    try {
      const page = await call<{ items: ScenarioSuggestion[]; next: number | null; examined: number }>(
        query(base() + '/suggestions', { cursor: hintCursor.value }),
        'GET',
        undefined,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        hints.value = [...hints.value, ...page.items];
        hintCursor.value = page.next;
        examined.value += page.examined;
      }
    } catch (e) {
      if (!controller.signal.aborted) report((e as Error).message);
    } finally {
      if (searchAbort === controller) searching.value = false;
    }
  }
  function resetHints() {
    searchAbort?.abort();
    hints.value = [];
    hintCursor.value = 0;
    examined.value = 0;
    searching.value = false;
  }
  watch(base, resetHints);
  watch(visible, shown => { if (!shown) searchAbort?.abort(); });
  onScopeDispose(() => searchAbort?.abort());
  return { hints, hintCursor, examined, searching, findHints, resetHints };
}

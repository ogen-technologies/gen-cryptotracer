import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import type { Scenario, ScenarioOverlay } from '../../../../packages/core/simulation.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { scenarioGraph } from './scenario-graph.ts';

export function useScenarioResult(path: () => string, simulation: () => string, visible: () => boolean,
  apply: (overlay: ScenarioOverlay) => void, report: (message: string) => void) {
  const { call } = useAtlasServices(), opening = shallowRef('');
  let request: AbortController | undefined;
  function cancel() { request?.abort(); request = undefined; opening.value = ''; }
  watch([path, simulation, visible], cancel, { flush: 'sync' });
  onScopeDispose(cancel);
  async function open(key: string) {
    cancel();
    const controller = new AbortController(), id = simulation();
    request = controller;
    opening.value = key;
    report('');
    try {
      const result = await call<Scenario>(path() + '/' + id + '/results/' + key, 'GET', undefined, controller.signal);
      if (controller.signal.aborted) return false;
      const graph = computed(() => scenarioGraph(result));
      apply({ scenario: result, simulation: id, get graph() { return graph.value; } });
      return true;
    } catch (error) {
      if (!controller.signal.aborted) report((error as Error).message);
      return false;
    } finally { if (request === controller) { request = undefined; opening.value = ''; } }
  }
  return { opening, open, cancel };
}

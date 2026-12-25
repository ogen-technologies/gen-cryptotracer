import { shallowRef, watch } from 'vue';
import type { MapDetail, MapGroup } from '../../../../packages/core/map-view.ts';

type Options = {
  detail: () => MapDetail;
  groups: () => MapGroup[];
  selected: () => string;
  pending: () => boolean;
  ready: () => boolean;
  error: () => string | undefined;
  blocked: () => boolean;
  stage: (value?: MapDetail) => void;
  commit: (value: MapDetail, replace: boolean) => void;
};

const batchSize = 1024;
export function expansionBatch(scope: string, detail: MapDetail, groups: MapGroup[], pin: string) {
  const amounts = { ...detail.groups };
  let budget = batchSize, remaining = 0;
  for (const g of groups) {
    if (scope !== 'all' && g.id !== scope) continue;
    const need = g.total - g.shown, plus = Math.min(need, budget);
    budget -= plus;
    remaining += need - plus;
    if (plus || scope === 'all') amounts[g.id] = plus === need ? -1 : g.shown + plus;
  }
  const value: MapDetail = scope === 'all' && !remaining
    ? { mode: 'full', groups: {}, pin }
    : { ...detail, mode: scope === 'all' ? 'compact' : detail.mode, near: undefined, groups: amounts, pin };
  return { value, last: remaining === 0 };
}

// Keep one history entry per intention, including a pause followed by a resume.
// Wait for the worker to publish each complete view before asking for the next.
export function useMapUnfold(options: Options) {
  type Step = {
    scope: string;
    expected: string;
    replacing: boolean;
    paused: boolean;
    batch?: ReturnType<typeof expansionBatch>;
  };
  const step = shallowRef<Step>();
  const matches = (current: Step) => JSON.stringify(options.detail()) === current.expected;
  // The graph can arrive before the layout worker has replaced the folded nodes.
  // Commit and finish only once the corresponding view has been published.
  const published = () => !options.pending() && !options.error() && options.ready();
  function start(scope: string, replacing = false) {
    const batch = expansionBatch(scope, options.detail(), options.groups(), options.selected());
    step.value = { scope, replacing, paused: false, batch, expected: JSON.stringify(batch.value) };
    options.stage(batch.value);
  }
  function cancel() {
    if (step.value?.batch && matches(step.value)) options.stage();
    step.value = undefined;
  }
  function pause() {
    const current = step.value;
    if (!current || current.paused) return;
    let replacing = current.replacing;
    if (current.batch && matches(current)) {
      if (!published()) options.stage();
      else {
        options.commit(current.batch.value, replacing);
        if (current.batch.last) {
          step.value = undefined;
          return;
        }
        replacing = true;
      }
    }
    // The parent restores the last confirmed detail after abandoning a request.
    step.value = { ...current, replacing, batch: undefined, paused: true, expected: '' };
  }
  function resume() {
    if (step.value?.paused) start(step.value.scope, step.value.replacing);
  }
  watch([step, options.detail, options.pending, options.ready, options.error, options.blocked],
    (_, __, cleanup) => {
      const current = step.value;
      if (!current) return;
      if (options.blocked()) return cancel();
      if (current.paused && !current.expected) {
        step.value = { ...current, expected: JSON.stringify(options.detail()) };
        return;
      }
      if (!matches(current)) {
        step.value = undefined;
        return;
      }
      if (current.paused || !published()) return;
      if (current.batch) {
        options.commit(current.batch.value, current.replacing);
        step.value = current.batch.last ? undefined : { ...current, replacing: true, batch: undefined };
        return;
      }
      const timer = setTimeout(() => start(current.scope, true), 48);
      cleanup(() => clearTimeout(timer));
    }, { flush: 'post' });
  return { step, start, cancel, pause, resume };
}

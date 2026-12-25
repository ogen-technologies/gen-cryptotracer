import { shallowRef, watch, type Ref } from 'vue';
import type { Run } from '../../../../../packages/core/model.ts';
import type { CollectionActivity } from '../../../../../packages/core/supervision.ts';
import { useDossiers } from '../../providers/composables.ts';
export { useDossiers, useAtlasServices, useTransmissions } from '../../providers/composables.ts';

export function useCurrentRun(
  id: Readonly<Ref<string>>,
  error: Ref<string>,
  onMissing: (id: string) => void,
) {
  const dossiers = useDossiers();
  const run = shallowRef<Run>();
  const retry = shallowRef(0);
  const activity = shallowRef<CollectionActivity>();

  watch(
    [id, retry],
    ([caseId], _, onCleanup) => {
      activity.value = undefined;
      if (!caseId) return;
      const path = '/runs/' + caseId;
      const controller = new AbortController();
      const current = () => !controller.signal.aborted && id.value === caseId;
      let unsubscribe: (() => void) | undefined;
      onCleanup(() => {
        controller.abort();
        unsubscribe?.();
      });
      const update = (next: Run) => {
        if (
          current() &&
          next.id === caseId &&
          (!run.value || run.value.id !== caseId || run.value.revision < next.revision)
        )
          run.value = next;
      };
      dossiers
        .load(path, controller.signal)
        .then((result) => {
          if (!current()) return;
          update(result);
          error.value = '';
          unsubscribe = dossiers.subscribe(path, update, () => {
            if (current()) onMissing(caseId);
          }, value => {
            if (current()) activity.value = value;
          });
        })
        .catch((reason) => {
          if (!current()) return;
          if (reason.status === 404) onMissing(caseId);
          else error.value = reason.message;
        });
    },
    { immediate: true },
  );
  return { run, retry, activity };
}

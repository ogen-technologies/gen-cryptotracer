import { shallowRef, watch } from 'vue';
import {
  profileFreshness,
  nameVersionFor,
  type AccountSection,
  type ProfilePart,
} from '../../../../packages/core/account-profile.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { query } from '../api.ts';

export function useAccountSection(
  part: ProfilePart,
  base: () => string,
  selected: () => string | undefined,
  readOnly: () => boolean,
  search = () => '',
  offset = () => 0,
  writeBase = base,
) {
  const { call } = useAtlasServices();
  const data = shallowRef<AccountSection>(),
    error = shallowRef(''),
    loading = shallowRef(false);
  const renewal = shallowRef(0);
  let usedRenewal = 0,
    lastNode = '';
  watch(
    [selected, base, search, offset, renewal],
    ([node, prefix, term, page, renewed], _, onCleanup) => {
      const controller = new AbortController(),
        { signal } = controller;
      let timer: ReturnType<typeof setTimeout>;
      onCleanup(() => {
        controller.abort();
        clearTimeout(timer);
      });
      const owner = prefix + '/' + node;
      if (owner !== lastNode) data.value = undefined;
      lastNode = owner;
      error.value = '';
      loading.value = !!node;
      if (!node) return;
      const version = nameVersionFor(node);
      const resource = prefix + '/profile';
      const path = query(resource, { node, part, search: term, offset: page });
      const force = renewed !== usedRenewal;
      usedRenewal = renewed;
      const read = () => call<AccountSection>(path, 'GET', undefined, signal);
      async function update(first: boolean) {
        try {
          let next = await read();
          if (signal.aborted) return;
          data.value = next;
          const pending = next.state === 'queued' || next.state === 'running';
          const due =
            !next.snapshot ||
            (part === 'identity' && (next.snapshot.nameLookupVersion ?? 0) < version) ||
            Date.now() - next.snapshot.observedAt >= profileFreshness[part] ||
            !!next.attempt?.issues.length;
          if (
            first &&
            !readOnly() &&
            !pending &&
            (force || (part === 'identity' && due)) &&
            (next.attempt?.retryAt ?? 0) <= Date.now()
          ) {
            await call(writeBase() + '/profile', 'POST', { node, part, refresh: force }, signal);
            next = await read();
            if (signal.aborted) return;
            data.value = next;
          }
          if (!readOnly() && (next.state === 'queued' || next.state === 'running'))
            timer = setTimeout(() => void update(false), 1200);
        } catch (e) {
          if (!signal.aborted) error.value = (e as Error).message;
        } finally {
          if (!signal.aborted) loading.value = false;
        }
      }
      void update(true);
    },
    { immediate: true },
  );
  return { data, error, loading, refresh: () => renewal.value++ };
}

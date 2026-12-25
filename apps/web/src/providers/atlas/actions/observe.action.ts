import { onScopeDispose, shallowRef, watch } from 'vue';
import type { QueryClient } from '@ogen-technologies/gen-vue/query';

type Revision = number | string | undefined;
export type ResourceReader = <T>(path: string, signal?: AbortSignal) => Promise<T>;

export function createResourceObserver(cache: QueryClient, read: ResourceReader) {
  // A shared read belongs to all open panels. Only its last subscriber can cancel it.
  const subscribers = new Map<string, number>();
  return function observe<T>(
    resource: () => string | null,
    revision: () => Revision = () => 0,
    group?: () => string,
    project?: (path: string, signal: AbortSignal) => Promise<T>,
    hidden: 'release' | 'retain' = 'release',
  ) {
    type Snapshot = { path: string; group?: string; data?: T; error?: string; updatedAt?: number };
    const last = shallowRef<Snapshot>({ path: '' });
    const pending = shallowRef(false);
    let refresh: () => void = () => {};
    const stop = watch(
      [resource, () => group?.()],
      ([path, owner], _, onCleanup) => {
        refresh = () => {};
        pending.value = false;
        if (!path) {
          if (hidden === 'release') last.value = { path: '' };
          return;
        }
        if (last.value.path !== path && (!owner || last.value.group !== owner)) last.value = { path, group: owner };

        let active = true;
        let loading = false;
        let dirty = false;
        let release: (() => void) | undefined;
        refresh = async () => {
          dirty = true;
          if (loading) return;
          loading = true;
          pending.value = true;
          while (dirty && active) {
            dirty = false;
            const key = JSON.stringify([path, revision() ?? 0]);
            subscribers.set(key, (subscribers.get(key) ?? 0) + 1);
            release = () => {
              const remaining = (subscribers.get(key) ?? 1) - 1;
              if (remaining) subscribers.set(key, remaining);
              else {
                subscribers.delete(key);
                cache.removeQueries({ key });
              }
              release = undefined;
            };
            try {
              const data = await cache.fetchQuery({
                key,
                query: ({ signal }) => (project ? project(path, signal) : read<T>(path, signal)),
                staleTimeMs: 0,
              });
              if (active) last.value = { path, group: owner, data, updatedAt: Date.now() };
            } catch (error) {
              if (active)
                last.value = {
                  ...(last.value.path === path || (owner && last.value.group === owner)
                    ? last.value
                    : { path, group: owner }),
                  error: (error as Error).message,
                };
            } finally {
              release?.();
            }
          }
          loading = false;
          if (active) pending.value = false;
        };
        onCleanup(() => {
          active = false;
          release?.();
        });
      },
      { immediate: true },
    );
    const stopRefresh = watch([resource, revision, () => group?.()], () => refresh(), {
      immediate: true,
    });
    onScopeDispose(() => {
      stop();
      stopRefresh();
      pending.value = false;
      last.value = { path: '' };
    });
    const visible = () =>
      last.value.path === resource() || (!!resource() && !!group && last.value.group === group());
    return {
      get pending() { return pending.value; },
      retry() {
        if (resource() && !pending.value) refresh();
      },
      get status(): 'idle' | 'loading' | 'ready' | 'stale' | 'error' {
        if (!resource()) return 'idle';
        if (visible() && last.value.updatedAt !== undefined)
          return pending.value || last.value.error || last.value.path !== resource() ? 'stale' : 'ready';
        return visible() && last.value.error ? 'error' : 'loading';
      },
      get updatedAt() { return visible() ? last.value.updatedAt : undefined; },
      get data() {
        return visible() ? last.value.data : undefined;
      },
      get error() {
        return visible() ? last.value.error : undefined;
      },
      get path() {
        return visible() ? last.value.path : resource() || '';
      },
    };
  };
}

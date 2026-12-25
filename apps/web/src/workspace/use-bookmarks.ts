import { computed, shallowRef, watch } from 'vue';
import type { Bookmark, BookmarkColor } from '../../../../packages/core/bookmarks.ts';
import { useAtlasServices, useDossiers } from '../providers/composables.ts';

export function useBookmarks(base: () => string | null, revision: () => number) {
  const { call, useLoad } = useAtlasServices();
  const dossiers = useDossiers();
  const byId = shallowRef(new Map<string, Bookmark>());
  const acknowledged = shallowRef(0);
  let version = -1;
  const wanted = () => Math.max(revision(), acknowledged.value);
  const list = useLoad<{ revision: number; marks: Bookmark[] } | null>(
    () => base() ? base() + '/highlights' : null,
    wanted,
    undefined,
    async (path, signal) => {
      const target = wanted();
      if (target <= version) return null;
      return { revision: target, marks: await call<Bookmark[]>(path, 'GET', undefined, signal) };
    },
  );
  watch(
    () => list.data,
    (result) => {
      if (!result || result.revision <= version) return;
      byId.value = new Map(result.marks.map((m) => [m.id, m]));
      version = result.revision;
    },
  );
  async function set(node: string, enabled: boolean, color?: BookmarkColor) {
    const change = await dossiers.mark(base()!, node, enabled, color);
    // Apply the server acknowledgement directly when we have its predecessor.
    // A missed change from another tab is recovered by the next complete read.
    if (version >= 0 && change.marksRevision === version + 1) {
      const next = new Map(byId.value);
      if (change.mark) next.set(node, change.mark);
      else next.delete(node);
      byId.value = next;
      version = change.marksRevision;
    }
    acknowledged.value = Math.max(acknowledged.value, change.marksRevision);
  }
  return { byId, marks: computed(() => [...byId.value.values()]), set };
}

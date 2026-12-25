import { shallowReactive } from 'vue';
import { saveLocal } from '../portable/transport.ts';
export function useExportSelection<T extends { id: string }>(name: string) {
  const rows = shallowReactive(new Map<string, string>());
  return {
    get ids() {
      return [...rows.keys()];
    },
    get count() {
      return rows.size;
    },
    has: (id: string) => rows.has(id),
    toggle(item: T) {
      if (!rows.delete(item.id)) rows.set(item.id, JSON.stringify(item));
    },
    clear: () => rows.clear(),
    save() {
      const parts: BlobPart[] = ['['];
      for (const row of rows.values()) {
        if (parts.length > 1) parts.push(',\n');
        parts.push(row);
      }
      parts.push(']');
      saveLocal(name + '.json', new Blob(parts, { type: 'application/json' }));
    },
  };
}

export type ExportSelection<T extends { id: string }> = ReturnType<typeof useExportSelection<T>>;

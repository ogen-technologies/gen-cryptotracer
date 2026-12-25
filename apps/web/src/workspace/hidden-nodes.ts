import { computed, onScopeDispose, shallowRef } from 'vue';
import type { GraphNode } from '../../../../packages/core/model.ts';
import type { PrimarySource } from '../../../../packages/core/projects.ts';

// Separate from CaseView: these local display choices never enter a transmitted case
// and camera saves never parse or rewrite the list.
export const hiddenPrefix = 'tracer.hidden.v1.';
export type HiddenNodes = ReadonlyMap<string, string>; // vertex ID -> primary source ID

export function readHiddenNodes(value: string | null): HiddenNodes {
  const hidden = new Map<string, string>();
  if (!value) return hidden;
  let entries: unknown;
  try { entries = JSON.parse(value); } catch { return hidden; }
  if (Array.isArray(entries)) for (const pair of entries) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [node, point] = pair;
    if (typeof node === 'string' && node.length <= 8192 && /^[a-z]+:(account|tx):.+/.test(node) &&
        typeof point === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(point)) hidden.set(node, point);
  }
  return hidden;
}

export function visibilitySource(node: GraphNode | undefined, trail: string | undefined, active: string,
  sources: readonly PrimarySource[]) {
  // A shared vertex follows the source selected in its record. Its owner is
  // metadata only, never a request to hide the owner's root or descendants.
  if (trail) return trail;
  if (node?.homePoint) return node.homePoint;
  const ids = node?.pointIds;
  if (ids?.length) return ids.includes(active) ? active : ids[0];
  return sources.find(point => point.root.id === node?.id)?.id ?? active;
}

export function useHiddenNodes(project: string, offline: boolean) {
  const key = hiddenPrefix + project;
  const stored = shallowRef<HiddenNodes>(new Map());
  const temporary = shallowRef(false);
  if (!offline) {
    try { stored.value = readHiddenNodes(localStorage.getItem(key)); } catch { temporary.value = true; }
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) stored.value = readHiddenNodes(event.newValue);
    };
    window.addEventListener('storage', sync);
    onScopeDispose(() => window.removeEventListener('storage', sync));
  }
  function save(next: Map<string, string>) {
    stored.value = next;
    if (offline) return;
    try {
      if (next.size) localStorage.setItem(key, JSON.stringify([...next]));
      else localStorage.removeItem(key);
      temporary.value = false;
    } catch { temporary.value = true; }
  }
  function hide(node: string, point: string) {
    if (!node || !point || stored.value.has(node)) return;
    save(new Map(stored.value).set(node, point));
  }
  function restore(nodes: readonly string[]) {
    const next = new Map(stored.value);
    for (const id of nodes) next.delete(id);
    if (next.size !== stored.value.size) save(next);
  }
  function restoreAll() {
    if (stored.value.size) save(new Map());
  }
  return { hidden: computed(() => stored.value), temporary, hide, restore, restoreAll };
}

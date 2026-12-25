<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue';
import type { GraphNode } from '../../../../packages/core/model.ts';
import type { PrimarySource } from '../../../../packages/core/projects.ts';
import type { HiddenNodes } from './hidden-nodes.ts';
import { number } from '../api.ts';
import { nodeLabel } from '../locales/format.ts';
import Icon from '../ui/Icon.vue';

const { hidden, sources, lookup, temporary, example } = defineProps<{
  hidden: HiddenNodes;
  sources: PrimarySource[];
  lookup: (id: string) => GraphNode | undefined;
  temporary: boolean;
  example: boolean;
}>();
const emit = defineEmits<{ restore: [ids: string[]]; restoreAll: []; inspect: [id: string] }>();
const search = shallowRef(''), layer = shallowRef('');
const filtersId = useId(), showFilters = shallowRef(false);
const field = shallowRef<HTMLInputElement>(), list = shallowRef<HTMLUListElement>(), empty = shallowRef<HTMLElement>();
const page = 40, limit = shallowRef(page);
const owners = computed(() => {
  const names = new Map(sources.map(p => [p.id, p.name]));
  return new Map([...new Set(hidden.values())].map(id => [id, names.get(id) ?? id]));
});
// Resolve only the hidden vertices. Folded and unloaded nodes still have a canonical ID.
const rows = computed(() => [...hidden].reverse().map(([id, point]) => {
  const node = lookup(id);
  const value = node?.value ?? id.replace(/^[^:]+:(?:account|tx):/, '');
  const chain = (node?.chain ?? id.split(':')[0]).toUpperCase();
  const label = node && nodeLabel(node, example);
  return { id, point, value, chain, name: label !== value ? label : undefined, source: owners.value.get(point) };
}));
const filtered = computed(() => !!(layer.value || search.value.trim()));
const results = computed(() => {
  const query = search.value.trim().toLowerCase();
  return rows.value.filter(r => (!layer.value || r.point === layer.value) &&
    (!query || [r.name, r.id, r.source].some(value => value?.toLowerCase().includes(query))));
});
watch([search, layer], () => { limit.value = page; });
watch(owners, values => {
  if (!values.size) {
    search.value = '';
    showFilters.value = false;
  }
  if (layer.value && !values.has(layer.value)) layer.value = '';
});
function clearFilters() {
  search.value = layer.value = '';
  field.value?.focus();
}
async function toggleFilters() {
  showFilters.value = !showFilters.value;
  await nextTick();
  if (showFilters.value) field.value?.focus();
}
async function restore(ids?: string[], at?: number) {
  if (ids) emit('restore', ids);
  else emit('restoreAll');
  await nextTick();
  if (!hidden.size) return empty.value?.focus();
  if (at === undefined || !results.value.length) return clearFilters();
  const actions = list.value?.querySelectorAll<HTMLButtonElement>('.restore-node');
  actions?.[Math.min(at, actions.length - 1)]?.focus();
}
</script>

<template>
  <section class="hidden-nodes" :aria-label="$t('Nœuds masqués')">
    <div v-if="!hidden.size" ref="empty" class="hidden-empty" role="status" tabindex="-1">
      <strong>{{ $t('Aucun nœud masqué.') }}</strong>
      <p>{{ $t('Utilisez l’œil dans la fiche d’un nœud pour le masquer avec ses liens directs.') }}</p>
    </div>
    <template v-else>
      <div class="hidden-top">
        <button type="button" class="restore-all" @click="restore()"
          :title="$t('Réafficher tous les nœuds masqués du projet, même ceux hors des résultats.')">
          <Icon name="eye" :size="16" />{{ $t('Tout réafficher') }}
        </button>
        <button type="button" class="hidden-filter-toggle" :aria-expanded="showFilters" :aria-controls="filtersId"
          :aria-label="$t('Filtrer les nœuds masqués')" :title="$t('Filtrer les nœuds masqués')" @click="toggleFilters">
          <Icon name="search" :size="16" />
        </button>
      </div>
      <div :id="filtersId" class="hidden-filters" :data-expanded="showFilters">
        <input ref="field" type="search" v-model="search" :placeholder="$t('Nom, adresse ou transaction')"
          :aria-label="$t('Rechercher un nœud masqué')" />
        <select v-if="owners.size > 1" v-model="layer" :aria-label="$t('Filtrer par nœud principal')">
          <option value="">{{ $t('Tous les nœuds principaux') }}</option>
          <option v-for="[id, name] in owners" :key="id" :value="id">{{ name }}</option>
        </select>
      </div>
      <div v-if="filtered" class="hidden-results">
        <span role="status">{{ number(results.length) }} / {{ number(hidden.size) }}</span>
        <button v-if="results.length" type="button" @click="restore(results.map(r => r.id))">
          {{ $t('Réafficher les résultats') }}
        </button>
        <button v-else type="button" @click="clearFilters">{{ $t('Effacer les filtres') }}</button>
      </div>
      <p v-if="!results.length" role="status">{{ $t('Aucun résultat') }}</p>
      <ul v-else ref="list">
        <li v-for="(row, i) of results.slice(0, limit)" :key="row.id">
          <div class="hidden-row">
            <small :title="row.source"><b>{{ row.chain }}</b> · {{ row.source }}</small>
            <button type="button" class="restore-node" :aria-label="$t('Réafficher') + ' · ' + row.value"
              @click="restore([row.id], i)"><Icon name="eye" :size="15" />{{ $t('Réafficher') }}</button>
          </div>
          <button type="button" class="hidden-identity" :title="$t('Ouvrir la fiche')"
            :aria-label="$t('Ouvrir la fiche') + ' · ' + (row.name || row.value)" @click="emit('inspect', row.id)">
            <strong v-if="row.name">{{ row.name }}</strong>
            <code>{{ row.value }}</code>
          </button>
        </li>
      </ul>
      <button v-if="results.length > limit" class="secondary small-button" type="button"
        @click="limit += page">{{ $t('Afficher la suite') }}</button>
      <p v-if="temporary">{{ $t('Ce réglage est temporaire dans cette session.') }}</p>
    </template>
  </section>
</template>

<style lang="scss">
.hidden-nodes {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  padding-bottom: 10px;
  button { border-radius: 5px; }
  .hidden-top { display: flex; gap: 6px; position: sticky; top: 0; z-index: 1; background: var(--paper); padding: 9px 0 2px; }
  .restore-all {
    display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; min-height: 34px;
    color: var(--accent); background: var(--selected-surface); font-weight: 600;
  }
  .hidden-filter-toggle { display: none; flex: none; width: 36px; place-items: center; border: 1px solid var(--line); }
  .hidden-filter-toggle[aria-expanded=true] { color: var(--accent); background: var(--selected-surface); }
  .hidden-filters { display: grid; gap: 7px; }
  .hidden-filters :is(input, select) {
    width: 100%; min-width: 0; min-height: 33px; padding: 5px 7px; font-size: 12px;
    color: var(--ink); background: var(--field); border-radius: 5px; border: 1px solid var(--line);
  }
  .hidden-filters input::placeholder { color: var(--muted); }
  p { margin: 0; line-height: 1.5; }
  .hidden-empty { display: grid; gap: 6px; padding: 16px 3px; outline-offset: -2px; }
  .hidden-empty strong { font-size: 13px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { border-top: 1px solid var(--line); padding-block: 4px 8px; }
  .hidden-results, .hidden-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .hidden-results { flex-wrap: wrap; font-variant-numeric: tabular-nums; color: var(--muted); }
  .hidden-results button, .restore-node {
    display: inline-flex; align-items: center; gap: 4px; padding-inline: 3px; min-height: 30px; color: var(--accent);
  }
  .restore-node { flex: none; }
  .hidden-row small { font-size: 11px; color: var(--muted); overflow-wrap: anywhere; }
  .hidden-row b { font-weight: 600; }
  .hidden-identity { display: grid; gap: 3px; width: 100%; text-align: left; overflow-wrap: anywhere; padding: 2px; }
  .hidden-identity code { font: 11.5px/1.45 var(--mono); }
  button:focus-visible { outline-offset: -2px; }
  @container navigator (max-height: 290px) {
    .hidden-filter-toggle { display: grid; }
    .hidden-filters[data-expanded=false] { display: none; }
    .hidden-top { padding: 4px 0; }
    & { gap: 3px; }
  }
  @media (pointer: coarse) {
    :is(button, input, select) { min-height: 40px; }
  }
}
</style>

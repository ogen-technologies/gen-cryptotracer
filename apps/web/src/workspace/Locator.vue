<script setup lang="ts">
import { computed, shallowRef, watch, onMounted, onBeforeUnmount, useId } from 'vue';
import { chains, short, type GraphNode } from '../../../../packages/core/model.ts';
import { nodeNames } from '../../../../packages/core/map-view.ts';
import { number, query } from '../api.ts';
import { nodeLabel, nodeSearch } from '../locales/format.ts';
import Icon from '../ui/Icon.vue';
import TagChip from '../inspection/TagChip.vue';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';
import { networks } from '../map/layout.ts';
import { useAtlasServices } from '../providers/composables.ts';
const { useLoad } = useAtlasServices();
const { base, revision, example, onLocate, onSearch, tags } = defineProps<{
  base: string;
  example: boolean;
  revision: string;
  tags: ReadonlyMap<string, LayerTag[]>;
  onLocate: (node: GraphNode) => void;
  onSearch: (target: 'journal' | 'nodes', term: string) => void;
}>();

const text = shallowRef('');
const term = shallowRef('');
const active = shallowRef(0);
const focused = shallowRef(false);
const input = shallowRef<HTMLInputElement | null>(null);
const listId = useId();
const open = computed(() => focused.value && !!text.value.trim());

onMounted(() => {
  watch(
    [() => text.value],
    (_next, _previous, onCleanup) => {
      const timer = setTimeout(() => (term.value = text.value.trim()), 150);
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true, flush: 'post' },
  );
});

onMounted(() => {
  const shortcut = (e: KeyboardEvent) => {
    if (
      e.key === '/' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !(e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true],dialog') &&
      !document.querySelector('dialog[open]')
    ) {
      e.preventDefault();
      input.value?.focus();
    }
  };
  window.addEventListener('keydown', shortcut);
  onBeforeUnmount(() => window.removeEventListener('keydown', shortcut));
});

const found = useLoad<{ items: GraphNode[]; total: number }>(
  () =>
    open.value && term.value === text.value.trim()
      ? query(base + '/nodes', { search: nodeSearch(term.value, example), limit: 8 })
      : null,
  () => revision,
);

const items = computed(() => found.data?.items ?? []);
watch(items, matches => { if (active.value >= matches.length) active.value = 0; });

// A paste followed immediately by Enter can precede the debounced lookup.
// Only honour that Enter for the same text, workspace and focused input.
let submitOnResult = false;
watch([text, open, () => base], () => { submitOnResult = false; }, { flush: 'sync' });
watch([() => found.data, () => found.error], ([data, error]) => {
  if (!submitOnResult || (!data && !error)) return;
  submitOnResult = false;
  if (data && !error && document.activeElement === input.value) submitResult();
});
function submitResult() {
  if (found.data?.total === 0) openRecords('journal');
  else if (items.value[active.value]) choose(items.value[active.value]);
}
function openRecords(target: 'journal' | 'nodes') {
  const search = text.value.trim();
  if (!search) return;
  text.value = term.value = '';
  focused.value = false;
  active.value = 0;
  onSearch(target, search);
}

function choose(node: GraphNode) {
  text.value = '';
  term.value = '';
  onLocate(node);
}
function clearSearch() {
  text.value = '';
  term.value = '';
  active.value = 0;
  input.value?.focus();
}
function searchKey(event: KeyboardEvent) {
  if (!open.value || event.isComposing) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    clearSearch();
    return;
  }
  const matches = items.value;
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) openRecords('journal');
    else if (found.data) submitResult();
    else if (!found.error) {
      submitOnResult = true;
      term.value = text.value.trim();
    }
    return;
  }
  if (!matches.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    active.value =
      (active.value + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
  }
}
</script>

<template>
  <div
    class="atlas-locator"
    @focusout="
      (e) => {
        if (!(e.currentTarget as HTMLDivElement).contains(e.relatedTarget as Node | null))
          focused = false;
      }
    "
  >
    <Icon name="search" :size="17" />
    <input
      ref="input"
      role="combobox"
      :aria-label="$t('Localiser une adresse dans la carte ou rechercher une transaction')"
      :aria-description="$t('Identifiant, nom ou étiquette. Ctrl + Entrée ouvre le journal avec cette recherche.')"
      aria-keyshortcuts="/ Control+Enter Meta+Enter"
      aria-autocomplete="list"
      :aria-expanded="open"
      :aria-controls="open ? listId : undefined"
      :aria-activedescendant="open && items[active] ? listId + '-' + active : undefined"
      :placeholder="$t('Adresse, nom ou transaction')"
      :value="text"
      autocomplete="off"
      :spellcheck="false"
      @focus="focused = true"
      @input="
        (e) => {
          text = (e.target as HTMLInputElement).value;
          active = 0;
          focused = true;
        }
      "
      @keydown="searchKey"
    />
    <button
      v-if="text"
      type="button"
      class="locator-clear"
      :aria-label="$t('Effacer la recherche')"
      :title="$t('Effacer la recherche')"
      @mousedown.prevent
      @click="clearSearch"
    >
      <Icon name="close" :size="14" />
    </button>
    <kbd v-else aria-hidden="true">/</kbd>
    <div v-if="open" class="locator-results">
      <small v-if="found.error" role="alert">
        {{ $message(found.error) }}
        <button type="button" class="text-button" @mousedown.prevent @click="found.retry()">{{ $t('Réessayer') }}</button>
      </small>
      <small v-if="found.data || !found.error" role="status">
        <template v-if="!found.data">{{ $t('Recherche…') }}</template>
        <template v-else-if="!found.data.total">{{ $t('Aucun nœud correspondant. Les transactions sont consultables dans le journal.') }}</template>
        <template v-else>{{ $t('Nœuds') }} · {{ number(items.length) }} / {{ number(found.data.total) }}</template>
      </small>
      <div class="locator-actions">
        <button type="button" @mousedown.prevent @click="openRecords('journal')">
          <Icon name="activity" :size="15" /><span>{{ $t('Rechercher dans le journal') }}</span><kbd aria-hidden="true">Ctrl ↵</kbd>
        </button>
        <button v-if="found.data && found.data.total > items.length" type="button" @mousedown.prevent @click="openRecords('nodes')">
          <Icon name="table" :size="15" /><span>{{ $t('Voir tous les nœuds correspondants') }}</span>
        </button>
      </div>
      <div :id="listId" role="listbox" :aria-label="$t('Résultats de localisation')">
        <button
          v-for="(n, i) in items"
          :key="n.id"
          :id="listId + '-' + i"
          type="button"
          tabindex="-1"
          role="option"
          :aria-selected="active === i"
          @mousedown="(e) => e.preventDefault()"
          @mouseenter="active = i"
          @click="choose(n)"
        >
          <i :style="{ background: networks[n.chain] }" />
          <span>
            <b>{{ nodeLabel(n, example) || short(n.value) }}</b>
            <TagChip v-for="tag in tags.get(n.id)" :key="tag.point" :tag="tag" />
            <small>
              {{ chains[n.chain].symbol }} · {{ $t(nodeNames[n.type][0]) }} {{ $t('· profondeur') }} {{ n.depth }}
            </small>
          </span>
          <Icon name="target" :size="14" />
        </button>
      </div>
    </div>
  </div>
</template>

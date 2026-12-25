<script setup lang="ts">
import { computed, shallowRef, watch, nextTick, useId } from 'vue';
import Icon from '../ui/Icon.vue';
import { chains, short, type GraphNode } from '../../../../packages/core/model.ts';
import { nodeType } from '../../../../packages/core/inspection.ts';
import { validMapGroup } from '../../../../packages/core/map-view.ts';
import type { Bookmark } from '../../../../packages/core/bookmarks.ts';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';
import { query } from '../api.ts';
import { useAtlasServices } from '../providers/composables.ts';

const { useLoad } = useAtlasServices();
const { name, id, other, nodes, marks, tags, base, editing, hidden } = defineProps<{
  name: string; id: string; other: string; base: string; editing: boolean;
  nodes: GraphNode[]; marks: Bookmark[]; tags: Map<string, LayerTag[]>; hidden: ReadonlyMap<string,string>;
}>();
const emit = defineEmits<{ choose: [id: string]; edit: [open: boolean]; pick: []; locate: [] }>();
const text = shallowRef(''), search = shallowRef(''), copyMessage = shallowRef('');
const input = shallowRef<HTMLInputElement | null>(null);
const identity = shallowRef<HTMLButtonElement | null>(null);
const identifierText = shallowRef<HTMLElement | null>(null);
const reveal = shallowRef(false);
const results = shallowRef<HTMLElement | null>(null);
const resultsId = useId();
watch([() => id, () => editing], async () => {
  text.value = search.value = copyMessage.value = '';
  reveal.value = false;
  await nextTick();
  if (editing) {
    input.value?.closest('.pane-body')?.scrollTo(0,0);
    input.value?.focus({ preventScroll: true });
  }
}, { immediate: true });

async function finish(next?: string) {
  if (next) emit('choose', next);
  else emit('edit', false);
  await nextTick();
  identity.value?.focus({ preventScroll: true });
}
function navigate(event: KeyboardEvent) {
  const buttons = Array.from(results.value?.querySelectorAll('button') ?? []);
  if (!buttons.length) return;
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length :
    index < 0 ? buttons.length - 1 : (index + buttons.length - 1) % buttons.length;
  event.preventDefault();
  buttons[next].focus();
}
function escape(event: KeyboardEvent) {
  if (!editing) return;
  if (id) void finish();
  else if (text.value) text.value = '';
  else return;
  event.preventDefault();
  event.stopPropagation();
}
watch(text, (value, _, cleanup) => {
  if (!value.trim()) { search.value = ''; return; }
  const timer = setTimeout(() => { search.value = value.trim(); }, 160);
  cleanup(() => clearTimeout(timer));
});
const list = useLoad<{ items: GraphNode[] }>(() =>
  editing && search.value && search.value === text.value.trim()
    ? query(base + '/nodes', { search: search.value, limit: 12 }) : null);
const peers = useLoad<{ items: { node: GraphNode }[] }>(() =>
  editing && !text.value.trim() && other && !validMapGroup(other)
    ? query(base + '/peers', { node: other, limit: 5 }) : null);
const groups = computed(() => nodes.filter(n => n.count));
const options = computed(() => {
  if (!editing) return [];
  const needle = text.value.trim().toLowerCase();
  if (needle) {
    const matches = groups.value.filter(n => (n.label + ' ' + n.id).toLowerCase().includes(needle));
    return [...(list.data?.items ?? []), ...matches.slice(0, 3)].map(node => ({ node, hint: '' }));
  }
  const choices = new Map<string, { node: GraphNode; hint: string }>();
  function add(node: GraphNode, hint: string) {
    if (node.id !== other && !choices.has(node.id)) choices.set(node.id, { node, hint });
  }
  for (const { node } of peers.data?.items ?? []) add(node, 'Contrepartie');
  for (const n of marks.slice(0, 4)) add({ ...n, label: n.label ?? undefined }, 'Favori');
  for (const n of nodes) {
    if (n.seed || !n.depth) add(n, 'Nœud principal');
    if (choices.size >= 12) break;
  }
  for (const n of groups.value.slice(0, 5)) add(n, 'Groupe');
  for (const n of nodes.slice(0, 8)) add(n, '');
  return [...choices.values()].slice(0, 16);
});

const isGroup = computed(() => validMapGroup(id));
const mapped = computed(() => nodes.find(n => n.id === id));
const identifier = computed(() => mapped.value?.value ?? id.replace(/^[^:]+:(?:account|tx):/, ''));
// A selected address may be folded back into a group while its comparison is open.
const folded = useLoad<{ items: GraphNode[] }>(() =>
  id && !isGroup.value && !mapped.value && !editing
    ? query(base + '/nodes', { search: identifier.value, limit: 8 }) : null);
const shown = computed(() => mapped.value ?? folded.data?.items.find(n => n.id === id));
const fullName = computed(() => isGroup.value ? shown.value?.label ?? id : identifier.value);
const label = computed(() => tags.get(id)?.[0]?.title || shown.value?.label);
async function copyIdentifier() {
  try {
    await navigator.clipboard.writeText(identifier.value);
    copyMessage.value = 'Identifiant copié.';
  } catch {
    reveal.value = true;
    await nextTick();
    const selection = window.getSelection();
    if (selection && identifierText.value) {
      selection.selectAllChildren(identifierText.value);
      copyMessage.value = 'Identifiant sélectionné pour copie.';
    } else copyMessage.value = 'Sélectionnez l’identifiant pour le copier.';
  }
}
</script>

<template>
  <div class="flow-endpoint" :data-point="name" :class="{ editing }" @keydown.esc="escape">
    <strong class="point-letter">{{ name }}</strong>
    <template v-if="editing">
      <input ref="input" v-model="text" :aria-label="$t('Rechercher le point ') + name"
        :aria-controls="resultsId" :placeholder="$t('Adresse, contrat ou libellé')"
        @keydown.down="navigate" @keydown.up="navigate"
        @keydown.enter.prevent="options.length && finish(options[0].node.id)" />
    </template>
    <button v-else ref="identity" type="button" class="flow-identity" @click="emit('edit',true)"
      :title="fullName" :aria-label="$t('Modifier le point ') + name + ' · ' + fullName">
      <span class="endpoint-name"><strong>{{ !id ? $t('Choisir le point ') + name : label || (isGroup ? $t('Groupe') : short(identifier)) }}</strong>
        <Icon name="pencil" :size="12" /></span>
      <small>
        <template v-if="shown">{{ chains[shown.chain].name }} · {{ shown.count ? shown.count + ' ' + $t(shown.count === 1 ? 'membre' : 'membres') : $t(nodeType(shown)) }}</template>
        <template v-else-if="isGroup">{{ $t('Groupe hors de la vue actuelle') }}</template>
        <template v-else>{{ id.split(':')[0].toUpperCase() }}</template>
        <code v-if="!isGroup && (label || reveal)" ref="identifierText" :class="{reveal}">{{ reveal ? identifier : short(identifier) }}</code>
        <template v-if="hidden.has(id)"> · {{ $t('Masqué') }}</template>
      </small>
    </button>
    <span class="point-actions">
      <button v-if="id && !editing && !isGroup" type="button"
        :aria-label="$t('Copier l’identifiant du point ') + name" :title="$t('Copier l’identifiant du point ') + name" @click="copyIdentifier">
        <Icon name="copy" :size="14" />
      </button>
      <button v-if="id && !editing" type="button" :disabled="hidden.has(id) || (isGroup && !shown)" :title="$t('Localiser le point ') + name"
        :aria-label="$t('Localiser le point ') + name" @click="emit('locate')"><Icon name="target" :size="15" /></button>
      <button type="button" :title="$t('Choisir le point ') + name + $t(' sur la carte')"
        :aria-label="$t('Choisir le point ') + name + $t(' sur la carte')" @click="emit('pick')">
        <Icon name="focus" :size="15" /><span v-if="editing">{{ $t('Sur la carte') }}</span>
      </button>
      <button v-if="editing && id" type="button" :aria-label="$t('Annuler')" @click="finish()"><Icon name="close" :size="14" /></button>
    </span>
    <small v-if="copyMessage" role="status">{{ $message(copyMessage) }}</small>
    <template v-if="editing">
      <div :id="resultsId" ref="results" class="flow-options" @keydown.down="navigate" @keydown.up="navigate">
        <button v-for="{ node:n, hint } in options" :key="n.id" type="button" :title="n.value" @click="finish(n.id)">
          <strong>{{ tags.get(n.id)?.[0]?.title || n.label || short(n.value) }}</strong>
          <span v-if="hint">{{ $t(hint) }}</span>
          <small>{{ chains[n.chain].name }} · {{ n.count ? $t('Groupe · niveau ') + n.depth : $t(nodeType(n)) }}
            <template v-if="!n.count && (n.label || tags.has(n.id))"> · {{ short(n.value) }}</template>
          </small>
        </button>
      </div>
      <small v-if="list.error" role="alert">{{ $message(list.error) }} <button class="cv-link" @click="list.retry()">{{ $t('Réessayer') }}</button></small>
      <small v-else-if="text.trim() && (text.trim() !== search || list.status === 'loading')" role="status">{{ $t('Recherche…') }}</small>
      <small v-else-if="search && list.data && !options.length">{{ $t('Aucun point trouvé.') }}</small>
    </template>
  </div>
</template>

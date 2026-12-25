<script setup lang="ts">
import { computed, onMounted, shallowRef, useId } from 'vue';
import type { Link, MapNode } from './layout.ts';
import { arrangementGraph, selectNeighbours, type RelationDirection } from './arrange-selection.ts';
import type { ArrangementTransform } from './arrange.ts';
import { short } from '../../../../packages/core/model.ts';
import Icon from '../ui/Icon.vue';
import RecordIndex from '../inspection/RecordIndex.vue';

const props = defineProps<{
  compact: boolean;
  nodes: MapNode[]; links: Link[]; chosen: string[]; seeds: string[]; inspected: string;
  primary: string[]; busy: boolean; canUndo: boolean; canRedo: boolean; plan: boolean;
}>();
const emit = defineEmits<{
  expand: [open: boolean];
  select: [nodes: string[], keepSeeds?: boolean]; transform: [action: ArrangementTransform];
  reset: []; reflow: []; frame: []; undo: []; redo: []; close: [];
}>();
const additive = defineModel<boolean>('additive', { required: true });
const id = useId();
const sections = [['selection', 'Sélection'], ['relations', 'Relations'], ['placement', 'Placement']] as const;
const heading = shallowRef<HTMLButtonElement>();
onMounted(() => heading.value?.focus({ preventScroll: true }));
const folded = shallowRef(false), search = shallowRef('');
const reduced = computed(() => props.compact || folded.value);
function toggle() {
  folded.value = !reduced.value;
  emit('expand', !folded.value);
}
const direction = shallowRef<RelationDirection>('both'), first = shallowRef(1), last = shallowRef(1);
const terminals = shallowRef(true), keep = shallowRef(true);
const graph = computed(() => arrangementGraph(props.nodes, props.links));
const origins = computed(() => props.seeds.filter(node => graph.value.members.has(node)));
const anchors = computed(() => props.primary.filter(node => graph.value.members.has(node)));
const validRange = computed(() => Number.isSafeInteger(first.value) && Number.isSafeInteger(last.value) && first.value >= 1 && last.value >= first.value);
const neighbours = computed(() => validRange.value ? selectNeighbours(graph.value, origins.value, {
  from: first.value, to: last.value, direction: direction.value, terminals: terminals.value, includeSeeds: keep.value,
}) : []);
const found = computed(() => {
  const term = search.value.trim().toLowerCase();
  if (!term) return [];
  const matches: MapNode[] = [];
  for (const n of props.nodes) {
    if (!n.data.count && (n.data.id.toLowerCase().includes(term) || n.data.label?.toLowerCase().includes(term))) matches.push(n);
    if (matches.length === 8) break;
  }
  return matches;
});
function addNode(node: string) {
  emit('select', [...new Set([...props.chosen, node])]);
  search.value = '';
}
function lastLevelOnly() {
  first.value = last.value;
  keep.value = false;
}
const moves = [['left','←','Déplacer à gauche'], ['up','↑','Déplacer vers le haut'], ['down','↓','Déplacer vers le bas'], ['right','→','Déplacer à droite']] as const;
</script>
<template>
  <section class="arrangement-panel" :data-folded="reduced" :aria-label="$t('Outils de placement')" @keydown.esc.stop.prevent="emit('close')">
    <header>
      <button ref="heading" type="button" class="arrangement-heading" :aria-label="$t(reduced ? 'Déployer les outils de placement' : 'Réduire les outils de placement')" :aria-expanded="!reduced" :aria-controls="id" @click="toggle">
        <Icon name="pan" :size="16" /><b>{{ $t('Organiser') }}</b><Icon :name="reduced ? 'right' : 'down'" :size="13" />
      </button>
      <span role="status">{{ chosen.length }} {{ $t(chosen.length === 1 ? 'nœud sélectionné' : 'nœuds sélectionnés') }}</span>
      <button type="button" class="icon-btn" :aria-label="$t('Fermer les outils de placement')" @click="emit('close')"><Icon name="close" :size="15" /></button>
    </header>
    <div v-show="!reduced" :id="id" class="arrangement-body pane-body">
      <RecordIndex label="Sections des outils de placement" :prefix="id" :sections="sections" />
      <fieldset :disabled="busy">
        <legend :id="id + '-selection'" tabindex="-1">{{ $t('Sélection') }}</legend>
        <label><input v-model="additive" type="checkbox" /> {{ $t('Ajouter ou retirer au clic') }}</label>
        <small>{{ $t('Cliquez sur un nœud ou tracez un rectangle. Maj ajoute à la sélection.') }}</small>
        <div class="arrangement-actions">
          <button type="button" :disabled="!graph.members.has(inspected)" @click="emit('select', [inspected])">{{ $t('Nœud inspecté') }}</button>
          <button type="button" :disabled="!anchors.length" :aria-label="$t('Sélectionner les nœuds principaux')" @click="emit('select', anchors)">{{ $t('Nœuds principaux') }}</button>
          <button type="button" :disabled="!graph.members.size" @click="emit('select', [...graph.members])">{{ $t('Tout sélectionner') }}</button>
          <button type="button" :disabled="!chosen.length && !origins.length" @click="emit('select', [])">{{ $t('Vider') }}</button>
        </div>
        <label class="arrangement-search">{{ $t('Ajouter un nœud') }}<input v-model="search" type="search" :placeholder="$t('Nom ou adresse')" /></label>
        <div v-if="search" class="arrangement-results">
          <button v-for="n in found" :key="n.data.id" type="button" :title="n.data.id" @click="addNode(n.data.id)">{{ n.data.label || short(n.data.value) }} · {{ n.data.chain.toUpperCase() }}</button>
          <small v-if="!found.length">{{ $t('Aucun nœud correspondant dans la vue.') }}</small>
        </div>
      </fieldset>
      <fieldset :disabled="busy">
        <legend :id="id + '-relations'" tabindex="-1">{{ $t('Étendre par relation') }}</legend>
        <label>{{ $t('Sens des relations') }}<select v-model="direction">
          <option value="both">{{ $t('Entrantes et sortantes') }}</option><option value="incoming">{{ $t('Entrantes') }}</option><option value="outgoing">{{ $t('Sortantes') }}</option>
        </select></label>
        <div class="arrangement-levels">
          <label>{{ $t('Du niveau') }}<input v-model.number="first" type="number" min="1" step="1" /></label>
          <label>{{ $t('Au niveau') }}<input v-model.number="last" type="number" :min="first || 1" step="1" /></label>
        </div>
        <div class="arrangement-actions">
          <button type="button" @click="first = last = 1">{{ $t('Voisins directs') }}</button>
          <button type="button" :disabled="!validRange" @click="last++">{{ $t('Un niveau de plus') }}</button>
          <button type="button" :disabled="!validRange || first === last && !keep" @click="lastLevelOnly">{{ $t('Dernier niveau seul') }}</button>
        </div>
        <label><input v-model="keep" type="checkbox" /> {{ $t('Garder les points de départ') }} ({{ origins.length }})</label>
        <label><input v-model="terminals" type="checkbox" /> {{ $t('Inclure les extrémités sans niveau suivant') }}</label>
        <small v-if="!validRange" role="status">{{ $t('Choisissez un intervalle de niveaux croissant à partir de 1.') }}</small>
        <button type="button" class="apply-neighbours" :disabled="!origins.length || !validRange" @click="emit('select', neighbours, true)">
          {{ $t('Sélectionner le voisinage') }} ({{ neighbours.length }})
        </button>
      </fieldset>
      <fieldset :disabled="busy || !chosen.length">
        <legend :id="id + '-placement'" tabindex="-1">{{ $t('Déplacer et aligner') }}</legend>
        <button type="button" @click="emit('frame')">{{ $t('Cadrer la sélection') }}</button>
        <div class="arrangement-actions">
          <button v-for="[action, glyph, label] in moves" :key="action" type="button" :aria-label="$t(label)" :title="$t(label)" @click="emit('transform', action)">{{ glyph }}</button>
        </div>
        <div class="arrangement-grid">
          <button type="button" :disabled="chosen.length < 2" @click="emit('transform', 'row')">{{ $t('Aligner en ligne') }}</button>
          <button type="button" :disabled="chosen.length < 2" @click="emit('transform', 'column')">{{ $t('Aligner en colonne') }}</button>
          <button type="button" :disabled="chosen.length < 3" @click="emit('transform', 'space-x')">{{ $t('Espacer horizontalement') }}</button>
          <button type="button" :disabled="chosen.length < 3" @click="emit('transform', 'space-y')">{{ $t('Espacer verticalement') }}</button>
        </div>
        <button type="button" @click="emit('reset')">{{ $t('Placement automatique') }}</button>
      </fieldset>
      <button v-if="plan" type="button" class="reflow-plan" :disabled="busy" @click="emit('reflow')">{{ $t('Recalculer le plan') }}</button>
    </div>
    <footer v-if="!reduced && (canUndo || canRedo)">
      <button type="button" :disabled="busy || !canUndo" :aria-label="$t('Annuler le déplacement')" @click="emit('undo')">{{ $t('Annuler') }}</button>
      <button type="button" :disabled="busy || !canRedo" :aria-label="$t('Rétablir le déplacement')" @click="emit('redo')">{{ $t('Rétablir') }}</button>
    </footer>
  </section>
</template>
<style lang="scss">
.arrangement-panel {
  grid-area:1/1;
  align-self:start;
  justify-self:end;
  z-index:5;
  pointer-events:auto;
  display:flex;
  flex-direction:column;
  width:min(286px,100%);
  max-height:100%;
  min-height:0;
  overflow:hidden;
  background:var(--paper);
  color:var(--ink);
  border:1px solid var(--edge);
  border-radius:9px;
  font-size:12px;
  header,footer { flex:none; display:flex; align-items:center; gap:7px; padding:6px 9px; }
  header { background:var(--field); }
  .arrangement-heading { display:inline-flex; align-items:center; gap:6px; margin-right:auto; }
  header span,small { color:var(--muted); font-size:11px; }
  .arrangement-body { flex:0 1 auto; min-height:0; padding:0 10px; scroll-padding-block-start:40px; }
  .arrangement-body .record-index { margin-inline:-10px; }
  fieldset { display:grid; border:0; border-top:1px solid var(--line); padding:6px 0 9px; gap:5px; min-width:0; margin:4px 0 0; }
  legend { padding:0 5px 0 0; font-weight:650; color:var(--ink); }
  label { display:flex; align-items:center; gap:5px; margin:0; font-size:11px; }
  .arrangement-actions { display:flex; flex-wrap:wrap; gap:4px; }
  .arrangement-search,.arrangement-levels label { display:grid; gap:3px; }
  input:not([type=checkbox]),select {
    min-width:0; width:100%; margin:0; min-height:29px; padding:3px 6px;
    background:var(--field); color:var(--ink); border:1px solid var(--line); border-radius:4px; font:inherit;
  }
  input[type=checkbox] { accent-color:var(--accent); }
  .arrangement-levels,.arrangement-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:4px; }
  .arrangement-body button,footer button { border:1px solid var(--line); padding:3px 6px; min-height:27px; border-radius:4px; color:var(--ink); background:var(--field); font-size:11px; }
  .arrangement-body button:hover:enabled,.apply-neighbours:enabled { color:var(--accent); }
  button:disabled,fieldset:disabled button { opacity:.45; }
  footer { border-top:1px solid var(--line); }
  .reflow-plan { width:100%; margin-bottom:5px; }
  .arrangement-results { display:grid; max-height:110px; overflow:auto; }
  @container map-space (max-width:570px) { & { width:min(260px,calc(100% - 24px)); max-height:min(65cqh,100%); } }
  .dock-arrangement > & { width:100%; height:100%; border:0; border-radius:inherit; }
  .dock-arrangement & .arrangement-body { flex:1; }
}
</style>

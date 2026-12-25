<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue';
import Icon from '../ui/Icon.vue';
import { regionalLocale, translate } from '../locales/messages.ts';
import type { LinkFamily } from './link-family.ts';
import type { MapDisplay } from './map-props.ts';

const { display, canSimplify, visibleLinks, available, proofMode, picking, groupingPaused,
  hiddenHeads = 0, grouped = 0, groups = 0, bundledLinks = 0, internalLinks = 0 } = defineProps<{
  display: MapDisplay;
  canSimplify: boolean;
  visibleLinks: number;
  available: number;
  proofMode: boolean;
  picking: boolean;
  groupingPaused: boolean;
  hiddenHeads?: number;
  bundledLinks?: number;
  internalLinks?: number;
  grouped?: number;
  groups?: number;
}>();
const emit = defineEmits<{ change: [patch: Partial<MapDisplay>] }>();
const choices = [
  { value: 'relations', label: 'Relations', detail: 'Filiation, groupes et participants' },
  { value: 'transactions', label: 'Transactions et appels', detail: 'Opérations enregistrées sur la chaîne' },
  { value: 'both', label: 'Les deux', detail: 'Relations et opérations enregistrées' },
] as const;
const layerLabels = { relations: 'Relations', transactions: 'Transactions', both: 'Liens' } as const;
const id = useId();
const open = shallowRef(false);
const trigger = shallowRef<HTMLButtonElement>();
const options = shallowRef<HTMLElement>();
const focused = shallowRef<'nodes' | 'links' | 'options' | 'labels' | 'counts'>('nodes');
const labelsAvailable = computed(() => display.nodes || (proofMode && display.links));
// A zoomed-in view can have zero groups. Allow configuring the next overview.
const countsUnavailable = computed(() => {
  if (!display.nodes) return 'Affichez les nœuds pour voir les effectifs des groupes.';
  if (display.density !== 'auto') return 'Choisissez la densité Auto dans Types de liens pour voir les effectifs.';
  if (picking || groupingPaused) return 'Les groupes visuels sont temporairement désactivés.';
  return '';
});
const tabStop = computed(() => (focused.value === 'labels' && !labelsAvailable.value) ||
  (focused.value === 'counts' && (proofMode || countsUnavailable.value)) ||
  (focused.value === 'nodes' && picking) ? 'links' : focused.value);
const selectedLabel = computed(() => translate(choices.find(choice => choice.value === display.linkFamily)!.label));
const densities = [
  { value: 'auto', label: 'Auto', detail: 'Survolez un groupe pour voir ses voisins. Zoomez pour séparer les liens. Sur les cartes denses, les liens secondaires réapparaissent à l’arrêt.' },
  { value: 'essential', label: 'Essentiels', detail: 'L’allègement conserve les chemins, les ponts et les plus gros transferts de chaque actif.' },
  { value: 'all', label: 'Complet', detail: 'Dessine chaque nœud et chaque lien de la sélection, même superposés.' },
] as const;
const density = computed(() => densities.find(choice => choice.value === display.density)!);
const description = computed(() => selectedLabel.value + ' · ' + translate(density.value.label));
const countLabel = computed(() => visibleLinks.toLocaleString(regionalLocale()) + ' ' + translate('liens affichés sur') + ' ' + available.toLocaleString(regionalLocale()));
const omitted = computed(() => Math.max(0, available - visibleLinks));

function selectFamily(family: LinkFamily) {
  if (display.linkFamily !== family || !display.links) emit('change', { linkFamily: family, links: true });
}
function close() {
  open.value = false;
  trigger.value?.focus({ preventScroll: true });
}
function outside(target: EventTarget | null) {
  return target instanceof Node && !options.value?.contains(target) && !trigger.value?.contains(target);
}
watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  void nextTick(() => options.value?.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true }));
  const dismiss = (event: Event) => { if (outside(event.target)) open.value = false; };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  cleanup(() => {
    document.removeEventListener('pointerdown', dismiss);
    document.removeEventListener('focusin', dismiss);
  });
});
function navigate(event: KeyboardEvent) {
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button[data-layer]:not(:disabled)')];
  const i = buttons.indexOf(event.target as HTMLButtonElement);
  if (i < 0) return;
  const target = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: buttons.length - 1 }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  buttons[(target + buttons.length) % buttons.length].focus();
}
</script>

<template>
  <div class="map-display-tools" role="toolbar" :aria-label="$t('Affichage de la carte')" @keydown="navigate">
    <button type="button" data-layer :aria-label="$t('Nœuds')" :aria-pressed="display.nodes" :disabled="picking"
      :title="$t(display.nodes ? 'Masquer les nœuds' : 'Afficher les nœuds')" :tabindex="tabStop === 'nodes' ? 0 : -1"
      @focus="focused = 'nodes'" @click="emit('change', { nodes: !display.nodes })">
      <Icon name="node" :size="15" /><span>{{ $t('Nœuds') }}</span>
    </button>
    <div class="map-link-controls">
      <button type="button" data-layer :aria-label="display.linkFamily === 'both' ? $t('Liens') : $t('Liens') + ' · ' + selectedLabel"
        :aria-description="selectedLabel" :aria-pressed="display.links"
        :title="$t(display.links ? 'Masquer les liens' : 'Afficher les liens') + ' · ' + selectedLabel"
        :tabindex="tabStop === 'links' ? 0 : -1" @focus="focused = 'links'" @click="emit('change', { links: !display.links })">
        <Icon :name="display.linkFamily === 'transactions' ? 'activity' : display.linkFamily === 'relations' ? 'split' : 'link'" :size="15" />
        <span>{{ $t(layerLabels[display.linkFamily]) }}</span>
      </button>
      <button ref="trigger" type="button" data-layer class="map-link-choices" :aria-label="$t('Types de liens')"
        :aria-expanded="open" :aria-controls="id" :aria-description="description"
        :title="$t('Types de liens') + ' · ' + description" :tabindex="tabStop === 'options' ? 0 : -1"
        @focus="focused = 'options'" @click="open = !open" @keydown.arrow-up.prevent="open = true">
        <Icon name="down" :size="15" />
      </button>
    </div>
    <section v-if="open" ref="options" :id="id" class="map-link-options" @keydown.esc.stop.prevent="close">
      <fieldset :aria-labelledby="id + '-title'">
        <legend>
          <span :id="id + '-title'">{{ $t('Types de liens') }}</span>
          <span class="map-link-count">{{ visibleLinks.toLocaleString($region()) }} {{ $t(visibleLinks === 1 ? 'lien' : 'liens') }}</span>
        </legend>
        <label v-for="choice in choices" :key="choice.value">
          <input type="radio" :name="id" :value="choice.value" :checked="display.linkFamily === choice.value"
            :aria-label="$t(choice.label)" :aria-describedby="id + choice.value" @click="selectFamily(choice.value)" />
          <span><strong>{{ $t(choice.label) }}</strong><small :id="id + choice.value">{{ $t(choice.detail) }}</small></span>
        </label>
      </fieldset>
      <fieldset class="map-density" :title="countLabel" :aria-describedby="id + '-density-info'">
        <legend>{{ $t('Densité de la carte') }}
          <span v-if="display.links && omitted" class="map-link-count">{{ omitted.toLocaleString($region()) }} {{ $t('masqués') }}</span>
        </legend>
        <div class="density-options">
          <label v-for="choice in densities" :key="choice.value">
            <input type="radio" :name="id + '-density'" :value="choice.value" :checked="display.density === choice.value"
              @change="emit('change', { density: choice.value })" />
            <strong>{{ $t(choice.label) }}</strong>
          </label>
        </div>
        <small :id="id + '-density-info'">{{ $t(density.detail) }}</small>
        <small v-if="display.density === 'essential' && !canSimplify">{{ $t('Tous les liens sont nécessaires à cette vue.') }}</small>
        <small v-if="groups">{{ grouped.toLocaleString($region()) }} {{ $t('nœuds répartis en') }} {{ groups.toLocaleString($region()) }} {{ $t('groupes visuels') }}</small>
        <small v-if="display.links && bundledLinks">{{ bundledLinks.toLocaleString($region()) }} {{ $t('liens réunis sur des tracés communs') }}</small>
        <small v-if="display.links && internalLinks">{{ internalLinks.toLocaleString($region()) }} {{ $t(internalLinks === 1 ? 'lien interne à un groupe' : 'liens internes aux groupes') }}</small>
        <small v-if="hiddenHeads">{{ hiddenHeads.toLocaleString($region()) }} {{ $t('flèches superposées masquées') }}</small>
      </fieldset>
    </section>
    <button type="button" data-layer :aria-label="$t('Libellés')" :aria-pressed="display.labels && labelsAvailable" :disabled="!labelsAvailable"
      :title="$t(display.labels ? 'Masquer les libellés' : 'Afficher les libellés')" :tabindex="tabStop === 'labels' ? 0 : -1"
      @focus="focused = 'labels'" @click="emit('change', { labels: !display.labels })">
      <Icon name="text" :size="15" /><span>{{ $t('Libellés') }}</span>
    </button>
    <button v-if="!proofMode" type="button" data-layer class="map-group-counts" :aria-label="$t('Effectifs des groupes')"
      :aria-pressed="display.groupCounts && !countsUnavailable" :disabled="!!countsUnavailable"
      :title="$t(countsUnavailable || (display.groupCounts ? 'Masquer les effectifs des groupes' : 'Afficher les effectifs des groupes'))"
      :tabindex="tabStop === 'counts' ? 0 : -1" @focus="focused = 'counts'"
      @click="emit('change', { groupCounts: !display.groupCounts })">
      <Icon name="hash" :size="15" /><span>{{ $t('Effectifs') }}</span>
    </button>
  </div>
</template>

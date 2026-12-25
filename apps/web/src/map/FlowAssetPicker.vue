<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue';
import type { Asset } from '../../../../packages/core/model.ts';
import { assetKey, type FlowAsset } from '../../../../packages/core/flows.ts';
import Icon from '../ui/Icon.vue';
import { assetLabel } from './pair-view.ts';

const props = defineProps<{ assets: Asset[]; selected: FlowAsset[]; open: boolean; loaded: boolean; locked?: boolean; error?: string }>();
const emit = defineEmits<{ toggle: []; change: [values: FlowAsset[]]; retry: [] }>();
const id = useId();
const search = shallowRef('');
const limit = shallowRef(40);
const keys = computed(() => new Set(props.selected.map(assetKey)));
const choices = computed(() => {
  const all = new Map(props.assets.map(a => [assetKey(a), a]));
  for (const a of props.selected) if (!all.has(assetKey(a))) all.set(assetKey(a), { ...a, symbol: a.id, decimals: null });
  return all;
});
const matches = computed(() => {
  const term = search.value.trim().toLowerCase();
  return [...choices.value.values()].filter(a => assetLabel(a).toLowerCase().includes(term));
});
const summary = computed(() => props.selected.slice(0, 2).map(a => {
  const found = choices.value.get(assetKey(a));
  return (found?.symbol ?? a.id) + (a.tokenId === undefined ? '' : ' #' + a.tokenId);
}).join(', '));
watch(search, () => { limit.value = 40; });
watch(() => props.open, open => { if (!open) search.value = ''; });
function toggle(asset: Asset) {
  const key = assetKey(asset);
  emit('change', keys.value.has(key) ? props.selected.filter(a => assetKey(a) !== key) : [...props.selected, asset]);
}
</script>
<template>
  <div class="flow-asset-scope">
    <button class="scope-trigger asset-trigger" type="button" data-flow-editor :disabled="locked" :aria-expanded="open" :aria-controls="id"
      :aria-label="$t('Actifs étudiés')" @click="emit('toggle')">
      <Icon name="layers" :size="16" /><span><b>{{ $t('Actifs étudiés') }}</b>
      <small>{{ selected.length ? summary : $t('Tous les actifs') }}<template v-if="selected.length > 2"> +{{ selected.length - 2 }}</template></small></span><Icon v-if="!locked" name="down" :size="14" />
    </button>
    <div v-if="open" :id="id" class="flow-editor asset-options" role="group" :aria-label="$t('Actifs étudiés')">
      <label v-if="choices.size > 8" class="flow-field">{{ $t('Rechercher un actif') }}<input v-model="search" type="text" /></label>
      <button type="button" :aria-pressed="!selected.length" @click="emit('change', [])">{{ $t('Tous les actifs') }}</button>
      <div class="asset-option-list">
        <label v-for="a in matches.slice(0, limit)" :key="assetKey(a)" :title="assetLabel(a)">
          <input type="checkbox" :checked="keys.has(assetKey(a))" :aria-label="assetLabel(a)" @change="toggle(a)" />
          <span><b>{{ a.symbol }}<template v-if="a.tokenId !== undefined"> #{{ a.tokenId }}</template></b><small>{{ a.id }}</small></span>
        </label>
      </div>
      <button v-if="matches.length > limit" type="button" @click="limit += 40">{{ $t('Afficher davantage') }}</button>
      <small v-if="!loaded && !error" role="status">{{ $t('Lecture en cours…') }}</small>
      <small v-else-if="!matches.length && !error" role="status">{{ $t('Aucun actif correspondant.') }}</small>
      <small v-if="error" role="alert">{{ $message(error) }} <button type="button" @click="emit('retry')">{{ $t('Réessayer') }}</button></small>
    </div>
  </div>
</template>

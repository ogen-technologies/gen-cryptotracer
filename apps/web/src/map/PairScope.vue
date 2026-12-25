<script setup lang="ts">
import { computed } from 'vue';
import { type Asset, kinds } from '../../../../packages/core/model.ts';
import { assetKey, readAmountFilter, readFlowAssets, type PairDetail } from '../../../../packages/core/flows.ts';
import { boundsSummary } from './flow-amount-input.ts';
import { translate } from '../locales/messages.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { relationLabel } from './pair-view.ts';
import Icon from '../ui/Icon.vue';

const { useLoad } = useAtlasServices();
const { base, params, detail, kind } = defineProps<{
  base: string; params: string; detail?: PairDetail; kind: string; locked: boolean;
}>();
const emit = defineEmits<{ filters: []; kind: [value: string] }>();
const amount = computed(() => readAmountFilter(new URLSearchParams(params).get('amountFilter') ?? undefined));
const selectedAssets = computed(() => readFlowAssets(new URLSearchParams(params).get('assets') ?? undefined));
const filterAssets = useLoad<Asset[]>(() => amount.value || selectedAssets.value.length ? base + '/flows/assets' : null, () => base);
const assetNames = computed(() => {
  const symbols = new Map((filterAssets.data ?? detail?.assets ?? []).map(a => [assetKey(a), a.symbol]));
  return selectedAssets.value.map(a => (symbols.get(assetKey(a)) ?? a.id) + (a.tokenId === undefined ? '' : ' #' + a.tokenId));
});
const limits = computed(() => {
  const f = amount.value, list = filterAssets.data ?? detail?.assets ?? [];
  if (!f) return [];
  if (f.basis === 'transfer') return [translate('Montant du transfert') + ' ' + boundsSummary(f, list)];
  return [f.balance && translate('Solde') + ' ' + boundsSummary(f.balance, list),
    f.volume && translate('Volume') + ' ' + boundsSummary(f.volume, list)].filter(Boolean);
});

const period = computed(() => {
  const values = new URLSearchParams(params);
  return values.has('from') && values.has('to') ? ['from','to'].map(key =>
    new Date(Number(values.get(key))).toISOString().replace('T',' ').replace('Z','')).join(' – ') : '';
});
const caption = computed(() => [assetNames.value.join(', '), kind && relationLabel(kind),
  period.value && translate('Période'), ...limits.value].filter(Boolean).join(' · '));
</script>
<template>
  <details class="pair-scope">
    <summary><Icon name="sliders" :size="14" />{{ $t('Filtres de la carte') }}
      <span>{{ caption || $t('Tous les événements') }}</span><Icon name="down" :size="14" /></summary>
    <div>
      <p v-if="assetNames.length">{{ $t('Actifs étudiés') }} · {{ assetNames.join(', ') }}</p>
      <p v-if="period">{{ $t('Période affichée (UTC)') }} · {{ period }}</p>
      <p v-for="line in limits" :key="String(line)">{{ line }}</p>
      <label>{{ $t('Événements de la carte') }}
        <select :value="kind" :disabled="locked" @change="emit('kind', ($event.target as HTMLSelectElement).value)">
          <option value="">{{ $t('Tous les événements') }}</option>
          <option v-for="k in [...kinds,'context']" :key="k" :value="k">{{ relationLabel(k) }}</option>
        </select>
      </label>
      <button class="pair-link" type="button" :disabled="locked" @click="emit('filters')">{{ $t('Ouvrir les réglages de Flux') }}</button>
    </div>
  </details>
</template>

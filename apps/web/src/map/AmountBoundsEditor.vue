<script setup lang="ts">
import { computed, useId } from 'vue';
import { assetKey } from '../../../../packages/core/flows.ts';
import type { Asset } from '../../../../packages/core/model.ts';
import type { AmountDraft } from './flow-amount-input.ts';
import { assetLabel } from './pair-view.ts';
const props = defineProps<{ assets: Asset[]; draft: AmountDraft; invalid: boolean }>();
const id = useId();
const asset = computed(() => props.assets.find(a => assetKey(a) === props.draft.asset));
function exact(enabled: boolean) {
  const d = props.draft;
  if (enabled && !d.value) d.value = d.min || d.max;
  if (!enabled && !d.min && !d.max) d.min = d.max = d.value;
  d.exact = enabled;
}
</script>
<template>
  <div class="bounds-editor">
    <label class="flow-field">{{ $t('Actif du filtre') }}
      <select v-model="draft.asset"><option v-for="a in assets" :key="assetKey(a)" :value="assetKey(a)">{{ assetLabel(a) }}</option></select>
    </label>
    <div class="amount-mode" role="group" :aria-label="$t('Type de montant')">
      <button type="button" :aria-pressed="!draft.exact" @click="exact(false)">{{ $t('Min / max') }}</button>
      <button type="button" :aria-pressed="draft.exact" @click="exact(true)">{{ $t('Montant exact') }}</button>
    </div>
    <div v-if="!draft.exact" class="amount-bounds">
      <label class="flow-field">{{ $t('Montant minimum') }}<input v-model="draft.min" type="text" inputmode="decimal"
        :aria-invalid="invalid" :aria-describedby="invalid ? id : undefined" :placeholder="$t('Sans minimum')" /></label>
      <label class="flow-field">{{ $t('Montant maximum') }}<input v-model="draft.max" type="text" inputmode="decimal"
        :aria-invalid="invalid" :aria-describedby="invalid ? id : undefined" :placeholder="$t('Sans maximum')" /></label>
    </div>
    <label v-else class="flow-field amount-exact">{{ $t('Montant exact') }}<input v-model="draft.value" type="text" inputmode="decimal"
      :aria-invalid="invalid" :aria-describedby="invalid ? id : undefined" :placeholder="asset?.symbol" /></label>
    <small v-if="asset?.decimals === null">{{ $t('Précision inconnue : saisissez les unités entières.') }}</small>
    <small v-if="invalid" :id="id" role="alert">{{ $t(draft.exact ? 'Saisissez un montant valide pour cet actif.' : 'Renseignez au moins une borne valide. Le minimum doit être inférieur ou égal au maximum.') }}</small>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch, watchEffect } from 'vue';
import type { Asset } from '../../../../packages/core/model.ts';
import type { FlowAmountFilter } from '../../../../packages/core/flows.ts';
import { translate } from '../locales/messages.ts';
import Icon from '../ui/Icon.vue';
import AmountBoundsEditor from './AmountBoundsEditor.vue';
import { amountDraft, boundsSummary, draftBounds, type AmountDraft } from './flow-amount-input.ts';
const props = defineProps<{
  scope: string; preferred: string; assets: Asset[]; ready: boolean; loadError?: string;
  open: boolean; filter?: FlowAmountFilter;
}>();
const emit = defineEmits<{ apply: [value?: FlowAmountFilter]; toggle: []; close: []; retry: [] }>();
const id = useId(), trigger = shallowRef<HTMLButtonElement>();
const mode = shallowRef<'transfer' | 'wallets'>('transfer');
const criteria = ['balance', 'volume'] as const;
const titles = { balance: 'Solde connu du wallet', volume: 'Volume observé du wallet' } as const;
const enabled = ref({ balance: true, volume: false });
const draft = ref<Record<'transfer' | 'balance' | 'volume', AmountDraft>>();
const peers = shallowRef(true), submitted = shallowRef(false);
const summary = computed(() => {
  const f = props.filter;
  if (!f) return translate('Sans borne');
  if (f.basis === 'transfer') return boundsSummary(f, props.assets);
  return criteria.filter(k => f[k]).map(k => translate(k === 'balance' ? 'Solde' : 'Volume') + ' ' + boundsSummary(f[k]!, props.assets)).join(' · ');
});
watch([() => props.scope, () => props.filter], () => { draft.value = undefined; submitted.value = false; }, { flush: 'sync' });
watchEffect(() => {
  if (!props.open || draft.value || !props.ready || !props.assets.length) return;
  const f = props.filter, wallet = f?.basis === 'wallets' ? f : undefined;
  mode.value = f?.basis ?? 'transfer';
  enabled.value = { balance: wallet ? !!wallet.balance : true, volume: !!wallet?.volume };
  peers.value = wallet?.peers ?? true;
  const read = (key: 'balance' | 'volume') => amountDraft(wallet?.[key], props.assets, props.preferred);
  draft.value = { transfer: amountDraft(f?.basis === 'transfer' ? f : undefined, props.assets, props.preferred),
    balance: read('balance'), volume: read('volume') };
});
const bounds = computed(() => {
  const d = draft.value;
  if (!d) return;
  return { transfer: draftBounds(d.transfer, props.assets), balance: draftBounds(d.balance, props.assets), volume: draftBounds(d.volume, props.assets) };
});
function apply() {
  const v = bounds.value;
  if (!v) return;
  submitted.value = true;
  if (mode.value === 'transfer') {
    if (!v.transfer) return;
    emit('apply', { basis: 'transfer', ...v.transfer });
  } else {
    if (!criteria.some(k => enabled.value[k]) || criteria.some(k => enabled.value[k] && !v[k])) return;
    emit('apply', { basis: 'wallets', peers: peers.value, balance: enabled.value.balance ? v.balance : undefined,
      volume: enabled.value.volume ? v.volume : undefined });
  }
  emit('close');
}
function clear() {
  emit('apply', undefined);
  if (props.open) emit('close');
  trigger.value?.focus({ preventScroll: true });
}
</script>
<template>
  <div class="scope-field amount-field" :class="{ applied: filter }">
    <button ref="trigger" type="button" class="scope-trigger" data-flow-editor :aria-expanded="open" :aria-controls="id"
      :aria-label="$t('Filtrer par montant')" :aria-describedby="id + '-summary'" :title="summary" @click="emit('toggle')">
      <Icon name="sliders" :size="16" /><span><b>{{ $t(filter?.basis === 'wallets' ? 'Wallets' : filter ? 'Transferts' : 'Montant') }}</b>
      <small :id="id + '-summary'">{{ summary }}</small></span><Icon name="down" :size="12" />
    </button>
    <button v-if="filter" type="button" class="scope-clear" :aria-label="$t('Effacer le filtre de montant')" :title="$t('Effacer le filtre de montant')"
      @click="clear"><Icon name="close" :size="13" /></button>
  </div>
  <form v-if="open" :id="id" class="flow-editor amount-fields" @submit.prevent="apply">
    <div class="amount-target" role="group" :aria-label="$t('Limiter la vue')">
      <button type="button" :aria-pressed="mode === 'transfer'" @click="mode = 'transfer'; submitted = false">{{ $t('Transferts') }}</button>
      <button type="button" :aria-pressed="mode === 'wallets'" @click="mode = 'wallets'; submitted = false">{{ $t('Wallets') }}</button>
    </div>
    <template v-if="draft && ready">
      <template v-if="mode === 'transfer'">
        <AmountBoundsEditor :draft="draft.transfer" :assets="assets" :invalid="submitted && !bounds?.transfer" />
        <small>{{ $t('Chaque transfert est comparé avant le regroupement des liens.') }}</small>
      </template>
      <template v-else>
        <fieldset v-for="key in criteria" :key="key" class="wallet-criterion">
          <legend><label class="amount-peers"><input type="checkbox" v-model="enabled[key]" />{{ $t(titles[key]) }}</label></legend>
          <template v-if="enabled[key]">
            <AmountBoundsEditor :draft="draft[key]" :assets="assets" :invalid="submitted && !bounds?.[key]" />
            <small>{{ $t(key === 'balance' ? 'Dernier solde relevé, hors fonds immobilisés. Les wallets sans relevé de cet actif sont exclus.'
              : 'Entrées créditées et sorties observées dans la période, pour chaque wallet. Un transfert à soi-même compte une fois.') }}</small>
          </template>
        </fieldset>
        <label class="amount-peers"><input type="checkbox" v-model="peers" />{{ $t('Inclure les contreparties directes') }}</label>
        <small v-if="!enabled.volume && !enabled.balance" role="status">{{ $t('Choisissez au moins un critère wallet.') }}</small>
      </template>
    </template>
    <small v-if="loadError" role="alert">{{ $message(loadError) }} <button type="button" @click="emit('retry')">{{ $t('Réessayer') }}</button></small>
    <small v-else-if="!ready" role="status">{{ $t('Lecture des actifs…') }}</small>
    <small v-else-if="!assets.length" role="status">{{ $t('Aucun actif relevé dans ce périmètre.') }}</small>
    <div class="amount-actions">
      <button type="button" @click="draft = undefined; submitted = false; emit('close')">{{ $t('Annuler') }}</button>
      <button type="submit" class="flow-apply" :disabled="!ready || !draft || mode === 'wallets' && !enabled.balance && !enabled.volume">{{ $t('Appliquer le filtre') }}</button>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { assetKey, type ActivityFilter, type PairActivity, type PairDetail } from '../../../../packages/core/flows.ts';
import { kinds, short, type Kind } from '../../../../packages/core/model.ts';
import { number } from '../api.ts';
import { formatTime } from '../inspection/identity.ts';
import When from '../inspection/When.vue';
import Pagination from '../ui/Pagination.vue';
import { assetLabel, relationLabel } from './pair-view.ts';
import { pairPageSize } from './use-pair.ts';
import PairProof from './PairProof.vue';

const { data, filter, detail } = defineProps<{
  data?: PairActivity; detail?: PairDetail; filter: ActivityFilter; offset: number;
}>();
const emit = defineEmits<{ filter: [value: ActivityFilter]; page: [offset: number]; evidence: [id: string] }>();
const term = shallowRef(filter.tx ?? '');
const assetTerm = shallowRef('');
const assetLimit = 64;
const assetChoices = computed(() => {
  const all = detail?.assets ?? [];
  if (all.length <= assetLimit) return all;
  const needle = assetTerm.value.trim().toLowerCase();
  const current = filter.asset ? assetKey(filter.asset) : '';
  const choices = [];
  for (const asset of all) {
    if (current && current === assetKey(asset)) choices.unshift(asset);
    else if (choices.length < assetLimit && (!needle || assetLabel(asset).toLowerCase().includes(needle))) choices.push(asset);
    if (!current && choices.length === assetLimit) break;
  }
  return choices;
});
watch(() => filter.tx, v => { term.value = v ?? ''; });
watch(term, (v, _, cleanup) => {
  if (v.trim() === (filter.tx ?? '')) return;
  const timer = setTimeout(() => update({ tx: v.trim() || undefined }), 220);
  cleanup(() => clearTimeout(timer));
});
function update(patch: ActivityFilter) {
  emit('filter', { ...filter, bin: undefined, ...patch });
}
const filtered = computed(() => Object.values(filter).some(value => value !== undefined));
const histogram = computed(() => data?.histogram);
const peak = computed(() => Math.max(1, ...histogram.value?.bins ?? []));
const enabledBins = computed(() => histogram.value?.bins.flatMap((n,i) => n ? [i] : []) ?? []);
function navigate(event: KeyboardEvent, index: number) {
  const buttons = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll('button');
  const indices = enabledBins.value, pos = indices.indexOf(index);
  const next = { ArrowRight: pos + 1, ArrowLeft: pos - 1, Home: 0, End: indices.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  buttons?.[indices[(next + indices.length) % indices.length]]?.focus();
}
function range(index: number) {
  const h = histogram.value!;
  const from = h.from!, span = h.to! - from + 1;
  const edge = (i: number) => from + Math.ceil(i * span / h.bins.length);
  return formatTime.format(edge(index)) + ' – ' + formatTime.format(edge(index + 1) - 1) + ' UTC';
}
const transactions = computed(() => {
  const groups = new Map<string, PairActivity['items']>();
  for (const row of data?.items ?? []) {
    const { chain, tx } = row.event.proof;
    const key = chain + ':' + tx;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
});
</script>

<template>
  <div class="pair-filters">
    <select :aria-label="$t('Sens des échanges')" :value="filter.direction ?? ''"
      @change="update({direction: ($event.target as HTMLSelectElement).value as ActivityFilter['direction'] || undefined})">
      <option value="">{{ $t('Les deux sens') }}</option><option value="ab">A → B</option><option value="ba">B → A</option>
    </select>
    <select :aria-label="$t('Type de preuve')" :value="filter.eventKind ?? ''"
      @change="update({eventKind: ($event.target as HTMLSelectElement).value as Kind || undefined})">
      <option value="">{{ $t('Tous les événements') }}</option>
      <option v-for="k in kinds.filter(k => detail?.kinds[k] || k === filter.eventKind)" :key="k" :value="k">{{ relationLabel(k) }}</option>
    </select>
    <input v-if="detail && detail.assets.length > assetLimit" v-model="assetTerm" type="search"
      :placeholder="$t('Rechercher un actif')" :aria-label="$t('Rechercher un actif')" />
    <select v-if="detail?.assets.length || filter.asset" :aria-label="$t('Actif des preuves')" :value="filter.asset ? assetKey(filter.asset) : ''"
      @change="update({asset: detail?.assets.find(a => assetKey(a) === ($event.target as HTMLSelectElement).value)})">
      <option value="">{{ $t('Tous les actifs') }}</option>
      <option v-for="a in assetChoices" :key="assetKey(a)" :value="assetKey(a)">
        {{ a.symbol }}{{ a.tokenId === undefined ? '' : ' #' + a.tokenId }} · {{ short(a.id) }}
      </option>
    </select>
    <input v-model="term" type="search" maxlength="256" :placeholder="$t('Transaction…')" :aria-label="$t('Rechercher une transaction')" />
  </div>
  <div class="pair-row">
    <h3>{{ $t('Preuves des événements') }} <span v-if="data">· {{ number(data.total) }}</span></h3>
    <button v-if="filtered || term || assetTerm" class="pair-link" type="button" @click="term=''; assetTerm=''; emit('filter',{})">{{ $t('Réinitialiser') }}</button>
  </div>
  <template v-if="data">
    <div v-if="histogram?.from && histogram.from !== histogram.to" class="pair-history">
      <div class="pair-bins" :aria-label="$t('Chronologie des échanges')" role="group">
        <button v-for="(n,i) in histogram.bins" :key="i" type="button" :disabled="!n"
          :tabindex="(filter.bin ?? enabledBins[0]) === i ? 0 : -1" @keydown="navigate($event,i)"
          :aria-pressed="filter.bin === i" :title="range(i) + ' · ' + number(n)"
          :aria-label="range(i) + ' · ' + number(n)" @click="update({bin:filter.bin === i ? undefined : i})">
          <i :style="{height: n ? Math.max(8, n * 100 / peak) + '%' : '1px'}"/>
        </button>
      </div>
      <small v-if="filter.bin !== undefined">{{ range(filter.bin) }}</small>
      <small v-else><When :at="histogram.from" /><When v-if="histogram.to !== histogram.from" :at="histogram.to" /></small>
    </div>
    <p v-if="!data.total" class="pair-info">{{ $t('Aucune preuve ne correspond à ces critères.') }}</p>
    <div v-else class="flow-proofs">
      <section v-for="items in transactions" :key="items[0].event.id" class="pair-transaction">
        <header><When v-if="items[0].at" :at="items[0].at" /><span v-else>{{ $t('Sans date') }}</span>
          <code :title="items[0].event.proof.tx">{{ short(items[0].event.proof.tx) }}</code></header>
        <PairProof v-for="item in items" :key="item.event.id" :event="item.event"
          :direction="detail && detail.pair.a === detail.pair.b ? $t('Interne') : item.direction === 'ab' ? 'A → B' : 'B → A'"
          :compact="items[0].at === item.at" :at="item.at" @open="emit('evidence',$event)" />
      </section>
    </div>
    <Pagination compact :offset="offset" :size="pairPageSize" :total="data.total" :on-change="n => emit('page',n)" />
  </template>
</template>

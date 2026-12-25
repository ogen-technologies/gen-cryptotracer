<script setup lang="ts">
import { computed } from 'vue';
import type { ActivityFilter, PairDetail } from '../../../../packages/core/flows.ts';
import { kinds, statusNames } from '../../../../packages/core/model.ts';
import { number } from '../api.ts';
import When from '../inspection/When.vue';
import { directionCounts, relationLabel } from './pair-view.ts';
import PairAmounts from './PairAmounts.vue';
import PairBitcoin from './PairBitcoin.vue';

const { d } = defineProps<{
  d: PairDetail; kind: string; assetOffset: number; revision?: number; locked: boolean;
}>();
const emit = defineEmits<{
  inspect: [filter: ActivityFilter]; transfers: []; assets: [offset: number]; common: [];
}>();
const internal = computed(() => d.pair.a === d.pair.b);
const directionRows = computed(() => [
  { id: 'ab', text: 'A → B', count: d.pair.ab, transactions: d.pair.transactionsAB },
  { id: 'ba', text: 'B → A', count: d.pair.ba, transactions: d.pair.transactionsBA },
] as const);
</script>
<template>
  <div v-if="d.pair.events || !d.bitcoin?.shared" class="flow-stats">
    <span><b>{{ number(d.pair.transactions) }}</b> {{ $t('Transactions distinctes') }}</span>
    <span><b>{{ number(d.pair.events) }}</b> {{ $t('Événements') }}</span>
  </div>
  <p v-if="internal" class="pair-info">
    {{ $t(d.pair.a.startsWith('group:') ? 'Échanges internes entre les membres encore regroupés.' : 'Événements vers ce même point.') }}
  </p>
  <template v-else-if="d.pair.events">
    <div class="flow-directions">
      <button v-for="side in directionRows" :key="side.id" :class="'pair-' + side.id" type="button" :disabled="!side.count"
        @click="emit('inspect',{ direction: side.id })">
        <b>{{ side.text }}</b><span>{{ directionCounts(side.transactions, side.count) }}</span>
      </button>
    </div>
    <div class="direction-track" aria-hidden="true"><i :style="{ width: d.pair.ab / d.pair.events * 100 + '%' }" /></div>
  </template>
  <div v-else-if="!d.bitcoin?.shared" class="pair-info">
    <p>{{ $t('Aucun échange direct dans cette sélection.') }}</p>
    <button class="pair-link" type="button" @click="emit('common')">{{ $t('Rechercher des contreparties communes') }}</button>
  </div>
  <div v-if="d.pair.events" class="pair-kinds">
    <template v-for="k in kinds" :key="k">
      <button v-if="d.kinds[k]" type="button" @click="emit('inspect',{ eventKind:k })">
        {{ relationLabel(k) }} <b>{{ number(d.kinds[k]) }}</b>
      </button>
    </template>
  </div>
  <PairAmounts v-if="!d.bitcoin?.shared || d.pair.events" :detail="d" :kind="kind" :locked="locked" :offset="assetOffset"
    @inspect="emit('inspect',$event)" @page="emit('assets',$event)" @transfers="emit('transfers')" />
  <PairBitcoin v-if="d.bitcoin?.shared" :btc="d.bitcoin" :a="d.pair.a" @activity="emit('inspect',{})" />
  <div v-if="d.first" class="pair-dates">
    <span>{{ $t('Première activité') }} <When :at="d.first" /></span>
    <span v-if="d.first !== d.last">{{ $t('Dernière activité') }} <When :at="d.last" /></span>
  </div>
  <details class="pair-coverage">
    <summary>{{ $t('Couverture de la comparaison') }}</summary>
    <p class="flow-coverage">
      {{ $t(statusNames[d.coverage.status]) }} ·
      <When v-if="d.coverage.after !== null" :at="d.coverage.after" />
      <template v-else>{{ $t('Début du dossier') }}</template>
      —
      <When v-if="d.coverage.before !== null" :at="d.coverage.before" />
      <template v-else>{{ $t('blocs de référence') }}</template>
      {{ d.coverage.gaps > 0 ? ' · ' + number(d.coverage.gaps) + $t(' lacune(s)') : '' }}
    </p>
    <small v-if="revision !== undefined && d.revision !== revision">
      {{ $t('Révision de la fiche') }} {{ number(d.revision) }} {{ $t('· révision de la carte') }} {{ number(revision) }}
    </small>
    <small v-if="Object.keys(d.coverage.anchors).length > 0">
      {{ $t('Blocs de référence ·') }}
      {{
        Object.entries(d.coverage.anchors)
          .map(([k, v]) => k.toUpperCase() + ' ' + number(v!.height))
          .join(' · ')
      }}
    </small>
  </details>
</template>

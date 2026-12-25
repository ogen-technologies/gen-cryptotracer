<script setup lang="ts">
import type { BitcoinPair } from '../../../../packages/core/flows.ts';
import { nativeAsset, short } from '../../../../packages/core/model.ts';
import { displayAmount } from '../locales/format.ts';
import { number } from '../api.ts';
import Pagination from '../ui/Pagination.vue';
import { pairPageSize as size } from './use-pair.ts';

defineProps<{ btc: BitcoinPair; a: string; btcOffset?: number; onEvidence?: (id: string) => void }>();
const emit = defineEmits<{ page: [offset: number]; activity: [] }>();
</script>
<template>
  <section v-if="btc && btc.shared > 0" class="pair-bitcoin" tabindex="-1">
    <h3>{{ $t('Transactions Bitcoin communes') }}</h3>
    <p>
      {{ number(btc.shared) }} {{ $t(btc.shared === 1 ? 'transaction' : 'transactions') }} · {{ number(btc.ambiguous) }} {{ $t('avec montant non attribuable.') }}
    </p>
    <p>
      {{ $t('Sorties attribuables à une source unique · A → B') }}
      {{ displayAmount(btc.ab, nativeAsset('btc')) }} · B → A
      {{ displayAmount(btc.ba, nativeAsset('btc')) }}
    </p>
    <button v-if="btcOffset === undefined" type="button" class="pair-link" @click="emit('activity')">{{ $t('Voir les entrées et sorties') }}</button>
    <details v-for="p in btcOffset === undefined ? [] : btc.proofs" :key="p.tx" class="btc-receipt">
      <summary>
        <code>{{ short(p.tx) }}</code>
        ·
        {{ p.attributed ? $t('Source unique vérifiée') : $t('Montant non attribuable') }}
      </summary>
      <small v-if="p.sourceInputs !== null">
        {{ p.sourceInputs }} {{ $t('entrée(s) vérifiée(s) dans le reçu.') }}
      </small>
      <div v-for="l in p.legs" :key="l.id" class="flow-btc">
        <button @click="onEvidence?.(l.id)">
          {{ l.input ? $t('Entrée') : $t('Sortie') }} · {{ l.point === a ? 'A' : 'B' }} ·
          {{
            l.amount === null ? $t('Montant inconnu') : displayAmount(l.amount, nativeAsset('btc'))
          }}
        </button>
        <small v-if="l.included">{{ $t('Incluse dans le total') }}</small>
      </div>
    </details>
    <Pagination v-if="btcOffset !== undefined"
      :compact="true"
      :offset="btcOffset"
      :size="size"
      :total="btc.shared"
      :onChange="(btcOffset) => emit('page', btcOffset)"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue';
import { type ActivityFilter, type PairDetail } from '../../../../packages/core/flows.ts';
import { number } from '../api.ts';
import Pagination from '../ui/Pagination.vue';
import { translate } from '../locales/messages.ts';
import { assetLabel, amount, observed, relationLabel } from './pair-view.ts';
const { detail, kind, locked, offset } = defineProps<{
  detail: PairDetail;
  offset: number;
  kind: string;
  locked: boolean;
}>();

const emit = defineEmits<{ inspect: [filter: ActivityFilter]; transfers: []; page: [offset: number] }>();
const size = 4;
const start = computed(() => offset < detail.pair.volumes.length ? offset : 0);
const internal = computed(() => detail.pair.a === detail.pair.b);
const heading = useId();
const filtered = computed(() => !!kind && kind !== 'transfer');
const volumes = computed(() =>
  detail.pair.volumes.slice(start.value, start.value + size).map((v) => {
    const asset = detail.assets[v.asset];
    const received = (side: 'AB' | 'BA') => {
      const missing = (side === 'AB' ? v.unknownCreditAB : v.unknownCreditBA) ?? 0;
      const hits = side === 'AB' ? v.abKnown + v.abUnknown : v.baKnown + v.baUnknown;
      return observed(
        (side === 'AB' ? v.receivedAB : v.receivedBA) ?? (side === 'AB' ? v.ab : v.ba),
        asset,
        hits - missing,
        missing,
      );
    };
    const retained = (side: 'AB' | 'BA') => {
      const fees = (side === 'AB' ? v.feesAB : v.feesBA) ?? '0';
      const incomplete =
        side === 'AB' ? v.abUnknown || v.unknownCreditAB : v.baUnknown || v.unknownCreditBA;
      if (incomplete && fees === '0') return translate('Indéterminée');
      return (incomplete ? '≥ ' : '') + amount(fees, asset);
    };
    const netA = v.abUnknown || v.unknownCreditBA ? translate('Indéterminé')
      : amount(String(BigInt(v.receivedBA ?? v.ba) - BigInt(v.ab)), asset);
    const netB = v.baUnknown || v.unknownCreditAB ? translate('Indéterminé')
      : amount(String(BigInt(v.receivedAB ?? v.ab) - BigInt(v.ba)), asset);
    const sides = [
      { id: 'ab', label: 'A → B', count: v.abKnown + v.abUnknown, value: observed(v.ab,asset,v.abKnown,v.abUnknown) },
      { id: 'ba', label: 'B → A', count: v.baKnown + v.baUnknown, value: observed(v.ba,asset,v.baKnown,v.baUnknown) },
    ] as const;
    return { v, asset, received, retained, netA, netB, sides };
  }),
);
</script>

<template>
  <section class="pair-amounts" :aria-label="$t('Montants transférés')">
    <h3 :id="heading">{{ $t(volumes.length ? 'Montants transférés par actif' : 'Montants transférés') }}</h3>
    <table v-if="volumes.length" class="pair-ledger" :aria-labelledby="heading">
      <thead class="visually-hidden"><tr>
        <th>{{ $t('Actif') }}</th><th>{{ $t('Volume brut') }}</th>
        <th v-if="!internal">A → B</th><th v-if="!internal">B → A</th>
        <th>{{ $t('Détails') }}</th>
      </tr></thead>
      <tbody>
        <tr v-for="{ v, asset, received, retained, netA, netB, sides } in volumes" :key="v.asset">
          <th :title="assetLabel(asset)" scope="row">
            <button type="button" class="pair-link" @click="emit('inspect',{ asset, eventKind:'transfer' })">
              {{ asset.symbol }}{{ asset.tokenId === undefined ? '' : ' #' + asset.tokenId }}
            </button>
          </th>
          <td class="pair-gross">
            <small>{{ $t(internal ? 'Volume interne' : 'Volume brut') }}</small>
            <strong>{{ observed(String(BigInt(v.ab) + BigInt(v.ba)), asset, v.abKnown + v.baKnown, v.abUnknown + v.baUnknown) }}</strong>
          </td>
          <template v-if="!internal">
            <td v-for="side in sides" :key="side.id" :class="'pair-' + side.id">
              <small>{{ side.label }}</small>
              <button type="button" :disabled="!side.count"
                @click="emit('inspect',{ asset, eventKind:'transfer', direction:side.id })">{{ side.value }}</button>
            </td>
          </template>
          <td class="pair-accounting">
            <p v-if="!internal"><span>{{ $t('Net A') }} <b>{{ netA }}</b></span><span>{{ $t('Net B') }} <b>{{ netB }}</b></span></p>
            <details>
              <summary>{{ $t('Crédits et retenues') }}</summary>
              <code>{{ asset.id }}</code>
              <div v-for="side in (internal ? ['AB'] as const : ['AB','BA'] as const)" :key="side">
                {{ internal ? '' : side === 'AB' ? 'A → B' : 'B → A' }}
                {{ $t('Crédit') }} {{ received(side) }} {{ $t('· retenue') }} {{ retained(side) }}
              </div>
            </details>
          </td>
        </tr>
      </tbody>
    </table>
    <template v-else>
      <template v-if="filtered">
        <p>{{ $t('Le filtre «') }} {{ $t(relationLabel(kind)) }} {{ $t('» exclut les transferts de cette sélection.') }}</p>
        <button type="button" class="pair-show-transfers" :disabled="locked" @click="emit('transfers')">
          {{ $t('Filtrer la carte sur les transferts') }}
        </button>
      </template>
      <template v-else>
        <p v-if="detail.bitcoin?.shared">
          {{ $t('Les montants des transactions Bitcoin communes figurent dans la section ci-dessous.') }}
        </p>
        <template v-else>
          <p v-if="detail.kinds.transfer">
            {{ $t('Transfert enregistré avec un actif ou une quantité inconnue.') }}
          </p>
          <p v-else>{{ $t('Aucun transfert entre ces points avec les filtres actuels.') }}</p>
        </template>
      </template>
    </template>
    <Pagination compact :offset="start" :size="size" :total="detail.pair.volumes.length" :on-change="n => emit('page',n)" />
    <p v-if="detail.pair.missing > 0 && detail.pair.volumes.length > 0">
      {{ number(detail.pair.missing) }} {{ $t('transfert(s) avec montant ou actif inconnu. Les sommes couvrent les montants documentés.') }}
    </p>
    <small v-if="detail.assets.some((asset) => asset.decimals === null)">
      {{ $t('Unités brutes · nombre de décimales du jeton inconnu dans le dossier.') }}
    </small>
  </section>
</template>

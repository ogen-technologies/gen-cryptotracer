<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import {
  allChains,
  chains,
  short,
  vertex,
  type Asset,
  type Chain,
  type Relation,
  type Vertex,
} from '../../../../packages/core/model.ts';
import {
  creditedAmount,
  principalUnits,
  principalInput,
} from '../../../../packages/core/simulation.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { query } from '../api.ts';
import { formatTime } from '../inspection/identity.ts';
import { displayAmount } from '../locales/format.ts';

const props = defineProps<{ path: string; initial: Vertex; selected?: string }>();
const emit = defineEmits<{ choose: [event: Relation, amount: string]; reset: [] }>();
const { useLoad } = useAtlasServices();
const account = shallowRef(props.initial.type === 'transaction' ? '' : props.initial.value);
const network = shallowRef<Chain>(props.initial.chain),
  side = shallowRef<'sent' | 'received'>('sent');
const node = shallowRef(account.value ? props.initial.id : '');
const assetRevision = shallowRef(0),
  matchRevision = shallowRef(0);
const assets = useLoad<{ assets: Asset[] }>(
  () =>
    node.value
      ? query(props.path + '/seeds', { view: 'assets', node: node.value, side: side.value })
      : null,
  () => assetRevision.value,
);
const assetId = shallowRef(''),
  amount = shallowRef('');
const asset = computed(
  () =>
    assets.data?.assets.find((a) => a.id === assetId.value) ??
    assets.data?.assets.find((a) => a.id.endsWith(':native')) ??
    assets.data?.assets[0],
);
const units = computed(() => asset.value && principalUnits(amount.value, asset.value.decimals));
const applied = shallowRef<{ node: string; asset: string; side: string; minimum?: string }>();
type Cursor = { before: number; cursor: string; tier?: number };
const cursor = shallowRef<Cursor>();
const matches = useLoad<{ items: Relation[]; next: Cursor | null }>(
  () =>
    applied.value ? query(props.path + '/seeds', { ...applied.value, ...cursor.value }) : null,
  () => matchRevision.value,
);
function loadAssets() {
  node.value = vertex(network.value, account.value.trim()).id;
  assetRevision.value++;
  reset();
}
function reset() {
  applied.value = undefined;
  cursor.value = undefined;
  emit('reset');
}
watch(
  [account, network],
  () => {
    node.value = '';
    assetId.value = '';
    reset();
  },
  { flush: 'sync' },
);
watch([side, assetId, amount], reset, { flush: 'sync' });
function search() {
  if (!node.value || !asset.value || (amount.value.trim() && (!units.value || units.value === '0')))
    return;
  cursor.value = undefined;
  applied.value = {
    node: node.value,
    asset: asset.value.id,
    side: side.value,
    minimum: units.value,
  };
  matchRevision.value++;
  emit('reset');
}
</script>
<template>
  <div class="sim-address">
    <form class="sim-address-fields" @submit.prevent="loadAssets">
      <label
        >{{ $t('Adresse du dossier')
        }}<input v-model="account" required maxlength="380" spellcheck="false" autocomplete="off"
      /></label>
      <label
        >{{ $t('Réseau')
        }}<select v-model="network">
          <option v-for="c in allChains" :key="c" :value="c">{{ chains[c].name }}</option>
        </select></label
      >
      <button class="secondary small-button" :disabled="!account.trim()">
        {{ $t('Charger les actifs') }}
      </button>
    </form>
    <template v-if="node">
      <label
        >{{ $t('Mouvements de cette adresse')
        }}<select v-model="side">
          <option value="sent">{{ $t('Transferts envoyés') }}</option>
          <option value="received">{{ $t('Transferts reçus') }}</option>
        </select></label
      >
      <p v-if="assets.error" role="alert">{{ $message(assets.error) }}</p>
      <p v-else-if="!assets.data" role="status">{{ $t('Chargement des transferts…') }}</p>
      <p v-else-if="!asset" role="status">{{ $t('Aucun mouvement correspondant.') }}</p>
      <form v-else class="sim-address-fields" @submit.prevent="search">
        <label
          >{{ $t('Actif du transfert')
          }}<select
            :value="asset.id"
            @change="assetId = ($event.target as HTMLSelectElement).value"
          >
            <option v-for="a in assets.data.assets" :key="a.id" :value="a.id">
              {{ a.symbol }} · {{ a.id }}
            </option>
          </select></label
        >
        <label
          >{{ $t('Montant recherché')
          }}<input
            v-model="amount"
            inputmode="decimal"
            :placeholder="$t('Tous les montants')"
            :aria-invalid="!!amount.trim() && (!units || units === '0')"
        /></label>
        <button
          class="secondary small-button"
          :disabled="!!amount.trim() && (!units || units === '0')"
        >
          {{ $t('Trouver les transferts') }}
        </button>
      </form>
    </template>
    <template v-if="applied">
      <p v-if="matches.error" role="alert">{{ $message(matches.error) }}</p>
      <p v-else-if="!matches.data" role="status">{{ $t('Chargement des transferts…') }}</p>
      <p v-else-if="!matches.data.items.length">{{ $t('Aucun mouvement correspondant.') }}</p>
      <button
        v-for="e in matches.data?.items"
        :key="e.id"
        class="sim-lookup-leg"
        :aria-pressed="selected === e.id"
        @click="
          emit(
            'choose',
            e,
            applied.minimum ? principalInput(applied.minimum, e.asset!.decimals) : '',
          )
        "
      >
        <span
          >{{ short(e.from.value) }} → {{ short(e.to.value) }} ·
          {{ formatTime.format(e.proof.time) }} UTC
          <small>{{ short(e.proof.tx) }} / {{ e.proof.position }}</small></span
        >
        <strong
          >{{ displayAmount(creditedAmount(e), e.asset) }}
          <small v-if="applied.minimum">{{
            $t(
              BigInt(creditedAmount(e)!) === BigInt(applied.minimum)
                ? 'Montant exact'
                : 'Attribution partielle',
            )
          }}</small></strong
        >
      </button>
      <div class="sim-actions">
        <button v-if="cursor" class="sim-proof-link" @click="cursor = undefined">
          {{ $t('Première page') }}
        </button>
        <button
          v-if="matches.data?.next"
          class="sim-proof-link"
          @click="cursor = matches.data.next"
        >
          {{ $t('Suivants') }}
        </button>
      </div>
    </template>
  </div>
</template>

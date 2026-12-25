<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import {
  allChains,
  chains,
  short,
  type Chain,
  type Asset,
  type Relation,
} from '../../../../packages/core/model.ts';
import { resolveInput } from '../../../../packages/core/input.ts';
import { creditedAmount } from '../../../../packages/core/simulation.ts';
import { displayAmount } from '../locales/format.ts';
import { useAtlasServices } from '../providers/composables.ts';
const props = defineProps<{ path: string; chain: Chain }>();
const emit = defineEmits<{ choose: [e: Relation] }>();
const { call } = useAtlasServices(),
  hash = shallowRef(''),
  network = shallowRef(props.chain);
const result = shallowRef<{
    items: Relation[];
    partial?: boolean;
    fee?: { asset: Asset; amount: string };
  }>(),
  error = shallowRef(''),
  busy = shallowRef(false);
const matches = computed(() =>
  resolveInput(hash.value)
    .filter((x) => x.node.type === 'transaction')
    .map((x) => x.node.chain),
);
const filter = shallowRef(''),
  offset = shallowRef(0);
const movements = computed(() => {
  const term = filter.value.trim().toLowerCase();
  return (result.value?.items ?? []).filter(
    (e) =>
      !term ||
      [e.asset?.id, e.asset?.symbol, e.from.value, e.to.value, e.proof.position].some((value) =>
        value?.toLowerCase().includes(term),
      ),
  );
});
watch(filter, () => (offset.value = 0));
let controller: AbortController | undefined;
watch(
  [hash, network],
  () => {
    controller?.abort();
    busy.value = false;
    result.value = undefined;
    error.value = '';
    filter.value = '';
    offset.value = 0;
  },
  { flush: 'sync' },
);
watch(matches, (items) => {
  if (items.length && !items.includes(network.value)) network.value = items[0];
});
onBeforeUnmount(() => controller?.abort());
async function lookup() {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  busy.value = true;
  error.value = '';
  result.value = undefined;
  try {
    const response = await call<NonNullable<typeof result.value>>(
      props.path + '/lookup',
      'POST',
      { chain: network.value, tx: hash.value.trim() },
      request.signal,
    );
    if (!request.signal.aborted) result.value = response;
  } catch (e) {
    if (!request.signal.aborted) error.value = (e as Error).message;
  } finally {
    if (controller === request) busy.value = false;
  }
}
</script>
<template>
  <details class="sim-lookup">
    <summary>{{ $t('Partir d’une transaction connue') }}</summary>
    <form @submit.prevent="lookup">
      <label
        >{{ $t('Identifiant de transaction')
        }}<input v-model="hash" type="text" spellcheck="false" autocomplete="off" maxlength="150"
      /></label>
      <label
        >{{ $t('Réseau de la transaction')
        }}<select v-model="network">
          <option v-for="c in matches.length ? matches : allChains" :key="c" :value="c">
            {{ chains[c].name }}
          </option>
        </select></label
      >
      <button class="secondary small-button" :disabled="busy || !matches.includes(network)">
        {{ busy ? $t('Lecture du reçu…') : $t('Lire le reçu') }}
      </button>
    </form>
    <p v-if="hash && !matches.length">
      {{ $t('Saisissez le hash complet ou la signature Solana.') }}
    </p>
    <p v-if="error" role="alert">{{ $message(error) }}</p>
    <div v-if="result" aria-live="polite">
      <p v-if="result.partial">
        {{ $t('Reçu incomplet. Seuls les mouvements déjà documentés sont affichés.') }}
      </p>
      <p v-if="result.fee">
        {{ $t('Frais documentés hors principal') }} ·
        {{ displayAmount(result.fee.amount, result.fee.asset) }}
      </p>
      <p v-if="!result.items.length">
        {{ $t('Aucun mouvement fongible admissible dans ce reçu.') }}
      </p>
      <label v-if="result.items.length > 8"
        >{{ $t('Filtrer par actif, adresse ou position') }}<input v-model="filter" type="search"
      /></label>
      <button
        v-for="e in movements.slice(offset, offset + 20)"
        :key="e.id"
        class="sim-lookup-leg"
        type="button"
        @click="emit('choose', e)"
      >
        <span :title="e.from.value + ' → ' + e.to.value"
          >{{ e.proof.position }} · {{ short(e.from.value) }} → {{ short(e.to.value) }}</span
        >
        <strong :title="e.asset?.id"
          >{{ displayAmount(creditedAmount(e), e.asset)
          }}<small v-if="e.asset && !e.asset.id.endsWith(':native')">
            · {{ short(e.asset.id.split(':')[1]) }}</small
          ></strong
        >
      </button>
      <p v-if="filter && !movements.length">{{ $t('Aucun mouvement correspondant.') }}</p>
      <div v-if="movements.length > 20" class="sim-actions">
        <button :disabled="offset === 0" class="sim-proof-link" @click="offset -= 20">
          {{ $t('Précédents') }}</button
        ><span
          >{{ offset + 1 }}–{{ Math.min(offset + 20, movements.length) }} /
          {{ movements.length }}</span
        ><button
          :disabled="offset + 20 >= movements.length"
          class="sim-proof-link"
          @click="offset += 20"
        >
          {{ $t('Suivants') }}
        </button>
      </div>
    </div>
  </details>
</template>

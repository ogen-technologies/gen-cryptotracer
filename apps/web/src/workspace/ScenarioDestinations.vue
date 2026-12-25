<script setup lang="ts">
import { displayAmount } from '../locales/format.ts';
import { computed, shallowRef } from 'vue';
import {
  allChains,
  chains,
  short,
  vertex,
  type Chain,
  type Relation,
} from '../../../../packages/core/model.ts';
import type { SimulationOverview } from '../../../../packages/core/simulation.ts';
const props = defineProps<{
  page: SimulationOverview;
  seed?: Relation;
  rootChain: Chain;
  archive: boolean;
  offset: number;
  busy: boolean;
}>();
const emit = defineEmits<{
  witness: [node: string, bound: string];
  paginate: [offset: number];
  target: [node: string, amount: string];
}>();
const address = shallowRef(''),
  chain = shallowRef<Chain | ''>(''),
  amount = shallowRef('');
const open = shallowRef(false),
  error = shallowRef('');
const backward = computed(() => props.page.simulation.direction === 'backward');
const destinationChain = computed(() => chain.value || props.seed?.proof.chain || props.rootChain);

function verify() {
  error.value = '';
  if (!props.seed?.asset) {
    error.value = 'La preuve du transfert doit être disponible.';
    return;
  }
  const value = address.value.trim();
  if (!value) {
    error.value = 'Indiquez une adresse.';
    return;
  }
  const digits = amount.value.trim().replace(',', '.');
  const decimals = props.seed.asset.decimals ?? 0;
  const [whole, fraction = ''] = digits.split('.');
  if (!/^\d+(\.\d+)?$/.test(digits) || fraction.length > decimals) {
    error.value = 'Indiquez un montant positif ou nul avec au maximum ' + decimals + ' décimales.';
    return;
  }
  const id = /^(btc|eth|etc|bsc|sol|tron):(account|tx):/.test(value)
    ? value
    : vertex(destinationChain.value, value).id;
  emit('target', id, String(BigInt(whole + fraction.padEnd(decimals, '0'))));
}
</script>
<template>
  <div class="sim-destinations">
    <section>
      <h3>
        {{
          backward
            ? $t('Contributions possibles par source')
            : $t('Montants possibles par destination')
        }}
      </h3>
      <p>
        {{
          page.simulation.status === 'complete'
            ? $t('Bornes obtenues dans les reconstitutions complètes.')
            : $t('Bornes provisoires des reconstitutions complètes déjà trouvées.')
        }}
        {{ $t('Chaque extrême peut provenir d’une hypothèse différente.') }}
      </p>
      <div class="sim-ranges">
        <div v-for="r in page.ranges" :key="r.node.id" class="sim-range">
          <span :title="r.node.value"
            ><strong>{{ r.node.label || short(r.node.value) }}</strong
            ><small>{{ chains[r.node.chain].name }}</small></span
          >
          <div class="sim-actions">
            <button type="button" class="sim-proof-link" @click="emit('witness', r.node.id, 'min')">
              {{ $t('Minimum') }} · {{ displayAmount(r.min, r.unit) }}
            </button>
            <button type="button" class="sim-proof-link" @click="emit('witness', r.node.id, 'max')">
              {{ $t('Maximum') }} · {{ displayAmount(r.max, r.unit) }}
            </button>
            <button
              v-if="!archive"
              class="sim-proof-link"
              @click="
                address = r.node.value;
                chain = r.node.chain;
                open = true;
                error = '';
              "
            >
              {{ $t('Vérifier un montant') }}
            </button>
          </div>
        </div>
      </div>
      <p v-if="!page.ranges.length">
        {{
          backward
            ? $t('Aucune reconstitution complète pour borner les contributions.')
            : $t('Aucune destination entièrement reconstituée à ce stade.')
        }}
      </p>
      <div v-if="offset || page.moreRanges" class="sim-actions">
        <button v-if="offset" class="secondary small-button" @click="emit('paginate', offset - 25)">
          {{ $t('Adresses précédentes') }}
        </button>
        <button
          v-if="page.moreRanges"
          class="secondary small-button"
          @click="emit('paginate', offset + 25)"
        >
          {{ $t('Adresses suivantes') }}
        </button>
      </div>
    </section>
    <section v-if="!archive" class="sim-target-box">
      <button class="sim-disclosure" :aria-expanded="open" @click="open = !open">
        {{
          backward
            ? $t('Vérifier une contribution exacte')
            : $t('Vérifier un montant à une adresse')
        }}
      </button>
      <p>
        {{
          $t(
            'Rechercher une répartition qui attribue un montant précis à cette adresse sur la même version des preuves.',
          )
        }}
      </p>
      <form v-if="open" class="sim-target" @submit.prevent="verify">
        <label
          >{{ $t('Réseau de l’adresse') }}
          <select
            :value="destinationChain"
            @change="chain = ($event.target as HTMLSelectElement).value as Chain"
          >
            <option v-for="c in allChains" :key="c" :value="c">{{ chains[c].name }}</option>
          </select>
        </label>
        <label
          >{{ backward ? $t('Adresse source') : $t('Adresse finale') }}
          <input v-model="address" required spellcheck="false" autocomplete="off"
        /></label>
        <label
          >{{ $t('Montant en') }}
          {{
            seed?.asset?.decimals === null
              ? $t('unités brutes')
              : seed?.asset?.symbol || $t('unités de départ')
          }}
          <input v-model="amount" required inputmode="decimal" />
        </label>
        <p v-if="error" class="sim-notice" role="alert">{{ $message(error) }}</p>
        <button class="secondary small-button" :disabled="busy || !seed">
          {{ $t('Vérifier') }}
        </button>
      </form>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { compareScenarios } from '../../../../packages/core/scenario-comparison.ts';
import type { Scenario } from '../../../../packages/core/simulation.ts';
import { displayAmount } from '../locales/format.ts';
import { short } from '../../../../packages/core/model.ts';
const props = defineProps<{ a: Scenario; b: Scenario }>();
const emit = defineEmits<{ proof: [event: string]; clear: [] }>();
const commonOpen = shallowRef(false),
  commonLimit = shallowRef(30);
watch(
  () => props.b.id,
  () => (commonLimit.value = 30),
);
const diff = computed(() => compareScenarios(props.a, props.b));
</script>
<template>
  <section class="sim-comparison" aria-live="polite">
    <div class="sim-section-head">
      <h4>{{ $t('Comparaison des hypothèses') }}</h4>
      <button class="sim-proof-link" @click="emit('clear')">{{ $t('Désépingler A') }}</button>
    </div>
    <p v-if="a.id === b.id">
      {{ $t('A est épinglée. Ouvrez une autre hypothèse de cette lecture pour la comparer.') }}
    </p>
    <template v-else>
      <p>
        {{ diff.common.length }}
        {{
          $t(
            diff.common.length === 1
              ? 'mouvement commun avec la même attribution'
              : 'mouvements communs avec la même attribution',
          )
        }}
      </p>
      <div class="sim-divergence" v-if="diff.first.length">
        <h4>{{ $t('Première divergence') }}</h4>
        <button
          v-for="v in diff.first"
          :key="v.side"
          class="sim-proof-link"
          :title="v.step.event"
          @click="emit('proof', v.step.proofs[0])"
        >
          {{ v.side }} · {{ short(v.step.at?.tx ?? v.step.event) }} / {{ v.step.at?.position }} ·
          {{ displayAmount(v.step.attributed, v.step.asset) }}
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>{{ $t('Compte') }}</th>
            <th>A</th>
            <th>B</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="h in diff.holdings" :key="h.node.id">
            <th :title="h.node.value">{{ h.node.label || short(h.node.value) }}</th>
            <td>{{ displayAmount(h.a, a.unit) }}</td>
            <td>{{ displayAmount(h.b, b.unit) }}</td>
          </tr>
          <tr v-for="k in ['fees', 'local', 'unresolved'] as const" :key="k">
            <th>
              {{
                $t(
                  { fees: 'Frais attribués', local: 'Reliquat justifié', unresolved: 'Inexpliqué' }[
                    k
                  ],
                )
              }}
            </th>
            <td>{{ displayAmount(a[k], a.unit) }}</td>
            <td>{{ displayAmount(b[k], b.unit) }}</td>
          </tr>
        </tbody>
      </table>
      <details
        v-if="diff.common.length"
        @toggle="commonOpen = ($event.currentTarget as HTMLDetailsElement).open"
      >
        <summary>{{ $t('Preuves communes') }}</summary>
        <button
          class="sim-proof-link"
          v-for="s in commonOpen ? diff.common.slice(0, commonLimit) : []"
          :key="s.event"
          @click="emit('proof', s.proofs[0])"
        >
          {{ short(s.at?.tx ?? s.event) }} / {{ s.at?.position }}</button
        ><button
          v-if="commonOpen && diff.common.length > commonLimit"
          class="sim-proof-link"
          @click="commonLimit += 30"
        >
          {{ $t('Afficher davantage') }}
        </button>
      </details>
    </template>
  </section>
</template>

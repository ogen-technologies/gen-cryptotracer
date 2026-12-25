<script setup lang="ts">
import { computed, nextTick, shallowRef } from 'vue';
import { chains, short } from '../../../../packages/core/model.ts';
import type { PassageView } from '../inspection/use-selection.ts';
import { displayAmount } from '../locales/format.ts';
import When from '../inspection/When.vue';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';

const { view, limit } = defineProps<{ view: PassageView; limit: number }>();
const emit = defineEmits<{ more: []; proof: [id: string, archive: string] }>();
const steps = computed(() => view.steps.slice(0, limit).map(({ step, order }) => ({
  step, order, side: step.from.id === step.to.id ? 'self' : step.from.id === view.id ? 'out' : 'in',
} as const)));
const list = shallowRef<HTMLOListElement | null>(null);
async function more() {
  const first = steps.value.length;
  emit('more');
  await nextTick();
  list.value?.children[first]?.querySelector<HTMLElement>('h4')?.focus();
}
</script>
<template>
  <section class="passage-record" :aria-label="$t('Passages sur cette adresse')">
    <div class="record-intro">
      <small>{{ chains[view.address.chain].name }} · {{ $t('Scénario archivé') }}</small>
      <h3>{{ view.address.label || short(view.address.value) }}</h3>
      <code>{{ view.address.value }}</code>
    </div>
    <p class="passage-count">{{ number(view.steps.length) }} {{ $t(view.steps.length === 1 ? 'passage' : 'passages') }}</p>
    <ol ref="list" class="sim-passages">
      <li v-for="{ step, order, side } in steps" :key="order" :value="order">
        <div class="section-title">
          <h4 tabindex="-1">{{ $t('Étape') }} {{ order }}</h4>
          <span :class="['side-label', side]">{{ $t(({ self: 'Interne', out: 'Sortant', in: 'Entrant' })[side]) }}</span>
        </div>
        <div class="passage-route">
          <span :title="step.from.value">{{ step.from.label || short(step.from.value) }}</span> →
          <span :title="step.to.value">{{ step.to.label || short(step.to.value) }}</span>
        </div>
        <dl class="record-amounts">
          <div>
            <dt>{{ $t('Observé') }}</dt>
            <dd>{{ displayAmount(step.observed, step.asset) }}</dd>
          </div>
          <div>
            <dt>{{ $t('Attribué') }}</dt>
            <dd>{{ displayAmount(step.attributed, step.asset) }}</dd>
          </div>
        </dl>
        <small v-if="step.at"><When :at="step.at.time" /> · {{ step.at.position }}</small>
        <div class="passage-proofs">
          <button
            v-for="(id, i) in step.proofs"
            :key="id"
            class="sim-proof-link"
            @click="emit('proof', id, view.archive)"
          >
            <Icon name="file" :size="13" /> {{ $t('Preuve')
            }}{{ step.proofs.length > 1 ? ' ' + (i + 1) : '' }}
          </button>
        </div>
      </li>
    </ol>
    <button v-if="view.steps.length > limit" class="secondary small-button" @click="more">
      {{ $t('Afficher davantage') }}
    </button>
  </section>
</template>

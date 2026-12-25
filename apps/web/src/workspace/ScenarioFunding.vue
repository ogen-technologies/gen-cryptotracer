<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { short } from '../../../../packages/core/model.ts';
import { stepUnits, type Scenario } from '../../../../packages/core/simulation.ts';
import { displayAmount } from '../locales/format.ts';
import { formatTime } from '../inspection/identity.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';

const props = defineProps<{ scenario: Scenario; selectedNode?: string; budgetReason?: string }>();
const emit = defineEmits<{ proof: [id: string]; locate: [node: string] }>();
const byEvent = computed(() => new Map(props.scenario.steps.map((s) => [s.event, s])));
const stops = computed(() => new Map(props.scenario.openOrigins?.map((b) => [b.event, b])));
const expanded = shallowRef(new Set([props.scenario.steps[0].event]));
const limit = shallowRef(30);
const rows = computed(() => {
  const root = props.scenario.steps[0],
    visited = new Set<string>();
  const stack = [
    {
      links: [{ event: root.event, amount: props.scenario.principal }],
      at: 0,
      parent: '',
      depth: 0,
    },
  ];
  const result = [];
  while (stack.length && result.length <= limit.value) {
    const frame = stack[stack.length - 1];
    if (frame.at === frame.links.length) {
      stack.pop();
      continue;
    }
    const link = frame.links[frame.at++],
      s = byEvent.value.get(link.event);
    if (!s) continue;
    const shared = visited.has(link.event);
    visited.add(link.event);
    const links = s.funding ?? [];
    const open = !shared && expanded.value.has(s.event);
    const remaining =
      stepUnits(s, props.scenario.unit) - links.reduce((n, l) => n + BigInt(l.amount), 0n);
    result.push({
      s,
      parent: frame.parent,
      amount: link.amount,
      depth: frame.depth,
      shared,
      open,
      children: links.length,
      remaining,
      stop: stops.value.get(s.event),
    });
    if (open && links.length) stack.push({ links, at: 0, parent: s.event, depth: frame.depth + 1 });
  }
  return result;
});
const visible = computed(() => rows.value.slice(0, limit.value));
const folded = computed(() => visible.value.filter((r) => !r.open && !r.shared && r.children));
function toggle(id: string) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expanded.value = next;
}
function expandLevel() {
  const depth = Math.min(...folded.value.map((r) => r.depth)),
    next = new Set(expanded.value);
  for (const r of folded.value) if (r.depth === depth) next.add(r.s.event);
  expanded.value = next;
}
</script>
<template>
  <section class="sim-funding-tree">
    <div class="sim-section-head">
      <h4>{{ $t('Origine des fonds par transfert') }}</h4>
      <button v-if="folded.length" class="sim-proof-link" @click="expandLevel">
        <Icon name="down" :size="13" />{{ $t('Déplier un niveau') }}
      </button>
    </div>
    <ol class="funding-rows">
      <li
        v-for="r in visible"
        :key="r.parent + '/' + r.s.event"
        :data-event="r.s.event"
        :data-depth="r.depth"
        :data-highlight="
          !!selectedNode && (r.s.from.id === selectedNode || r.s.to.id === selectedNode)
        "
        :style="{ '--level': Math.min(r.depth, 6) }"
      >
        <div class="funding-line">
          <button
            v-if="r.children && !r.shared"
            class="funding-toggle"
            :aria-label="$t('Financements de') + ' ' + (r.s.from.label || r.s.from.value)"
            :aria-expanded="r.open"
            @click="toggle(r.s.event)"
          >
            <Icon :name="r.open ? 'down' : 'right'" :size="15" />
          </button>
          <span v-else class="funding-dot" aria-hidden="true">·</span>
          <button
            class="sim-proof-link"
            :title="r.s.from.value"
            @click="emit('locate', r.s.from.id)"
          >
            {{ r.s.from.label || short(r.s.from.value) }}</button
          ><span aria-hidden="true">→</span>
          <span :title="r.s.to.value">{{ r.s.to.label || short(r.s.to.value) }}</span>
          <strong>{{ displayAmount(r.amount, scenario.unit) }}</strong>
        </div>
        <div class="funding-meta">
          <span>{{
            r.depth ? $t('Niveau ') + number(r.depth) : $t('Transfert de référence')
          }}</span>
          <span>{{ $t('Montant observé') }} · {{ displayAmount(r.s.observed, r.s.asset) }}</span>
          <span v-if="r.s.at">{{ formatTime.format(r.s.at.time) }} UTC</span>
          <button
            v-for="(proof, i) in r.s.proofs"
            :key="proof"
            class="sim-proof-link"
            @click="emit('proof', proof)"
          >
            {{ $t('Preuve') }}{{ r.s.proofs.length > 1 ? ' ' + (i + 1) : '' }}
          </button>
        </div>
        <small v-if="r.shared">{{
          $t('Crédit partagé · financements détaillés à sa première apparition.')
        }}</small>
        <small v-else-if="r.depth && BigInt(r.amount) < stepUnits(r.s, scenario.unit)">
          {{
            $t(
              'Part affectée à cette branche. Les apports au reçu sont détaillés pour toutes ses branches.',
            )
          }}
        </small>
        <small v-if="!r.shared && r.remaining > 0n" class="funding-remainder">
          {{ displayAmount(String(r.remaining), scenario.unit) }} ·
          {{ $t('Financement antérieur à documenter') }}
          <template v-if="r.stop"> · {{ $message(r.stop.reason) }}</template>
          <template v-if="budgetReason === 'budget'"> · {{ $t('Budget atteint') }}</template>
        </small>
      </li>
    </ol>
    <button v-if="rows.length > limit" class="sim-proof-link" @click="limit += 30">
      {{ $t('Afficher davantage') }}
    </button>
  </section>
</template>

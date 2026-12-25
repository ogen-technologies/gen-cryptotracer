<script setup lang="ts">
import { formatTime } from '../inspection/identity.ts';
import { displayAmount } from '../locales/format.ts';
import { computed, shallowRef, useId, watch } from 'vue';
import { chains, short } from '../../../../packages/core/model.ts';
import {
  type Enrichment,
  type Scenario,
  type ScenarioStep,
} from '../../../../packages/core/simulation.ts';
import { saveLocal } from '../portable/transport.ts';
import { api, number } from '../api.ts';
import { useAtlasServices } from '../providers/composables.ts';
import Icon from '../ui/Icon.vue';
import ScenarioFunding from './ScenarioFunding.vue';
import RecordIndex from '../inspection/RecordIndex.vue';

const props = defineProps<{
  current: Scenario;
  id: string;
  path: string;
  onProof: (proof: string, id: string) => void;
  enrichments?: Enrichment[];
  busy?: boolean;
  example?: boolean;
  canCollect?: boolean;
  selectedNode?: string;
  budgetReason?: string;
}>();
const emit = defineEmits<{ conversion: [event: string]; enrich: [event: string]; locate: [node: string] }>();
const backward = computed(() => props.current.direction === 'backward');
const prefix = useId();
const funding = computed(() => backward.value && !!props.current.steps[0]?.funding);
const dated = computed(() => props.current.steps.some(s => s.at));
const sections = computed<[string, string][]>(() => {
  const items: [string, string][] = [['balance', 'Bilan']];
  if (funding.value) items.push(['course', 'Financements']);
  if (dated.value) items.push(['timeline', 'Chronologie']);
  if (!funding.value) items.push(['course', 'Parcours']);
  items.push(['exports', 'Exports']);
  return items;
});
const charges = computed(() => [
  ...new Map(
    props.current.steps.flatMap((s) => s.charges ?? []).map((c) => [JSON.stringify(c), c]),
  ).values(),
]);
const byEvent = computed(() => new Map(props.enrichments?.map((t) => [t.event, t])));
const ticket = (event: string) => byEvent.value.get(event);
const { call, archive } = useAtlasServices();
const error = shallowRef('');
const accounts = computed(() => {
  const r = props.current,
    principal = BigInt(r.principal);
  return [
    {
      label: backward.value ? 'Sources identifiées' : 'Aux destinations',
      value: r.traced,
      key: 'traced',
    },
    { label: 'Frais attribués', value: r.fees, key: 'fees' },
    { label: 'Reliquat justifié', value: r.local, key: 'local' },
    {
      label: backward.value ? 'Origine inexpliquée' : 'Inexpliqué',
      value: r.unresolved,
      key: 'unresolved',
    },
  ]
    .filter((item) => !backward.value || ['traced', 'unresolved'].includes(item.key))
    .map((item) => ({
      ...item,
      percent: principal ? Number((10000n * BigInt(item.value)) / principal) / 100 : 0,
    }));
});
const levels = computed(() => {
  const grouped = new Map<number, ScenarioStep[]>();
  for (const step of props.current.steps) {
    const level = step.depth ?? -1,
      items = grouped.get(level);
    if (items) items.push(step);
    else grouped.set(level, [step]);
  }
  return [...grouped].sort(([a], [b]) => a - b).map(([depth, steps]) => ({ depth, steps }));
});
const events = computed(() => new Map(props.current.steps.map((s) => [s.event, s])));
const sourceLots = computed(() => {
  const groups = new Map<string, { event: string; amount: string }[]>();
  for (const lot of props.current.frontier) {
    const step = events.value.get(lot.move);
    if (!step) continue;
    if (
      props.current.conversions?.some(
        (c) => lot.move === (backward.value ? c.evidence.output : c.evidence.input),
      )
    )
      continue;
    const node = backward.value ? step.from : step.to;
    const items = groups.get(node.id) ?? [];
    items.push({ event: lot.move, amount: lot.amount });
    groups.set(node.id, items);
  }
  return groups;
});
const timelineOpen = shallowRef(false),
  timelineLimit = shallowRef(30);
const timeline = computed(() =>
  timelineOpen.value
    ? props.current.steps
        .filter((s) => s.at)
        .sort(
          (a, b) =>
            a.at!.time - b.at!.time ||
            a.at!.height - b.at!.height ||
            (a.at!.index ?? 0) - (b.at!.index ?? 0) ||
            a.at!.position.localeCompare(b.at!.position, undefined, { numeric: true }),
        )
    : [],
);
const limits = shallowRef<Record<number, number>>({});
watch(
  () => props.current.id,
  () => {
    timelineLimit.value = 30;
    limits.value = { [levels.value[0]?.depth ?? 0]: 20 };
    error.value = '';
  },
  { immediate: true },
);
function show(depth: number, n: number) {
  limits.value = { ...limits.value, [depth]: n };
}
async function exportResult(format: string) {
  error.value = '';
  try {
    const result = await call(
      props.path + '/' + props.id + '/results/' + props.current.id + '/export/' + format,
    );
    saveLocal('scenario-' + props.current.id + '.' + format, result);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>
<template>
  <article class="sim-detail">
    <RecordIndex label="Sections du scénario" :prefix="prefix" :sections="sections" />
    <div :id="prefix + '-balance'" tabindex="-1" class="sim-section-head">
      <h3 tabindex="-1">{{ $t('Bilan du scénario affiché') }}</h3>
      <span class="sim-outcome" :data-complete="current.total"
        ><Icon :name="current.total ? 'check' : 'info'" :size="13" />
        {{ current.total ? $t('Principal reconstitué') : $t('Reconstitution incomplète') }}
      </span>
    </div>
    <div class="sim-accounting" aria-hidden="true">
      <i v-for="a in accounts" :key="a.key" :data-part="a.key" :style="{ flexGrow: a.percent }" />
    </div>
    <dl class="sim-balances">
      <div v-for="a in accounts" :key="a.key">
        <dt><i :data-part="a.key" />{{ $t(a.label) }}</dt>
        <dd>{{ displayAmount(a.value, current.unit) }}</dd>
      </div>
    </dl>
    <ScenarioFunding v-if="funding" :id="prefix + '-course'" tabindex="-1"
      :scenario="current" :selected-node="selectedNode" :budget-reason="budgetReason"
      @locate="emit('locate', $event)" @proof="onProof($event, id)" />
    <section v-if="current.ends.length">
      <h4>
        {{ backward ? $t('Sources de cette hypothèse') : $t('Destinations de cette répartition') }}
      </h4>
      <ul class="sim-holdings">
        <li v-for="{ node, amount } in current.ends" :key="node.id">
          <span
            ><small>{{ chains[node.chain].name }}{{ node.label ? ' · ' + node.label : '' }}</small>
            <code>{{ node.value }}</code>
            <template v-if="canCollect && !archive && !example">
              <button
                v-for="lot in (sourceLots.get(node.id) ?? []).filter(
                  (l) => !ticket(l.event) || ['failed', 'paused'].includes(ticket(l.event)!.state),
                )"
                :key="lot.event"
                class="sim-proof-link"
                :disabled="busy"
                @click="emit('enrich', lot.event)"
              >
                {{ $t(backward ? 'Rechercher le financement de' : 'Rechercher la destination de') }}
                {{ displayAmount(lot.amount, current.unit) }}
              </button>
            </template></span
          >
          <strong>{{ displayAmount(amount, current.unit) }}</strong>
        </li>
      </ul>
    </section>
    <section v-if="current.openOrigins?.length">
      <h4>{{ $t(backward ? 'Origine à documenter' : 'Destination à documenter') }}</h4>
      <div v-for="branch in current.openOrigins" :key="branch.event" class="sim-branch">
        <strong>{{ displayAmount(branch.amount, current.unit) }}</strong>
        <code>{{ branch.node.value }}</code>
        <small>{{ $message(branch.reason) }}</small>
        <button
          v-if="
            !archive &&
            !example &&
            canCollect && branch.collectable !== false &&
            (!ticket(branch.event) || ['failed', 'paused'].includes(ticket(branch.event)!.state))
          "
          class="secondary small-button"
          :disabled="busy"
          @click="emit('enrich', branch.event)"
        >
          <Icon name="route" :size="14" />{{
            ticket(branch.event)
              ? $t('Reprendre la collecte ciblée')
              : $t('Compléter cette branche et recalculer')
          }}
        </button>
      </div>
    </section>
    <section v-if="current.conversions?.length">
      <h4>{{ $t('Conversions documentées') }}</h4>
      <div v-for="c in current.conversions" :key="c.next.id" class="sim-branch">
        <strong
          >{{ c.evidence.protocol }} · {{ displayAmount(c.min, c.next.asset)
          }}<template v-if="c.min !== c.max">
            – {{ displayAmount(c.max, c.next.asset) }}</template
          ></strong
        >
        <code>{{ c.evidence.pool }}</code>
        <small>{{
          $t(
            c.min === c.max
              ? 'Quantité attribuable dans cette hypothèse.'
              : 'Le mélange de fonds laisse ouverte la part attribuable dans l’autre actif.',
          )
        }}</small>
        <div class="sim-actions">
          <button class="sim-proof-link" @click="onProof(c.evidence.input, id)">
            {{ $t('Preuve du débit') }}
          </button>
          <button class="sim-proof-link" @click="onProof(c.evidence.output, id)">
            {{ $t('Preuve du crédit') }}
          </button>
          <button v-if="!archive && !example" class="sim-proof-link" @click="emit('conversion', c.next.id)">
            {{ $t(c.min === c.max ? 'Suivre cette conversion' : 'Examiner la borne haute') }}
          </button>
        </div>
      </div>
    </section>
    <details
      v-if="dated"
      class="sim-timeline"
      @toggle="timelineOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary :id="prefix + '-timeline'">{{ $t('Chronologie des preuves') }}</summary>
      <ol>
        <li v-for="m in timeline.slice(0, timelineLimit)" :key="m.event"
          :data-highlight="!!selectedNode && (m.from.id === selectedNode || m.to.id === selectedNode)">
          <button class="sim-proof-link" @click="onProof(m.proofs[0], id)">
            {{ formatTime.format(m.at!.time) }} UTC · {{ short(m.at!.tx) }} / {{ m.at!.position }}
          </button>
          <strong>{{ displayAmount(m.attributed, m.asset) }}</strong>
        </li>
      </ol>
      <button
        v-if="timeline.length > timelineLimit"
        class="sim-proof-link"
        @click="timelineLimit += 30"
      >
        {{ $t('Afficher davantage') }}
      </button>
    </details>
    <section v-if="charges.length">
      <h4>{{ $t('Frais documentés hors principal') }}</h4>
      <div v-for="c in charges" :key="JSON.stringify(c)" class="sim-proof-actions">
        <strong>{{ displayAmount(c.amount, c.asset) }}</strong>
        <button v-for="key in c.proofs" :key="key" class="sim-proof-link" @click="onProof(key, id)">
          {{ $t('Preuve des frais') }}
        </button>
      </div>
    </section>
    <section v-if="!funding" :id="prefix + '-course'" tabindex="-1" class="sim-course">
      <h4>{{ current.structure ? $t('Parcours par niveau') : $t('Mouvements archivés') }}</h4>
      <p v-if="current.structure?.merges">
        {{ number(current.structure.merges) }}
        {{ $t(current.structure.merges > 1 ? 'mouvements combinent' : 'mouvement combine') }}
        {{ $t('plusieurs crédits. Ouvrez son niveau pour examiner les financements attribués.') }}
      </p>
      <div v-for="g in levels" :key="g.depth" class="sim-level" :data-depth="g.depth">
        <button
          class="sim-level-toggle"
          :aria-expanded="!!limits[g.depth]"
          @click="show(g.depth, limits[g.depth] ? 0 : 20)"
        >
          <Icon :name="limits[g.depth] ? 'down' : 'right'" :size="14" />
          <strong>{{
            g.depth < 0
              ? $t('Historique')
              : g.depth
                ? $t('Niveau ') + number(g.depth)
                : backward
                  ? $t('Réception étudiée')
                  : $t('Transfert de départ')
          }}</strong>
          <small
            >{{ number(g.steps.length) }} {{ $t('mouvement')
            }}{{ g.steps.length > 1 ? 's' : '' }}</small
          >
        </button>
        <template v-if="limits[g.depth]">
          <div v-for="m in g.steps.slice(0, limits[g.depth])" :key="m.event" class="sim-step">
            <div class="sim-step-head">
              <strong
                ><span :title="m.from.value">{{ m.from.label || short(m.from.value) }}</span>
                <Icon name="arrow" :size="13" />
                <span :title="m.to.value">{{ m.to.label || short(m.to.value) }}</span></strong
              >
              <b>{{ displayAmount(m.attributed, m.asset) }}</b>
            </div>
            <small
              >{{
                m.kind === 'fee' ? $t('Frais') : m.kind === 'bridge' ? $t('Pont') : $t('Transfert')
              }}
              · {{ chains[m.to.chain].name }} {{ $t('· observé') }}
              {{ displayAmount(m.observed, m.asset)
              }}{{ m.net ? $t(' · crédit net ') + displayAmount(m.net, m.asset) : '' }}</small
            >
            <ul
              v-if="m.funding?.length"
              class="sim-funding"
              :aria-label="$t('Financements attribués')"
            >
              <li v-for="f in m.funding" :key="f.event">
                <span
                  >{{ displayAmount(f.amount, current.unit) }} {{ $t('issus du transfert') }}</span
                >
                <button
                  v-if="events.get(f.event)"
                  class="sim-proof-link"
                  :title="f.event"
                  @click="onProof(events.get(f.event)!.proofs[0], id)"
                >
                  {{ short(events.get(f.event)!.from.value) }} →
                  {{ short(events.get(f.event)!.to.value) }}</button
                ><code v-else>{{ f.event }}</code>
              </li>
            </ul>
            <div class="sim-proof-actions">
              <button
                v-for="(key, i) in m.proofs"
                :key="key"
                class="sim-proof-link"
                @click="onProof(key, id)"
              >
                <Icon name="file" :size="13" />{{
                  m.proofs.length === 1 ? $t('Preuve') : $t('Preuve ') + (i + 1)
                }}
              </button>
            </div>
          </div>
          <button
            v-if="g.steps.length > limits[g.depth]"
            class="secondary small-button"
            @click="show(g.depth, limits[g.depth] + 20)"
          >
            {{ $t('Voir les mouvements suivants') }}
          </button>
        </template>
      </div>
    </section>
    <div :id="prefix + '-exports'" tabindex="-1" class="sim-actions sim-exports">
      <template v-for="f in ['json', 'csv']" :key="f">
        <button v-if="archive" class="secondary small-button" @click="exportResult(f)">
          <Icon name="download" :size="13" />{{ $t('Exporter') }} {{ f.toUpperCase() }}
        </button>
        <a
          v-else
          class="secondary small-button"
          :href="api + path + '/' + id + '/results/' + current.id + '/export/' + f"
          download
          ><Icon name="download" :size="13" />{{ $t('Exporter') }} {{ f.toUpperCase() }}</a
        >
      </template>
    </div>
    <p v-if="error" role="alert" class="sim-notice">{{ $message(error) }}</p>
  </article>
</template>

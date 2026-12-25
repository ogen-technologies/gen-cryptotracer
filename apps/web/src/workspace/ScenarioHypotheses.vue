<script setup lang="ts">
import { computed } from 'vue';
import { short } from '../../../../packages/core/model.ts';
import type {
  Reading,
  ScenarioSummary,
  Simulation,
  SimulationOverview,
} from '../../../../packages/core/simulation.ts';
import { translate } from '../locales/messages.ts';
import { displayAmount } from '../locales/format.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';

const props = defineProps<{
  simulation: Simulation;
  page?: SimulationOverview;
  family: string;
  fragmented: boolean;
  offset: number;
  active?: string;
  opening: string;
  archive: boolean;
  reading: Reading;
}>();
const emit = defineEmits<{
  choose: [id: string];
  filter: [];
  group: [id?: string];
  paginate: [offset: number];
}>();
const backward = computed(() => props.simulation.direction === 'backward');
const counts = computed(() => props.page?.total ?? 0);

function resultTitle(r: ScenarioSummary) {
  if (r.family && r.upstream?.sources.length)
    return (
      r.upstream.sources
        .map((h) => (h.node.label || short(h.node.value)) + ' · ' + displayAmount(h.amount, r.unit))
        .join(' + ') +
      (r.upstream.addresses > r.upstream.sources.length
        ? ' + ' + number(r.upstream.addresses - r.upstream.sources.length) + translate(' autres')
        : '')
    );
  if (!r.destinations)
    return translate(
      backward.value
        ? 'Origine à documenter'
        : r.feesOnly
          ? 'Principal attribué aux frais'
          : 'Aucune destination établie',
    );
  return (
    r.preview.map((h) => h.node.label || short(h.node.value)).join(' + ') +
    (r.destinations > r.preview.length
      ? ' + ' + number(r.destinations - r.preview.length) + translate(' autres')
      : '')
  );
}
</script>
<template>
  <section class="sim-candidates">
    <button v-if="family" class="sim-proof-link" @click="emit('group')">
      {{ $t('Revenir aux financements directs') }}
    </button>
    <div class="sim-section-head">
      <h3>
        {{
          $t(
            simulation.model === 4
              ? family
                ? 'Variantes de provenance'
                : 'Financements directs'
              : 'Hypothèses',
          )
        }}
        <small v-if="page">{{ number(counts) }}</small>
      </h3>
      <small v-if="simulation.research">{{
        $t('Classées par couverture du principal, puis par branches documentées.')
      }}</small>
      <label v-if="simulation.model >= 2" class="sim-filter"
        ><input type="checkbox" :checked="fragmented" @change="emit('filter')" />{{
          backward ? $t('Financements combinés uniquement') : $t('Fragmentations uniquement')
        }}</label
      >
    </div>
    <p v-if="!page" role="status">{{ $t('Chargement des hypothèses…') }}</p>
    <p v-else-if="!counts" role="status">
      {{
        fragmented
          ? backward
            ? $t('Aucun financement combiné avec cette lecture à ce stade.')
            : $t('Aucune fragmentation trouvée avec cette lecture à ce stade.')
          : simulation.status === 'complete'
            ? $t(
                simulation.model === 4 && reading === 'partial'
                  ? 'Aucune attribution partielle dans les hypothèses calculées.'
                  : 'Aucune répartition compatible avec ces critères.',
              )
            : archive
              ? $t('Aucune répartition archivée à cet instant.')
              : $t('Recherche des premières répartitions…')
      }}
    </p>
    <div v-for="r in page?.items" :key="r.family ?? r.id" class="sim-candidate">
      <button
        class="sim-result"
        :aria-pressed="active === r.id"
        :aria-busy="opening === r.id"
        :title="
          (r.family && r.upstream ? r.upstream.sources : r.preview)
            .map((h) => h.node.value + ' · ' + displayAmount(h.amount, r.unit))
            .join(', ')
        "
        @click="emit('choose', r.id)"
      >
        <Icon :name="r.structure?.splits ? 'split' : 'route'" :size="17" />
        <span
          ><strong>{{ resultTitle(r) }}</strong>
          <small
            >{{
              opening === r.id
                ? $t('Ouverture du parcours…')
                : r.total
                  ? $t('Principal reconstitué')
                  : $t('Incomplète')
            }}<template v-if="r.structure">
              · {{ number(r.structure.depth) }} {{ $t(r.structure.depth > 1 ? 'niveaux' : 'niveau')
              }}<template v-if="backward && r.structure.merges">
                · {{ number(r.structure.merges) }}
                {{
                  $t(r.structure.merges > 1 ? 'financements combinés' : 'financement combiné')
                }}</template
              ><template v-if="r.structure.splits">
                · {{ number(r.structure.splits) }} {{ $t('fractionnement')
                }}{{ r.structure.splits > 1 ? 's' : '' }}</template
              ></template
            ><template v-else> · {{ number(r.movements) }} {{ $t('en aval') }}</template></small
          >
        </span>
        <b>{{ displayAmount(r.traced, r.unit) }}</b
        ><Icon name="right" :size="13" />
      </button>
      <div v-if="r.family && r.upstream" class="sim-family-meta">
        <small v-if="r.upstream.deeper !== '0'"
          >{{ displayAmount(r.upstream.deeper, r.unit) }} ·
          {{ $t('documentés au-delà du premier niveau') }}</small
        >
        <button
          v-if="(r.variants ?? 0) > 1"
          class="sim-proof-link"
          @click="emit('group', r.family)"
        >
          {{ $t('Voir les variantes') }} ({{ number(r.variants) }})
        </button>
      </div>
    </div>
    <div v-if="offset || offset + 5 < counts" class="sim-actions sim-pagination">
      <button
        class="secondary small-button"
        :disabled="offset === 0"
        @click="emit('paginate', offset - 5)"
      >
        {{ $t('Précédents') }}
      </button>
      <small
        >{{ number(offset + 1) }}–{{ number(Math.min(offset + 5, counts)) }} /
        {{ number(counts) }}</small
      >
      <button
        class="secondary small-button"
        :disabled="offset + 5 >= counts"
        @click="emit('paginate', offset + 5)"
      >
        {{ $t('Suivants') }}
      </button>
    </div>
  </section>
</template>

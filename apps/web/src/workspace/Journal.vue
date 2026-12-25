<script setup lang="ts">
import { eventAmount } from '../locales/format.ts';
import { clearFilters } from './journal-filters.ts';
import { computed, shallowRef, watch } from 'vue';
import type { ExportSelection } from '../inspection/export-selection.ts';
import { saveLocal } from '../portable/transport.ts';
import {
  kinds,
  kindNames,
  short,
  type Relation,
  type Vertex,
} from '../../../../packages/core/model.ts';
import { sideName, type Side } from '../../../../packages/core/inspection.ts';
import { evidenceOrigin, type ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { query } from '../api.ts';
import ResourceStatus from '../ui/ResourceStatus.vue';
import Pagination from '../ui/Pagination.vue';
import Icon from '../ui/Icon.vue';
import ChainBadge from '../inspection/ChainBadge.vue';
import When from '../inspection/When.vue';
import JournalFilters from './JournalFilters.vue';
import { eligibleSeed, type TraceDirection } from '../../../../packages/core/simulation.ts';
import { type Drawer } from './use-panels.ts';
import { type JournalRequest, pageSize } from './journal-state.ts';
import SelectionActions from '../inspection/SelectionActions.vue';
import { useAtlasServices } from '../providers/composables.ts';
const { useLoad } = useAtlasServices();
const { base, revision, tab, request, onTab, inspectNode, onEvidence, onSimulate, onReplayFrom, selection } = defineProps<{
  base: string;
  selection: ExportSelection<Relation>;
  revision: string;
  tab: Drawer | null;
  request: JournalRequest | null;
  onTab: (v: Drawer) => void;
  inspectNode: (v: Vertex) => void;
  onSimulate?: (event: Relation, direction?: TraceDirection) => void;
  onEvidence: (id: string) => void;
  onReplayFrom: (origin: ReplayOrigin) => void;
}>();

const kind = shallowRef('');
const listNode = shallowRef('');
const listSide = shallowRef<Side | ''>('');
const filters = shallowRef({ ...clearFilters });
const filterOpen = shallowRef(false);
const trail = shallowRef<{ id: string; tx: string }[]>([]);
const step = (e: Relation) => ({ id: e.id, tx: e.proof.tx });
const direction = shallowRef('out');
const eventOffset = shallowRef(0);
const chronOffset = shallowRef(0);
const last = computed(() => (tab === 'chronology' ? trail.value.at(-1) : undefined));
const offset = computed(() => (tab === 'chronology' ? chronOffset.value : eventOffset.value));
const setOffset = (n: number) =>
  tab === 'chronology' ? (chronOffset.value = n) : (eventOffset.value = n);

const pages = shallowRef(new Map<string, string>());
const scope = computed(() =>
  JSON.stringify([
    base,
    tab,
    last.value?.id,
    direction.value,
    listNode.value,
    listSide.value,
    kind.value,
    filters.value,
  ]),
);

const cursor = computed(() =>
  offset.value ? pages.value.get(scope.value + '/' + offset.value) : undefined,
);

function resetTable() {
  listNode.value = '';
  listSide.value = '';
  kind.value = '';
  filters.value = { ...clearFilters };
  eventOffset.value = 0;
}

// Set the search before subscribing, so opening the journal never briefly
// requests or shows an unfiltered page instead of the selected transaction.
watch(() => request, value => {
  if (!value) return;
  filterOpen.value = false;
  if ('event' in value) {
    trail.value = [step(value.event)];
    chronOffset.value = 0;
  } else {
    resetTable();
    if ('search' in value) filters.value = { ...clearFilters, search: value.search };
    else {
      listNode.value = value.node;
      listSide.value = value.side;
      kind.value = value.kind;
    }
  }
}, { immediate: true });

const events = useLoad<{ items: Relation[]; total: number; nextCursor?: string }>(
  () =>
    tab === 'journal'
      ? query(base + '/events', {
          node: listNode.value,
          side: listNode.value ? listSide.value : '',
          kind: kind.value,
          chain: filters.value.chain,
          asset: filters.value.asset,
          search: filters.value.search,
          after: filters.value.from ? Date.parse(filters.value.from + 'T00:00:00Z') : undefined,
          before: filters.value.to ? Date.parse(filters.value.to + 'T23:59:59.999Z') : undefined,
          cursor: cursor.value,
          limit: pageSize,
          offset: offset.value,
        })
      : null,
  () => revision,
);

const chron = useLoad<{ items: Relation[]; total: number; nextCursor?: string }>(
  () =>
    last.value
      ? query(base + '/chronology', {
          event: last.value.id,
          direction: direction.value,
          limit: pageSize,
          offset: offset.value,
          cursor: cursor.value,
        })
      : null,
  () => revision,
);

const data = computed(() => (last.value ? chron : events));
const receiptSide = (e: Relation) => !!listNode.value && !last.value && e.counterpart?.chain === listNode.value.split(':')[0];
const replayOrigins = computed(() => new Map(data.value.data?.items.map(e => [
  e.id, evidenceOrigin(e, receiptSide(e) ? 'arrival' : 'source'),
])));
function turnPage(n: number) {
  const key = scope.value + '/' + n;
  if (n > offset.value && data.value.data?.nextCursor) {
    const cursors = pages.value;
    if (!cursors.has(key) && cursors.size >= 128) cursors.delete(cursors.keys().next().value!);
    cursors.set(key, data.value.data.nextCursor);
  }
  setOffset(n);
}
</script>

<template>
  <template v-if="!(tab !== 'journal' && tab !== 'chronology')">
    <div v-if="tab === 'chronology' && !last" class="drawer-empty">
      <Icon name="time" :size="24" />
      <h3>{{ $t('Choisir une opération de départ') }}</h3>
      <p>
        {{ $t('Ouvrez une preuve dans le journal ou sur la carte, puis choisissez « Suivre la chronologie ».') }}
      </p>
      <button class="secondary small-button" @click="onTab('journal')">{{ $t('Ouvrir le journal') }}</button>
    </div>
    <template v-else>
      <section class="journal" :tabindex="-1" :aria-label="$t('Journal des relations')">
        <header>
          <div class="graph-title">
            <span class="section-icon">
              <Icon name="activity" :size="18" />
            </span>
            <div>
              <h2>{{ last ? $t('Relations et chronologie') : $t('Journal des relations') }}</h2>
              <small>
                {{
                  last
                    ? $t('Étapes compatibles avec l’opération sélectionnée')
                    : $t('Événements et preuves de la carte')
                }}
              </small>
            </div>
          </div>
          <button v-if="last" class="secondary small-button" @click="onTab('journal')">
            {{ $t('Toutes les relations') }}
          </button>
          <div v-else class="journal-tools">
            <button
              class="icon-btn icon-button"
              :aria-label="$t('Filtrer le journal')"
              :title="$t('Filtrer le journal')"
              @click="filterOpen = true"
            >
              <Icon name="sliders" :size="15" />
            </button>
            <select
              :aria-label="$t('Filtrer les événements')"
              :value="kind"
              @change="
                (e) => {
                  kind = (e.target as HTMLSelectElement).value;
                  setOffset(0);
                }
              "
            >
              <option value="">{{ $t('Tous les types') }}</option>
              <option v-for="k in kinds" :key="k" :value="k">
                {{ $t(kindNames[k]) }}
              </option>
            </select>
          </div>
          <SelectionActions
            :count="selection.count"
            @save="selection.save"
            @clear="selection.clear"
          />
          <button
            v-if="!!data.data?.items.length"
            class="secondary small-button"
            @click="
              saveLocal(
                'selection-' + (last ? 'chronologie' : 'journal') + '.json',
                data.data!.items,
              )
            "
          >
            {{ $t('Exporter cette page') }}
          </button>
        </header>
        <button
          v-if="!last && Object.values(filters).some(Boolean)"
          class="filter-pill"
          @click="
            () => {
              filters = { ...clearFilters };
              setOffset(0);
            }
          "
        >
          {{ Object.values(filters).filter(Boolean).join(' · ') }} ×
        </button>
        <button v-if="listNode && !last" class="filter-pill" @click="resetTable">
          {{ $t('Nœud sélectionné ·') }} {{ short(listNode.split(':').slice(2).join(':')) }}
          <template v-if="listSide">
            {{
              ' · ' +
              $t(sideName(listSide, {
                type: listNode.split(':')[1] === 'tx' ? 'transaction' : 'address',
              }))
            }}
          </template>
          ×
        </button>
        <div v-if="last" class="timeline-tools">
          <div class="crumbs">
            <button
              v-for="(e, i) in trail"
              :key="i"
              @click="
                () => {
                  trail = trail.slice(0, i + 1);
                  setOffset(0);
                }
              "
            >
              {{ short(e.tx) }}
            </button>
          </div>
          <select
            :value="direction"
            :aria-label="$t('Sens chronologique')"
            @change="
              (e) => {
                direction = (e.target as HTMLSelectElement).value;
                if (last) trail = [last];
                setOffset(0);
              }
            "
          >
            <option value="out">{{ $t('En aval') }}</option>
            <option value="in">{{ $t('En amont') }}</option>
          </select>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{{ $t('Relation') }}</th>
                <th>{{ $t('Date du bloc') }}</th>
                <th>{{ $t('Origine') }}</th>
                <th>Destination</th>
                <th>{{ $t('Montant ou autorisation') }}</th>
                <th>{{ $t('Réseau') }}</th>
                <th>
                  <span class="visually-hidden">{{ $t('Preuve') }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in data.data?.items" :key="e.id">
                <td>
                  <input
                    type="checkbox"
                    class="export-check"
                    :aria-label="$t('Sélectionner pour l’export · ') + e.id"
                    :checked="selection.has(e.id)"
                    @change="selection.toggle(e)"
                  />
                  <span :class="'kind ' + e.kind">
                    <Icon
                      :name="
                        e.kind === 'bridge'
                          ? 'bridge'
                          : e.kind === 'call'
                            ? 'route'
                            : e.kind === 'approval'
                              ? 'shield'
                              : 'split'
                      "
                      :size="13"
                    />
                    {{ $t(kindNames[e.kind]) }}
                  </span>
                </td>
                <td class="event-date">
                  <When
                    :at="
                      receiptSide(e)
                        ? e.counterpart!.time
                        : e.proof.time
                    "
                  />
                </td>
                <td>
                  <button class="table-link mono" @click="inspectNode(e.from)">
                    {{ short(e.from.value) }}
                  </button>
                </td>
                <td>
                  <button class="table-link mono" @click="inspectNode(e.to)">
                    {{ short(e.to.value) }}
                  </button>
                </td>
                <td class="mono">{{ eventAmount(e) }}</td>
                <td>
                  <ChainBadge :chain="e.proof.chain" />
                </td>
                <td>
                  <button
                    class="proof-btn"
                    @click="onEvidence(e.id)"
                    :aria-label="$t('Voir la preuve ') + e.id"
                  >
                    <Icon name="file" :size="15" />
                  </button>
                  <button v-if="replayOrigins.get(e.id)" type="button" class="proof-btn"
                    :aria-label="$t('Rejouer depuis cette transaction') + ' · ' + e.id"
                    :title="$t(receiptSide(e) ? 'Rejouer depuis la réception' : 'Rejouer depuis cette transaction')"
                    @click="onReplayFrom(replayOrigins.get(e.id)!)">
                    <Icon name="play" :size="14" />
                  </button>
                  <button
                    v-if="onSimulate && eligibleSeed(e)"
                    class="proof-btn"
                    :aria-label="$t('Rechercher ce qui a financé') + ' ' + (e.from.label || short(e.from.value)) + ' · ' + e.proof.position"
                    :title="$t('Rechercher ce qui a financé') + ' ' + (e.from.label || short(e.from.value))"
                    @click="onSimulate(e, 'backward')"
                  >
                    <Icon name="split" :size="15" />
                  </button>
                  <button
                    v-if="last"
                    class="proof-btn"
                    :aria-label="$t('Suivre cette étape')"
                    @click="
                      () => {
                        trail = [...trail, step(e)];
                        setOffset(0);
                      }
                    "
                  >
                    <Icon name="right" :size="14" />
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <ResourceStatus :source="data" />
        <p v-if="!data.error && data.data?.total === 0" class="empty" role="status">
          {{
            last
              ? $t('Aucune étape chronologique compatible dans les données collectées.')
              : $t('Aucun événement pour cette sélection.')
          }}
          <button v-if="!last && (listNode || kind || Object.values(filters).some(Boolean))"
            class="text-button" @click="resetTable">{{ $t('Effacer les filtres') }}</button>
        </p>
        <Pagination
          :offset="offset"
          :onChange="turnPage"
          :size="pageSize"
          :total="data.data?.total || 0"
        />
      </section>
      <JournalFilters
        v-if="filterOpen"
        :value="filters"
        :close="() => (filterOpen = false)"
        :onApply="
          (v) => {
            filters = v;
            eventOffset = 0;
            filterOpen = false;
          }
        "
      />
    </template>
  </template>
</template>

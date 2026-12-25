<script setup lang="ts">
import { eligibleSeed, type TraceDirection } from '../../../../packages/core/simulation.ts';
import { eventAmount } from '../locales/format.ts';
import { translate } from '../locales/messages.ts';
import { computed, watch } from 'vue';
import ResourceStatus from '../ui/ResourceStatus.vue';
import { kinds, kindNames, short, type Relation } from '../../../../packages/core/model.ts';
import {
  eventSide,
  sideName,
  sides,
  type NodeProfile,
  type Page,
  type Side,
} from '../../../../packages/core/inspection.ts';
import { number, query } from '../api.ts';
import Icon from '../ui/Icon.vue';
import When from './When.vue';
import Pagination from '../ui/Pagination.vue';
import { type ActivityFilters } from './activity-filters.ts';
import { useAtlasServices } from '../providers/composables.ts';
const { useLoad } = useAtlasServices();
const { profile, base, revision, filters, onChange, onEvidence, onJournal, onSimulate } = defineProps<{
  profile: NodeProfile;
  base: string;
  revision: number;
  filters: ActivityFilters;
  onChange: (filters: ActivityFilters) => void;
  onEvidence: (id: string) => void;
  onSimulate?: (event: Relation, direction?: TraceDirection) => void;
  onJournal?: () => void;
}>();

const kind = computed(() => filters.kind);
const side = computed(() => filters.side);
const offset = computed(() => filters.offset);
const size = 6;
const n = computed(() => profile.node);
const page = useLoad<Page<Relation>>(
  () =>
    query(base + '/events', {
      node: n.value.id,
      kind: kind.value,
      side: side.value,
      offset: offset.value,
      limit: size,
    }),
  () => revision,
);
watch(() => page.data, data => {
  if (data && offset.value && offset.value >= data.total)
    onChange({ ...filters, offset: Math.max(0, Math.ceil(data.total / size) - 1) * size });
});

const activities = computed(() =>
  (page.data?.items ?? []).map((e) => {
    const side = eventSide(e, n.value.id);
    const peer = side === 'in' ? e.from : e.to;
    const route =
      side === 'context'
        ? short(e.from.value) + ' → ' + short(e.to.value)
        : side === 'self'
          ? translate('Même origine et destination')
          : translate(side === 'in' ? 'De ' : 'Vers ') + (peer.label || short(peer.value));
    return { e, side, peer, route };
  }),
);
</script>

<template>
  <div class="profile-section profile-activity">
    <h4>{{ $t('Événements de la sélection') }}</h4>
    <div class="record-filters">
      <label>
        {{ $t('Sens') }}
        <select
          :aria-label="$t('Sens')"
          :value="side"
          @change="
            (e) =>
              onChange({
                ...filters,
                offset: 0,
                side: (e.target as HTMLSelectElement).value as Side | '',
              })
          "
        >
          <option value="">{{ $t('Tous les sens') }}</option>
          <option
            v-for="s in sides.filter((s) => profile.directions[s] || s === side)"
            :key="s"
            :value="s"
          >
            {{ $t(sideName(s, n)) }}
          </option>
        </select>
      </label>
      <label>
        {{ $t('Relation') }}
        <select
          :aria-label="$t('Relation')"
          :value="kind"
          @change="
            (e) => onChange({ ...filters, offset: 0, kind: (e.target as HTMLSelectElement).value })
          "
        >
          <option value="">{{ $t('Tous les types') }}</option>
          <option
            v-for="k in kinds.filter((k) => profile.kinds[k] || k === kind)"
            :key="k"
            :value="k"
          >
            {{ $t(kindNames[k]) }}
          </option>
        </select>
      </label>
    </div>
    <ResourceStatus :source="page" loading="Chargement des événements…" />
    <template v-if="page.data">
      <p class="profile-caption">
        {{ number(page.data.total) }} {{ $t('événement') }}{{ page.data.total === 1 ? '' : 's' }}
      </p>
      <p v-if="!page.data.items.length" class="profile-empty">
        {{ $t('Aucun événement pour cette sélection.') }}
      </p>
      <div class="record-list map-events">
        <template v-for="{ e, side, route } in activities" :key="e.id">
          <button @click="onEvidence(e.id)" :aria-label="$t('Voir la preuve ') + e.id">
            <span class="record-top">
              <b>{{ $t(kindNames[e.kind]) }}</b>
              <span :class="'side-label ' + side">{{ $t(sideName(side, n)) }}</span>
            </span>
            <strong v-if="e.amount !== undefined && e.asset">{{ eventAmount(e) }}</strong>
            <span class="record-route">{{ route }}</span>
            <span class="record-foot">
              <When :at="e.counterpart?.chain === n.chain ? e.counterpart.time : e.proof.time" />
              <Icon name="file" :size="13" />
            </span>
          </button>
          <button
            v-if="onSimulate && eligibleSeed(e)"
            class="profile-link"
            @click="onSimulate(e, 'backward')"
          >
            <Icon name="split" :size="13" />{{ $t('Rechercher ce qui a financé') }} {{ e.from.label || short(e.from.value) }}
          </button>
        </template>
      </div>
      <Pagination
        :compact="true"
        :offset="offset"
        :total="page.data.total"
        :size="size"
        :onChange="(offset) => onChange({ ...filters, offset })"
      />
    </template>
    <button v-if="onJournal" class="profile-link" @click="onJournal">
      <Icon name="table" :size="14" />
      {{ $t('Ouvrir le journal de ce nœud') }}
    </button>
  </div>
</template>

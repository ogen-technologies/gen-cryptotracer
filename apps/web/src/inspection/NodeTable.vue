<script setup lang="ts">
import BranchDialog from '../workspace/BranchDialog.vue';
import { computed,shallowRef } from 'vue';
import type { ExportSelection } from './export-selection.ts';
import {
  allChains,
  chains,
  short,
  type Chain,
  type NodeType,
  type GraphNode,
} from '../../../../packages/core/model.ts';
import { nodeNames } from '../../../../packages/core/map-view.ts';
import { typeLabels, nodeType, type Page } from '../../../../packages/core/inspection.ts';
import { query } from '../api.ts';
import { nodeLabel, nodeSearch } from '../locales/format.ts';
import ResourceStatus from '../ui/ResourceStatus.vue';
import Icon from '../ui/Icon.vue';
import Pagination from '../ui/Pagination.vue';
import ChainBadge from './ChainBadge.vue';
import NodeMark from './NodeMark.vue';
import TagChip from './TagChip.vue';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';
import { emptyNodeFilters, type Filters } from './node-filters.ts';
import SelectionActions from './SelectionActions.vue';
import { useAtlasServices } from '../providers/composables.ts';
const removing=shallowRef<string[]>();
const { useLoad,archive } = useAtlasServices();
const { base, revision, example, filters, onFilter, selected, onSelect, tags, selection } = defineProps<{
  base: string;
  example: boolean;
  selection: ExportSelection<GraphNode>;
  revision: string;
  tags: ReadonlyMap<string, LayerTag[]>;
  filters: Filters;
  onFilter: (v: Filters) => void;
  selected: string;
  onSelect: (n: GraphNode) => void;
}>();

const emit = defineEmits<{ purged: [] }>();
const size = 18;
const search = computed(() => filters.search);
const type = computed(() => filters.type);
const chain = computed(() => filters.chain);
const group = computed(() => filters.group);
const offset = computed(() => filters.offset);
const nodes = useLoad<Page<GraphNode>>(
  () => query(base + '/nodes', { ...filters, search: nodeSearch(search.value.trim(), example), limit: size }),
  () => revision,
);

const update = (patch: Partial<Filters>) => onFilter({ ...filters, offset: 0, ...patch });
const network = computed(() => group.value.split(':')[1]);
const band = computed(() => group.value.split(':')[2]);
const category = computed(() => group.value.split(':')[3]);
</script>

<template>
  <div class="node-table">
    <BranchDialog v-if="removing" :base="base" :selection="removing" :close="()=>removing=undefined" :done="() => emit('purged')"/>
    <button v-if="selection.count && !example && !archive" class="secondary small-button" @click="removing=selection.ids">{{ $t('Retirer les nœuds sélectionnés') }}</button>
    <SelectionActions :count="selection.count" @save="selection.save" @clear="selection.clear" />
    <div class="table-tool">
      <Icon name="search" :size="16" />
      <input
        :aria-label="$t('Rechercher un nœud')"
        :placeholder="$t('Identifiant, nom ou étiquette')"
        :value="search"
        @input="(e) => update({ search: (e.target as HTMLInputElement).value })"
      />
      <select
        :aria-label="$t('Type de nœud')"
        :value="type"
        @change="(e) => update({ type: (e.target as HTMLSelectElement).value })"
      >
        <option value="">{{ $t('Tous les types') }}</option>
        <option v-for="[v, label] in Object.entries(typeLabels)" :key="v" :value="v">
          {{ $t(label) }}
        </option>
      </select>
      <select
        :aria-label="$t('Réseau des nœuds')"
        :value="chain"
        @change="(e) => update({ chain: (e.target as HTMLSelectElement).value })"
      >
        <option value="">{{ $t('Tous les réseaux') }}</option>
        <option v-for="c in allChains" :key="c" :value="c">
          {{ chains[c].name }}
        </option>
      </select>
      <button
        v-if="group"
        class="filter-pill"
        :title="$t('Retirer le filtre de groupe')"
        @click="update({ group: '' })"
      >
        {{ chains[network as Chain].symbol }} · {{ $t(nodeNames[category as NodeType][1]) }} {{ $t('· niveau') }}
        {{ band === '6' ? '6+' : band }} ×
      </button>
    </div>
    <div class="node-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ $t('Nœud') }}</th>
            <th>Type</th>
            <th>{{ $t('Réseau') }}</th>
            <th>{{ $t('Profondeur') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="n in nodes.data?.items"
            :key="n.id"
            :class="n.id === selected ? 'row-selected' : ''"
          >
            <td>
              <input
                type="checkbox"
                class="export-check"
                :aria-label="$t(archive || example ? 'Sélectionner pour l’export · ' : 'Sélectionner le nœud · ') + n.id"
                :checked="selection.has(n.id)"
                @change="selection.toggle(n)"
              />
              <button
                class="table-link node-entry"
                @click="onSelect(n)"
                :title="n.value"
                :aria-current="n.id === selected ? 'true' : undefined"
              >
                <NodeMark :node="n" />
                <span>
                  <b>{{ nodeLabel(n, example) || short(n.value) }}</b>
                  <TagChip v-for="tag in tags.get(n.id)" :key="tag.point" :tag="tag" />
                  <small v-if="n.label">{{ short(n.value) }}</small>
                </span>
              </button>
            </td>
            <td>{{ $t(nodeType(n)) }}</td>
            <td>
              <ChainBadge :chain="n.chain" />
            </td>
            <td>{{ n.depth }}</td>
          </tr>
        </tbody>
      </table>
      <ResourceStatus :source="nodes" loading="Chargement des nœuds…" />
      <div v-if="!nodes.error && nodes.data?.total === 0" class="empty" role="status">
            {{ $t('Aucun nœud ne correspond à ces filtres.') }}
            <button
              v-if="search || type || chain || group"
              class="text-button"
              @click="onFilter(emptyNodeFilters)"
            >
              {{ $t('Effacer les filtres') }}
            </button>
      </div>
    </div>
    <Pagination
      :size="size"
      :total="nodes.data?.total || 0"
      :offset="offset"
      :onChange="(offset) => update({ offset })"
    />
  </div>
</template>

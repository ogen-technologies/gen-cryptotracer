<script setup lang="ts">
import { computed, watch } from 'vue';
import ResourceStatus from '../ui/ResourceStatus.vue';
import { chains, short, type GraphNode } from '../../../../packages/core/model.ts';
import {
  nodeType,
  peerPageSize,
  type NodeProfile,
  type Page,
  type Peer,
} from '../../../../packages/core/inspection.ts';
import { number, query } from '../api.ts';
import Icon from '../ui/Icon.vue';
import NodeMark from './NodeMark.vue';
import Pagination from '../ui/Pagination.vue';
import { useAtlasServices } from '../providers/composables.ts';
const { useLoad } = useAtlasServices();
const { profile, base, revision, onSelect, offset, setOffset } = defineProps<{
  profile: NodeProfile;
  base: string;
  revision: number;
  onSelect: (n: GraphNode) => void;
  offset: number;
  setOffset: (offset: number) => void;
}>();

const page = useLoad<Page<Peer>>(
  () =>
    offset ? query(base + '/peers', { node: profile.node.id, offset, limit: peerPageSize }) : null,
  () => revision,
);

const data = computed(() =>
  offset ? page.data : { items: profile.counterparties, total: profile.peerCount },
);
watch(data, result => {
  if (result && offset && offset >= result.total)
    setOffset(Math.max(0, Math.ceil(result.total / peerPageSize) - 1) * peerPageSize);
});
</script>

<template>
  <div class="profile-section">
    <h4>{{ profile.node.type === 'transaction' ? $t('Participants observés') : $t('Nœuds associés') }}</h4>
    <p class="profile-caption">{{ $t('Classés par nombre d’événements partagés.') }}</p>
    <ResourceStatus :source="page" loading="Chargement des nœuds…" />
    <template v-if="data">
      <p v-if="!data.items.length" class="profile-empty">{{ $t('Aucun autre nœud dans ces événements.') }}</p>
      <div class="peer-list">
        <button
          v-for="{ node, count } in data.items"
          :key="node.id"
          @click="onSelect(node)"
          :title="node.value"
        >
          <NodeMark :node="node" />
          <span>
            <b>{{ node.label || short(node.value) }}</b>
            <small>{{ $t(nodeType(node)) }} · {{ chains[node.chain].symbol }}</small>
          </span>
          <strong>{{ number(count) }}</strong>
          <Icon name="right" :size="13" />
        </button>
      </div>
      <Pagination
        :compact="true"
        :offset="offset"
        :total="data.total"
        :size="peerPageSize"
        :onChange="setOffset"
      />
    </template>
  </div>
</template>

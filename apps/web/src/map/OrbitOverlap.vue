<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import type { GraphNode } from '../../../../packages/core/model.ts';
import { revealStep } from '../../../../packages/core/map-view.ts';
import { nodeLabel } from '../locales/format.ts';
import Modal from '../ui/Modal.vue';

const { nodes, example, visual } = defineProps<{ nodes: GraphNode[]; example: boolean; visual?: boolean }>();
const emit = defineEmits<{ choose: [id: string]; close: []; frame: [ids: string[]] }>();
const query = shallowRef(''), limit = shallowRef(revealStep);
const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  return term ? nodes.filter(n => [nodeLabel(n, example), n.value, n.chain].some(s => s?.toLowerCase().includes(term))) : nodes;
});
</script>

<template>
  <Modal :title="visual ? 'Nœuds regroupés à ce zoom' : 'Nœuds superposés'" :close="() => emit('close')">
    <div class="orbit-choices">
      <input v-model="query" type="search" autofocus :aria-label="$t('Rechercher parmi les nœuds')" :placeholder="$t('Nom ou adresse')" @input="limit = revealStep" />
      <div v-if="visual" class="group-results">
        <span role="status">{{ matches.length.toLocaleString($region()) }} / {{ nodes.length.toLocaleString($region()) }} {{ $t('nœuds') }}</span>
        <button type="button" class="secondary small-button" :disabled="!matches.length"
          @click="emit('frame', matches.map(node => node.id))">{{ $t('Cadrer les résultats') }}</button>
      </div>
      <ul>
        <li v-for="node in matches.slice(0, limit)" :key="node.id">
          <button type="button" @click="emit('choose', node.id)">
            <strong>{{ nodeLabel(node, example) || node.value }}</strong>
            <small>{{ node.chain.toUpperCase() }} · {{ node.value }}</small>
          </button>
        </li>
      </ul>
      <span v-if="!matches.length" role="status">{{ $t('Aucun résultat') }}</span>
      <button v-if="matches.length > limit" type="button" @click="limit += revealStep">{{ $t('Afficher la suite') }}</button>
    </div>
  </Modal>
</template>

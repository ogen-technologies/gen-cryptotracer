<script setup lang="ts">
import { chains, short } from '../../../../packages/core/model.ts';
import type { CommonPattern, PairCommon } from '../../../../packages/core/flows.ts';
import { number } from '../api.ts';
import { nodeType } from '../../../../packages/core/inspection.ts';
import { translate } from '../locales/messages.ts';
import Pagination from '../ui/Pagination.vue';
import Icon from '../ui/Icon.vue';
import { pairPageSize } from './use-pair.ts';
import PairProof from './PairProof.vue';

defineProps<{ data: PairCommon; offset: number; a: string; b: string; hidden: ReadonlyMap<string,string> }>();
const emit = defineEmits<{
  page: [offset: number]; evidence: [id: string]; compare: [a: string,b: string]; locate: [id: string];
}>();
const types = {
  source: ['Source commune', 'A ← X → B'],
  target: ['Destinataire commun', 'A → X ← B'],
  ab: ['Relais potentiel', 'A → X → B'],
  ba: ['Relais potentiel', 'B → X → A'],
  adjacent: ['Contrepartie commune', 'A · X · B'],
};
function interval(p: CommonPattern) {
  const ms = p.second.proof.time - p.first.proof.time;
  if (ms < 1000) return number(ms) + ' ms';
  const days = Math.floor(ms / 86400000);
  return (days ? number(days) + ' ' + translate(days === 1 ? 'jour' : 'jours') + ' ' : '') +
    new Date(ms % 86400000).toISOString().slice(11,19);
}
</script>
<template>
  <h3>{{ $t('Contreparties communes') }} · {{ number(data.total) }}</h3>
  <p class="pair-info" v-if="!data.total">{{ $t('Aucune contrepartie commune dans cette sélection.') }}</p>
  <p class="pair-info" v-else>{{ $t('Un relais indique deux transferts successifs du même actif. Il ne prouve ni le trajet des fonds ni une propriété commune.') }}</p>
  <article v-for="item in data.items" :key="item.node.id" class="common-node">
    <div class="pair-row">
      <strong :title="item.node.value">{{ item.node.label || short(item.node.value) }}</strong>
      <button type="button" class="pair-link" @click="emit('locate',item.node.id)">
        <Icon :name="hidden.has(item.node.id) ? 'eyeOff' : 'target'" :size="14" />
        {{ $t(hidden.has(item.node.id) ? 'Ouvrir la fiche' : 'Localiser') }}
      </button>
    </div>
    <small>{{ chains[item.node.chain].name }} · {{ $t(nodeType(item.node)) }}
      <template v-if="item.node.label"> · {{ short(item.node.value) }}</template></small>
    <div v-for="p in item.patterns" :key="p.kind" class="pair-pattern">
      <div class="pair-row"><b>{{ types[p.kind][1] }}</b><span>{{ $t(types[p.kind][0]) }}</span></div>
      <small v-if="p.kind === 'ab' || p.kind === 'ba'">{{ $t('Délai le plus court observé') }} · {{ interval(p) }}</small>
      <PairProof :event="p.first" :direction="p.first.to.id === item.node.id ? (p.kind === 'ba' ? 'B → X' : 'A → X') : 'X → A'"
        @open="emit('evidence',$event)" />
      <PairProof :event="p.second" :direction="p.second.to.id === item.node.id ? 'B → X' : (p.kind === 'ba' ? 'X → A' : 'X → B')"
        @open="emit('evidence',$event)" />
    </div>
    <small>{{ $t('Tous les échanges avec cette contrepartie') }}</small>
    <div class="common-pivots">
      <button type="button" @click="emit('compare',a,item.node.id)">{{ $t('Comparer') }} A ↔ X · {{ number(item.eventsA) }}</button>
      <button type="button" @click="emit('compare',item.node.id,b)">{{ $t('Comparer') }} X ↔ B · {{ number(item.eventsB) }}</button>
    </div>
  </article>
  <Pagination compact :offset="offset" :size="pairPageSize" :total="data.total" :on-change="n => emit('page',n)" />
</template>

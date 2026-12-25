<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue';
import type { GraphNode } from '../../../../packages/core/model.ts';
import type { Bookmark } from '../../../../packages/core/bookmarks.ts';
import type { LayerTag } from '../../../../packages/core/node-tags.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';
import ResourceStatus from '../ui/ResourceStatus.vue';
import PanelSections from '../workspace/PanelSections.vue';
import Endpoint from './Endpoint.vue';
import PairScope from './PairScope.vue';
import PairSummary from './PairSummary.vue';
import PairActivity from './PairActivity.vue';
import PairBitcoin from './PairBitcoin.vue';
import PairCommon from './PairCommon.vue';
import { pairTabs, type PairView } from './pair-view.ts';
import { usePair } from './use-pair.ts';
import './pair.css';

type Side = 'a' | 'b';
const props = defineProps<{
  base: string; ready: boolean; revision?: number; statusRevision: string;
  nodes: GraphNode[]; marks: Bookmark[]; hidden: ReadonlyMap<string,string>; tags: Map<string, LayerTag[]>;
  value: PairView; locked: boolean;
  change: (patch: Partial<PairView>) => void;
  pick: (side: Side) => void; locate: (id: string) => void; compare: (a: string,b: string) => void;
  onEvidence: (id: string) => void; openFilters: () => void; setKind: (value: string) => void;
}>();
const emit = defineEmits<{ editing: [] }>();
const { scope, summary, activity, common, inspect, download, cancel, progress, error } = usePair(props);
const panelId = useId();
const editing = shallowRef<Side>();
const missing = () => !props.value.a ? 'a' : !props.value.b ? 'b' : undefined;
watch([() => props.value.a, () => props.value.b], () => { editing.value = missing(); }, { immediate: true });
function edit(side: Side, open: boolean) {
  editing.value = open ? side : missing();
  if (open) emit('editing');
}
function choose(side: Side, id: string) {
  const other = side === 'a' ? 'b' : 'a';
  editing.value = props.value[other] ? undefined : other;
  props.change({ [side]: id });
}
const detail = computed(() => summary.data);
const kind = computed(() => scope.value.get('kind') ?? '');
const active = computed(() => {
  if (props.value.tab === 'common') return common;
  if (props.value.tab === 'activity' && activity.path) return activity;
  return summary;
});
const stale = computed(() => props.revision !== undefined && active.value.data && active.value.data.revision !== props.revision);
</script>

<template>
  <section class="pair-sheet" :aria-label="$t('Flux entre deux points')">
    <div class="pair-header" :class="{ 'pair-editing': editing }">
      <div class="flow-endpoints">
        <Endpoint v-for="side in (['a','b'] as const)" :key="side" :name="side.toUpperCase()" :id="value[side]"
          :other="side === 'a' ? value.b : value.a" :base="base" :nodes="nodes" :marks="marks" :tags="tags"
          :editing="editing === side" :hidden="hidden" @pick="pick(side)" @locate="locate(value[side])"
          @edit="edit(side,$event)" @choose="choose(side,$event)" />
        <button v-if="!editing" type="button" class="pair-swap" :title="$t('Permuter A et B')"
          :aria-label="$t('Permuter A et B')" :disabled="value.a === value.b" @click="change({a:value.b,b:value.a})">
          <Icon name="swap" :size="17" />
        </button>
      </div>
      <template v-if="!editing">
        <div class="pair-tools">
          <PairScope :base="base" :params="value.params" :detail="detail" :kind="kind" :locked="locked"
            @filters="openFilters" @kind="setKind" />
          <button v-if="!progress" type="button" class="pair-export" :disabled="!detail" :title="$t('Bilan et toutes les preuves de la paire')"
            :aria-label="$t('Exporter la comparaison')" @click="download"><Icon name="download" :size="14" />{{ $t('Exporter') }}</button>
          <button v-else type="button" class="pair-export" @click="cancel">{{ $t('Annuler') }}</button>
        </div>
        <p v-if="progress" role="status">{{ $t('Export en cours…') }} {{ number(progress.count) }}{{ progress.total ? ' / ' + number(progress.total) : '' }}</p>
        <p v-if="error" role="alert">{{ $message(error) }}</p>
        <PanelSections :items="pairTabs" :active="value.tab" label="Sections de la comparaison" :panel-id="panelId"
          @select="tab => change({ tab })" />
      </template>
    </div>
    <div v-if="!editing" :id="panelId" class="pair-body" role="tabpanel" :aria-labelledby="panelId + '-' + value.tab">
      <p v-if="value.contextLink" class="pair-info">{{ $t('Le trait pointillé indique un lien de participation. Le bilan recense les échanges directs enregistrés entre les deux points.') }}</p>
      <p v-if="!ready || stale" class="pair-notice" role="status">{{ $t('Synchronisation avec la carte…') }}</p>
      <p v-if="detail?.coverage.gaps" class="pair-notice">{{ $t('Couverture partielle') }} · {{ number(detail.coverage.gaps) }} {{ $t('lacune(s)') }}</p>
      <ResourceStatus :source="active" loading="Lecture des preuves de la relation…" />
      <template v-if="value.tab === 'summary'">
        <PairSummary v-if="detail" :d="detail" :kind="kind" :locked="locked" :asset-offset="value.assetOffset ?? 0" :revision="revision"
          @inspect="inspect" @transfers="setKind('transfer')" @assets="assetOffset => change({assetOffset})"
          @common="change({tab:'common'})" />
      </template>
      <template v-else-if="value.tab === 'activity'">
        <PairActivity v-if="!detail?.bitcoin?.shared || detail.pair.events" :data="activity.data" :detail="detail"
          :filter="value.filter" :offset="value.offset" @filter="inspect" @page="offset => change({ offset })" @evidence="onEvidence" />
        <PairBitcoin v-if="detail?.bitcoin?.shared" :btc="detail.bitcoin" :a="value.a" :btc-offset="value.btcOffset"
          :on-evidence="onEvidence" @page="btcOffset => change({btcOffset})" />
      </template>
      <p v-else-if="value.a === value.b" class="pair-info">{{ $t('Choisissez deux points distincts pour chercher des contreparties communes.') }}</p>
      <PairCommon v-else-if="common.data" :data="common.data" :offset="value.commonOffset" :a="value.a" :b="value.b"
        :hidden="hidden" @page="commonOffset => change({ commonOffset })" @evidence="onEvidence" @compare="compare" @locate="locate" />
    </div>
  </section>
</template>

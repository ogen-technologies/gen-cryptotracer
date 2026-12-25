<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue';
import type { Asset } from '../../../../packages/core/model.ts';
import { chains, short } from '../../../../packages/core/model.ts';
import { assetKey, type FlowAsset, type FlowAmountFilter, type FlowPeriod } from '../../../../packages/core/flows.ts';
import type { ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { number } from '../api.ts';
import { regionalLocale, translate } from '../locales/messages.ts';
import Icon from '../ui/Icon.vue';
import FlowAmountControl from './FlowAmountControl.vue';
import FlowAssetPicker from './FlowAssetPicker.vue';
import FlowPeriodControl from './FlowPeriod.vue';
import FlowSpectrum from './FlowSpectrum.vue';
import { isFilteredRange, type FlowMetric, type FlowRange } from './flow-view.ts';
import { assetLabel } from './pair-view.ts';
import { useAtlasServices } from '../providers/composables.ts';
import type { MapView } from './layout.ts';

type Editor = 'assets' | 'spectrum' | 'amount' | 'period';
const props = defineProps<{
  reduced: boolean;
  view: MapView;
  assets: Asset[];
  selectedAssets: FlowAsset[];
  path?: string;
  revision?: number;
  period?: FlowPeriod;
  amountFilter?: FlowAmountFilter;
  walletCount?: number;
  asset: string; manualAsset: boolean; locked: boolean;
  updating: boolean; settling: boolean;
  rangePending: boolean;
  error?: string;
  playing: boolean;
  replaySelection?: ReplayOrigin;
  preparing: boolean;
  launchDisabled: boolean;
  replayError: string;
}>();
const metric = defineModel<FlowMetric>('metric', { required: true });
const showIsolated = defineModel<boolean>('showIsolated', { required: true });
const range = defineModel<FlowRange>('range', { required: true });
const replayMode = defineModel<'period' | 'transaction'>('replayMode', { required: true });
const emit = defineEmits<{
  expand: [open: boolean];
  amount: [value?: FlowAmountFilter];
  scopeAssets: [assets: FlowAsset[]];
  period: [value?: FlowPeriod];
  retry: []; catalog: [assets: Asset[]]; asset: [key: string]; follow: []; lock: [];
  launch: [];
  cancel: [];
}>();
const id = useId();
const panel = shallowRef<HTMLElement>();
const periodTrigger = shallowRef<HTMLButtonElement>();
const launcher = shallowRef<HTMLButtonElement>();
const open = shallowRef(true);
const expanded = computed(() => open.value && !props.reduced);
watch(expanded, value => {
  const element = panel.value;
  if (!value && element?.contains(document.activeElement))
    element.querySelector<HTMLButtonElement>('.flow-heading')?.focus({ preventScroll: true });
});
function expand(value: boolean) {
  open.value = value;
  emit('expand', value);
}
const editor = shallowRef<Editor>();
const { useLoad } = useAtlasServices();
const catalogPath = computed(() => props.path?.split('?')[0]);
const openedCatalog = shallowRef<string>(), catalogRevision = shallowRef(0), retry = shallowRef(0);
const needsCatalog = computed(() => expanded.value && (editor.value === 'assets' || editor.value === 'amount' || metric.value === 'volume') || !!props.amountFilter);
watch([catalogPath, needsCatalog, () => expanded.value && editor.value], ([path, needed]) => {
  if (needed) {
    openedCatalog.value = path;
    catalogRevision.value = props.revision ?? 0;
  } else if (openedCatalog.value !== path) openedCatalog.value = undefined;
}, { immediate: true });
const catalog = useLoad<Asset[]>(() => openedCatalog.value && openedCatalog.value === catalogPath.value
  ? openedCatalog.value + '/assets' : null, () => catalogRevision.value + '/' + retry.value);
watch(() => catalog.data, list => { if (list) emit('catalog', list); });
const available = computed(() => {
  const list = catalog.data;
  if (!list) return props.assets;
  const indexed = new Map(list.map(a => [assetKey(a), a]));
  for (const a of props.assets) if (!indexed.has(assetKey(a))) indexed.set(assetKey(a), a);
  return [...indexed.values()];
});
const symbol = (key: string) => available.value.find(a => assetKey(a) === key)?.symbol ?? '';
const scopedAssets = computed(() => {
  const keys = new Set(props.selectedAssets.map(assetKey));
  return keys.size ? available.value.filter(a => keys.has(assetKey(a))) : available.value;
});
const transferRule = computed(() => props.amountFilter?.basis === 'transfer' ? props.amountFilter : undefined);
const transferSymbol = computed(() => {
  const f = transferRule.value;
  return f ? symbol(assetKey({ id: f.asset, tokenId: f.tokenId })) || f.asset : '';
});
const measureSymbol = computed(() => metric.value === 'volume' ? symbol(props.asset) : '');
const scopeCount = computed(() => Number(!!props.period) + Number(!!props.amountFilter) + Number(!!props.selectedAssets.length));
const scopeLabel = computed(() => scopeCount.value ? scopeCount.value + ' ' +
  translate(scopeCount.value === 1 ? 'filtre actif' : 'filtres actifs') : '');
const scopeSummary = computed(() => {
  if (expanded.value) return '';
  const { selectedAssets: selected } = props;
  const label = selected.length === 1 ? symbol(assetKey(selected[0])) || '1 ' + translate('actif')
    : selected.length ? number(selected.length) + ' ' + translate('actifs') : '';
  return [label, props.amountFilter && translate('Montant'), props.period && translate('Période'),
    isFilteredRange(range.value) && translate('Spectre ciblé')].filter(Boolean).join(' · ');
});
const periodText = computed(() => {
  if (!props.period) return translate('Tout l’historique');
  const { from, to } = props.period;
  const format = new Intl.DateTimeFormat(regionalLocale(), {
    timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    ...((from % 1000 || to % 1000) ? { fractionalSecondDigits: 3 as const } : {}),
  });
  return format.formatRange(from, to) + ' UTC';
});
const periodSummary = computed(() => {
  if (!props.period) return periodText.value;
  const { from, to } = props.period;
  const sameDay = new Date(from).toISOString().slice(0, 10) === new Date(to).toISOString().slice(0, 10);
  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(to - from < 60000 ? { second: '2-digit' } : {}) }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  const format = new Intl.DateTimeFormat(regionalLocale(), { ...options, timeZone: 'UTC' });
  return format.formatRange(from, to) + (sameDay ? ' UTC' : '');
});
const needsJournal = computed(() => replayMode.value === 'transaction' && !props.replaySelection);
function toggle(which: Editor) {
  editor.value = editor.value === which ? undefined : which;
}
function closeEditor(restore?: HTMLButtonElement) {
  const trigger = restore ?? panel.value?.querySelector<HTMLButtonElement>('[data-flow-editor][aria-expanded="true"]');
  editor.value = undefined;
  // Let the browser reveal the control in the scrollable panel after the
  // editor has released its height, especially on short phone screens.
  void nextTick(() => trigger?.focus());
}
function escape(event: KeyboardEvent) {
  if (!expanded.value || !editor.value || event.defaultPrevented) return;
  event.stopPropagation();
  event.preventDefault();
  closeEditor();
}
function reveal(which?: Editor) {
  expand(true);
  editor.value = which;
}
function focusLaunch() {
  void nextTick(() => launcher.value?.focus());
}
function measure(event: Event) {
  metric.value = (event.target as HTMLSelectElement).value as FlowMetric;
}
function clearScope() {
  emit('amount', undefined);
  emit('period', undefined);
  closeEditor(periodTrigger.value);
}
defineExpose({ reveal, focusLaunch });
</script>

<template>
  <section ref="panel" class="flow-toolbar" :data-editor="expanded ? editor : undefined" :data-settling="settling || undefined" :aria-label="$t('Mesure des flux')" :aria-busy="updating"
    @keydown.esc="escape">
    <button type="button" class="flow-heading" :aria-expanded="expanded" :aria-controls="id"
      :aria-describedby="scopeLabel || scopeSummary ? id + '-filters ' + id + '-count' : id + '-count'"
      :aria-label="$t(expanded ? 'Réduire le panneau Flux' : 'Ouvrir le panneau Flux')" @click="expand(!expanded)">
      <span class="flow-heading-icon" :data-busy="updating" :title="updating ? $t('Actualisation des flux…') : undefined">
        <Icon name="activity" :size="17" /><i aria-hidden="true" />
        <span v-if="updating" class="visually-hidden">{{ $t('Actualisation des flux…') }}</span>
      </span>
      <strong>{{ $t('Flux') }}</strong>
      <span v-if="scopeLabel || scopeSummary" :id="id + '-filters'" class="flow-scope-count" :title="scopeSummary || scopeLabel">
        <span v-if="scopeLabel">{{ scopeLabel }}</span>
        <span v-if="scopeSummary">{{ scopeSummary }}</span>
      </span>
      <small :id="id + '-count'" class="flow-heading-count">{{ settling ? '…' : number(view.available) }} {{ $t(view.available === 1 ? 'lien' : 'liens') }}</small>
      <Icon name="down" :size="14" />
    </button>
    <div v-show="expanded" :id="id" class="flow-body">
      <FlowAssetPicker :selected="selectedAssets" :assets="available" :open="!playing && editor === 'assets'" :locked="playing" :loaded="!!catalog.data" :error="catalog.error"
        @toggle="toggle('assets')" @change="emit('scopeAssets', $event)" @retry="retry++" />
      <template v-if="!playing">
        <div class="flow-measurements">
          <label class="flow-field">{{ $t('Mesure des liens') }}
            <select :value="metric" :aria-label="$t('Mesure des liens')" @change="measure">
              <option value="transactions">Transactions</option>
              <option value="volume">{{ $t('Montant cumulé') }}</option>
            </select>
          </label>
          <div v-if="metric === 'volume'" class="flow-asset-field"><label class="flow-field">{{ $t('Actif des flux') }}
            <select :value="asset" @change="emit('asset', ($event.target as HTMLSelectElement).value)" :aria-label="$t('Actif des flux')">
              <option value="">{{ $t('Choisir un actif') }}</option>
              <option v-for="a in scopedAssets" :key="assetKey(a)" :value="assetKey(a)">{{ assetLabel(a) }}</option>
            </select>
          </label>
            <button v-if="transferRule && manualAsset" type="button" class="flow-follow" @click="emit('follow')">
              {{ $t('Colorer en') }} {{ transferSymbol }} · {{ $t('Suivre le filtre') }}</button>
            <small v-else-if="transferRule" class="flow-follow">{{ $t('Suit l’actif du transfert') }}</small>
          </div>
          <FlowSpectrum :open="editor === 'spectrum'" :range="range" :metric="metric" :scale="view.scale"
            :locked="locked" :stats="view.flowStats" @lock="emit('lock')" :extent="view.flowExtent" :matched="view.flowMatches ?? 0" :updating="rangePending"
            @change="range = $event" @toggle="toggle('spectrum')" />
        </div>
        <div v-if="error" class="flow-feedback" role="alert">{{ $message(error) }}
          <button type="button" @click="emit('retry')">{{ $t('Réessayer') }}</button>
        </div>
        <div v-else-if="view.flowStats && (metric === 'volume' && asset || isFilteredRange(range))" class="flow-results">
          <span><i class="flow-key measured" /><template v-if="view.flowStats.measured === 0 && measureSymbol">
            0 {{ $t('lien mesurable en') }} {{ measureSymbol }}</template><template v-else>{{ view.flowMatches }} {{ $t('dans le spectre') }}</template></span>
          <span v-if="isFilteredRange(range)"><i class="flow-key outside" />{{ view.flowStats.measured - (view.flowMatches ?? 0) }} {{ $t('hors spectre') }}</span>
          <span><i class="flow-key unknown" />{{ view.available - view.flowStats.measured }} {{ $t('sans mesure') }}</span>
          <small v-if="view.canSimplify && view.flowStats.drawnMatches !== view.flowMatches">
            {{ view.flowStats.drawnMatches }} / {{ view.flowMatches }} {{ $t('liens ciblés dessinés') }}
          </small>
        </div>
        <small v-if="!settling && !error && scopeCount && view.flowStats && !view.available && !view.flowStats.playable" class="flow-feedback" role="status">
          {{ $t('Aucun lien pour ces critères.') }}
        </small>
        <section v-if="path" class="flow-scope" :aria-label="$t('Limiter la vue')">
          <div class="flow-section-heading">
            <span>{{ $t('Limiter la vue') }}</span>
            <button v-if="period && amountFilter" type="button" @click="clearScope">{{ $t('Effacer les deux filtres') }}</button>
          </div>
          <div class="flow-scope-controls">
            <FlowAmountControl :scope="JSON.stringify([catalogPath, selectedAssets])" :ready="!!catalog.data" :load-error="catalog.error" @retry="retry++" :preferred="asset" :assets="scopedAssets" :open="editor === 'amount'"
              :filter="amountFilter" @toggle="toggle('amount')" @close="closeEditor"
              @apply="emit('amount', $event)" />
            <div class="scope-field period-field" :class="{ applied: period }">
              <button ref="periodTrigger" type="button" class="scope-trigger" data-flow-editor :aria-expanded="editor === 'period'"
                :aria-controls="id + '-period'" :aria-describedby="id + '-period-text'" :aria-label="$t('Période')"
                :title="periodText" @click="toggle('period')">
                <Icon name="time" :size="16" /><span><b>{{ $t('Période') }}</b>
                  <small>{{ periodSummary }}</small><span :id="id + '-period-text'" class="visually-hidden">{{ periodText }}</span></span><Icon name="down" :size="12" />
              </button>
              <button v-if="period" type="button" class="scope-clear" :aria-label="$t('Rétablir tout l’historique')"
                :title="$t('Rétablir tout l’historique')" @click="emit('period', undefined); periodTrigger?.focus({ preventScroll: true })">
                <Icon name="close" :size="13" />
              </button>
            </div>
            <FlowPeriodControl v-if="editor === 'period'" :id="id + '-period'" class="flow-editor"
              :path="path" :revision="revision" :period="period" @change="emit('period', $event)" />
          </div>
          <div v-if="amountFilter?.basis === 'wallets' && walletCount !== undefined" class="wallet-key">
            <small><i aria-hidden="true" />{{ walletCount }} {{ $t(walletCount === 1 ? 'wallet dans les bornes' : 'wallets dans les bornes') }}</small>
            <label v-if="view.flowStats?.isolated || showIsolated"><input v-model="showIsolated" type="checkbox" />
              {{ $t('Afficher les wallets sans mouvement') }} ({{ view.flowStats?.isolated ?? 0 }})</label>
          </div>
        </section>
        <div class="flow-replay-setup">
          <label class="flow-field">{{ $t('Relecture') }}
            <select v-model="replayMode" :aria-label="$t('Point de départ de la relecture')">
              <option value="period">{{ $t('Début de la période') }}</option>
              <option value="transaction">{{ $t('Transaction sélectionnée') }}</option>
            </select>
          </label>
          <button v-if="preparing" type="button" class="flow-launch" @click="emit('cancel')">{{ $t('Annuler') }}</button>
          <button v-else ref="launcher" type="button" class="flow-launch" :disabled="launchDisabled" @click="emit('launch')">
            <Icon :name="needsJournal ? 'activity' : 'play'" :size="14" />
            {{ $t(needsJournal ? 'Choisir dans le journal' : replayMode === 'period' ? 'Rejouer cette vue' : 'Rejouer depuis la sélection') }}
          </button>
          <small v-if="preparing" role="status">{{ $t('Préparation de la chronologie…') }}</small>
          <small v-else-if="replayMode === 'transaction' && replaySelection" :title="replaySelection.tx">
            {{ chains[replaySelection.chain].name }} · {{ short(replaySelection.tx) }}<template v-if="replaySelection.evidence"> · {{ replaySelection.evidence.position }}</template>
          </small>
          <small v-if="replayError" role="alert">{{ $message(replayError) }}</small>
        </div>
      </template>
      <slot v-else name="player" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { language, translate } from '../locales/messages.ts';
import { computed, shallowRef, watch, nextTick, onMounted, onBeforeUnmount, useId, type CSSProperties } from 'vue';
import {
  kinds, short,
  kindNames,
  chains,
  type GraphNode, type Graph, type Asset,
} from '../../../../packages/core/model.ts';
import Icon from '../ui/Icon.vue';
import { colors, networks, glyphNames, visibleGraph, type Layout, type MapView } from './layout.ts';
import {
  describeGroups,
  mapGroupId,
  revealStep,
  type MapGroup,
  type MapMode,
  type MapDates,
} from '../../../../packages/core/map-view.ts';
import { useMapUnfold } from './use-map-unfold.ts';
import Navigator from './Navigator.vue';
import MapSignals from './MapSignals.vue';
import { projectBookmarks, projectSignals, signalLocator } from './signals.ts';
import { number } from '../api.ts';
import {
  assetKey,
  emptyPair,
} from '../../../../packages/core/flows.ts';
import { orbitLayout } from './orbit.ts';
import { useOrbitBranches, type OrbitVisit } from './use-orbit-branches.ts';
import OrbitBranchBar from './OrbitBranchBar.vue';
import OrbitOverlap from './OrbitOverlap.vue';
import { noSynthesis } from './visual-density.ts';
import { nodeLabel } from '../locales/format.ts';
import { prepareFlows, fullFlowRange, isFilteredRange, type FlowMetric, type FlowRange } from './flow-view.ts';
import FlowPanel from './FlowPanel.vue';
import FlowPlayback from './FlowPlayback.vue';
import { useFlowReplay } from './use-flow-replay.ts';
import { upperBound, type ReplayLink } from './replay-index.ts';
import type { FlowMap } from '../../../../packages/core/flows.ts';
import type { ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { useProjectPositions } from './use-project-positions.ts';
import type { PositionChange } from '../../../../packages/core/project-layout.ts';
import PlanSpacing from './PlanSpacing.vue';
import ArrangementPanel from './ArrangementPanel.vue';
import MapDisplayTools from './MapDisplayTools.vue';
import { timeAxisLabels } from './time-axis.ts';

import { unpackWeights, type WeightOptions } from './flow-packet.ts';
import { useMapLayout } from './use-layout.ts';
import { createMapRenderer } from './renderer.ts';
import { useMapSpace, type MapSpace } from './use-map-space.ts';
import type { MapTool } from '../workspace/use-panels.ts';
import { useMapRenderer } from './use-map-renderer.ts';
import type { MapDisplay, Props } from './map-props.ts';
import { filterCapturedLinks } from './link-family.ts';
import { withoutHiddenNodes } from './node-visibility.ts';
import { useAtlasServices } from '../providers/composables.ts';
const {
  createLayoutWorker, readReplay, useLoad, archive: offline,
  views: { readCaseView, rememberCase },
} = useAtlasServices();
const {
  graph: sourceGraph, graphPath, dateRevision, anchors, projectId, layoutRevision, organizerDock,
  display, hiddenNodes,
  flows = false,
  flowSnapshot, flowPath, flowAssets = [], onFlowAssets, period, amountFilter, onAmountFilter, liveRevision, onPeriod, onReplay, onEvidence, replayHold,
  replayRequest, replaySelection, onChooseReplay,
  onFlows, flowSettingsRequest,
  countRevision,
  example = false,
  activity,
  marks,
  tags,
  onLocate,
  suspended = false,
  archived,
  root,
  selected,
  pathView,
  kind,
  setKind,
  caseId,
  navigator, navigatorSection, hasDocks, retainNavigator,
  onNavigator,
  panelLayout,
  picking,
  onPick,
  onPair,
  onHighlight,
  onClearSelection,
  onNode,
  request,
  refreshing,
  detail,
  onDetail,
  onStageDetail,
  pending,
  error,
  onRetry,
  onOverview,
  onPath,
  onGroupTable,
  previous,
  next,
  onMove,
} = defineProps<Props>();

const emit = defineEmits<{
  arranging: [value: boolean];
  workspaceResize: [size: MapSpace];
  prioritize: [tool?: MapTool];
  changeDisplay: [patch: Partial<MapDisplay>];
  replayHandled: [];
  flowScope: [query?: string];
}>();
const toolbarStrip = shallowRef<HTMLDivElement | null>(null);
const footer = shallowRef<HTMLDivElement | null>(null);
const safeArea = shallowRef<HTMLDivElement | null>(null);
const host = shallowRef<HTMLDivElement | null>(null);
const base = shallowRef<HTMLCanvasElement | null>(null);
const overlay = shallowRef<HTMLCanvasElement | null>(null);
const hint = shallowRef<HTMLOutputElement | null>(null);
const mini = shallowRef<HTMLCanvasElement | null>(null);
const api = shallowRef<ReturnType<typeof createMapRenderer> | null>(null);
const initialView = readCaseView(caseId);
const flat = shallowRef(initialView.projection === 'plan');
const planLayout = shallowRef(initialView.planLayout);
const chronological = computed(() => flat.value && planLayout.value === 'chronology');
const timeKeyId = useId();
const planSpacing = shallowRef(initialView.planSpacing);
const planVerticalSpacing = shallowRef(initialView.planVerticalSpacing);
const pan = shallowRef(false);
const guide = shallowRef(false);
const filters = shallowRef(false);
const tree = shallowRef(false);
const branchVisits = shallowRef<OrbitVisit[]>([]);
const allLinks = computed(() => display.density !== 'essential' || branchVisits.value.length > 0);
const linkFamily = computed(() => display.linkFamily);
// Choosing an endpoint temporarily exposes the nodes, then restores the investigator's preference.
const visibleDisplay = computed(() => picking && !display.nodes ? { ...display, nodes: true } : display);
const active = shallowRef('');
const metric = shallowRef<FlowMetric>('transactions');
const asset = shallowRef('');
const manualAsset = shallowRef(false);
const locked = shallowRef<[string, string]>();
const showIsolated = shallowRef(false);
const transferKey = computed(() => amountFilter?.basis === 'transfer'
  ? assetKey({ id: amountFilter.asset, tokenId: amountFilter.tokenId }) : '');
watch([transferKey, metric, manualAsset], ([key, measure, manual]) => {
  if (key && measure === 'volume' && !manual) asset.value = key;
}, { immediate: true, flush: 'sync' });
function chooseAsset(key: string) {
  manualAsset.value = !!key;
  asset.value = key || transferKey.value;
}
function followTransfer() {
  manualAsset.value = false;
  asset.value = transferKey.value;
}
const range = shallowRef<FlowRange>(fullFlowRange);
const renderRange = shallowRef<FlowRange>(fullFlowRange);
const filteredFlows = computed(() => flows && isFilteredRange(range.value));
// Move the handles immediately; batch a continuous drag before uploading new link buffers.
let rangeTimer: ReturnType<typeof setTimeout> | undefined;
let lastRangeUpdate = -Infinity;
function applyRange() {
  clearTimeout(rangeTimer);
  rangeTimer = undefined;
  lastRangeUpdate = performance.now();
  renderRange.value = range.value;
}
watch(range, (next) => {
  const delay = 64 - (performance.now() - lastRangeUpdate);
  if (!isFilteredRange(next) || delay <= 0) applyRange();
  else rangeTimer ??= setTimeout(applyRange, delay);
}, { flush: 'sync' });
watch([metric, asset], () => { range.value = fullFlowRange; locked.value = undefined; }, { flush: 'sync' });
watch(() => flows, enabled => { if (enabled && !locked.value) range.value = fullFlowRange; }, { flush: 'sync' });
onBeforeUnmount(() => clearTimeout(rangeTimer));
const capture = shallowRef<{
  graph: Graph; data: FlowMap; path: string; options: WeightOptions; range: FlowRange; dates?: MapDates;
}>();
const frozenView = shallowRef<MapView>();
const flowControls = shallowRef<InstanceType<typeof FlowPanel>>();
watch(() => flowSettingsRequest, () => {
  if (flows) flowControls.value?.reveal();
}, { flush: 'post' });
const replayMode = shallowRef<'period' | 'transaction'>('period');
const placement=useProjectPositions(()=>projectId,()=>layoutRevision??0);
const organizing = defineModel<boolean>('organizing', { required: true });
const moving=shallowRef(false), chosenNodes=shallowRef<string[]>([]);
const selectionSeeds = shallowRef<string[]>([]), additiveSelection = shallowRef(false);
const placementMode = computed(() => flat.value ? 'plan' : 'orbit');
const organizeButton = shallowRef<HTMLButtonElement>();
function closeOrganizer() {
  if (!organizing.value) return;
  organizing.value = false;
  void nextTick(() => organizeButton.value?.focus({ preventScroll: true }));
}
async function place(changes:PositionChange[]) {
  if (chronological.value) return;
  const ok=await placement.save(flat.value?'plan':'orbit',changes);
  if(!ok) api.value?.restorePositions();
}
const graph = computed(() => {return capture.value?.graph ?? (anchors ? {...sourceGraph,anchors} : sourceGraph);});
const sourceFlow = computed(() => capture.value?.data ?? flowSnapshot);
const viewPeriod = computed(() => capture.value ? capture.value.data.period : period);
const catalogAssets = shallowRef<Asset[]>([]);
watch(() => flowPath?.split('?')[0], () => { catalogAssets.value = []; });
const selectedAsset = computed<Asset | undefined>(previous => {
  const key = asset.value;
  const found = sourceFlow.value?.assets.find(a => assetKey(a) === key) ?? catalogAssets.value.find(a => assetKey(a) === key);
  if (previous && assetKey(previous) === key && (!found || previous.symbol === found.symbol && previous.decimals === found.decimals))
    return previous;
  return found;
});
const availableAssets = computed(() => {
  const assets = sourceFlow.value?.assets ?? [], chosen = selectedAsset.value;
  return chosen && !assets.some(a => assetKey(a) === assetKey(chosen)) ? [chosen,...assets] : assets;
});
watch(() => flowAssets, assets => {
  const keys = assets.map(assetKey);
  if (keys.length && !keys.includes(asset.value)) {
    manualAsset.value = false;
    asset.value = keys[0];
  }
  locked.value = undefined;
  range.value = fullFlowRange;
}, { immediate: true });
watch([metric, availableAssets], ([measure, assets]) => {
  if (measure === 'volume' && !asset.value && !transferKey.value && assets.length === 1) asset.value = assetKey(assets[0]);
}, { immediate: true });
const replay = useFlowReplay({
  hold: replayHold,
  worker: createLayoutWorker,
  read: readReplay,
  header: ({ snapshot }) => {
    if (snapshot && capture.value) {
      const { topology: graph, ...data } = snapshot;
      capture.value = { ...capture.value, graph:{...graph,anchors:capture.value.graph.anchors}, data, dates: undefined };
    }
  },
  scope: async signal => {
    await nextTick();
    await new Promise<void>((resolve, reject) => {
      const current = () => ready.value && !!flowData.value && flowData.value === capture.value?.data && !rangePending.value;
      if (current()) return resolve();
      const cancel = () => { unwatch(); reject(new DOMException('Aborted', 'AbortError')); };
      const unwatch = watch(current, yes => {
        if (yes) {
          unwatch();
          signal.removeEventListener('abort', cancel);
          resolve();
        }
      });
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
    const base = weighted.value;
    const links = base.links.filter(l => l.flow?.replayable).map((l, replayIndex) => ({
      ...l, replayIndex,
      flow: { ...l.flow!, arrows: 0, label: translate('Total de la période') + ' · ' + l.flow!.label },
    }));
    frozenView.value = { ...base, links, spectrumNodes: undefined, available: links.length, canSimplify: false };
    return {
      nodes: topology.value.nodes.length,
      transactionNodes: topology.value.nodes
        .filter(n => n.data.type === 'transaction')
        .map(n => [n.data.id, n.index] as [string, number]),
      links: links.map(l => [l.data.from, l.data.to, l.a, l.b] as ReplayLink),
    };
  },
  release: () => {
    frozenView.value = undefined;
    capture.value = undefined;
    onReplay?.(false);
  },
  onProof: (id, leg) => onEvidence?.(id, leg),
});
function startReplay(origin?: ReplayOrigin) {
  const frame = mapLayout.frame, style = frame?.style;
  if (!frame || !style?.path || !flowData.value || pending || rangePending.value) return;
  if (origin?.time && period && (origin.time < period.from || origin.time > period.to)) {
    exitReplay();
    replay.error = 'Cette transaction est hors de la période choisie.';
    flowControls.value?.reveal('period');
    return;
  }
  if (!weighted.value.flowStats?.playable || (metric.value === 'volume' && !selectedAsset.value)) {
    if (origin) {
      exitReplay();
      replay.error = 'Aucun mouvement daté de cette sélection dans la vue. Vérifiez la période, le spectre et les filtres de flux.';
    }
    return;
  }
  const measuredAsset = style.options.metric === 'volume' ? selectedAsset.value : undefined;
  if (style.options.metric === 'volume' && !measuredAsset) return;
  // The graph on screen can be a whole worker frame behind the live case.
  // Freeze its geometry, query and weights together before requesting the collection pause.
  capture.value = { ...style, graph: frame.graph, dates: frame.dates, options: { ...style.options, all: true, family: 'both' } };
  frozenView.value = undefined;
  expansion.cancel();
  const [base, search] = style.path.split('?'), params = new URLSearchParams(search);
  const point = /^\/runs\/([^/]+)\//.exec(base)?.[1];
  const captured = point ? [point] : frame.graph.anchors?.map(a => a.id);
  if (projectId && captured && base.includes('/atlas/')) params.set('capturePoints',captured.join(','));
  onReplay?.(true, captured);
  params.set('graphRevision', String(style.data.revision));
  if (origin?.time) params.set('startAt', String(origin.time));
  if (measuredAsset) {
    params.set('asset', measuredAsset.id);
    if (measuredAsset.tokenId !== undefined) params.set('tokenId', measuredAsset.tokenId);
  }
  flowControls.value?.reveal();
  void replay.start(base + '/replay?' + params, style.data.period, origin);
}
function exitReplay() {
  if (replay.phase !== 'idle' || replay.error) replay.stop();
}
watch([() => flows, () => suspended], ([enabled, hidden]) => {
  if (!enabled || hidden) exitReplay();
});

const target = shallowRef<
  | {
      id: string;
      group?: boolean;
      select?: boolean;
      previous?: Set<string>;
    }
  | undefined
>();

onMounted(() => {
  watch(
    [() => request],
    () => {
      if (!request) return;
      if (!capture.value && !request.preserveFilters) resetFilters();
      if (branches.scene.value && !visibleNodes.value.has(request.id)) branches.clear();
      target.value = { id: request.id };
    },
    { immediate: true, flush: 'post' },
  );
});

onMounted(() => {
  watch(
    [() => caseId, flat, planLayout],
    () => {
      if (!archived) rememberCase(caseId, { projection: flat.value ? 'plan' : 'orbit', planLayout: planLayout.value });
    },
    { immediate: true, flush: 'post' },
  );
});

const groups = computed(() => {
  const pointNames = new Map(anchors?.map(a => [a.id,a.name]));
  return describeGroups(graph.value.nodes,root).map(g=>({...g,pointName:pointNames.get(g.id.split(':')[4])}));
});
const local = computed(() => !pathView && !!detail.near);
const anchor = computed(() => local.value ? detail.near! : selected);
const viewScope = computed(() => capture.value?.options ?? {
  selection: anchor.value,
  kind,
  local: local.value,
  tree: tree.value,
});
const weightOptions = computed<WeightOptions>(() => capture.value?.options ?? ({
  ...viewScope.value,
  metric: metric.value,
  asset: asset.value,
  all: allLinks.value,
  family: linkFamily.value,
  lang: language.value,
  locked: locked.value, showIsolated: showIsolated.value, assetInfo: selectedAsset.value,
}));
const styling = computed(() => flows && sourceFlow.value
  ? { path: capture.value?.path ?? flowPath ?? '', data: sourceFlow.value, options: weightOptions.value,
      range: capture.value?.range ?? renderRange.value } : undefined);
const planRevision = shallowRef(0);
const planScope = computed(() => {
  const query = new URLSearchParams(graphPath?.split('?')[1]);
  return JSON.stringify([query.get('mode'), query.get('groups'), planRevision.value]);
});
const dateRetry = shallowRef(0);
const dateRead = useLoad<MapDates>(
  () => chronological.value && !suspended && !archived && !capture.value?.dates && graphPath
    ? graphPath.replace(/\/graph(?=\?|$)/, '/graph/dates') : null,
  () => [capture.value?.data.revision ?? [dateRevision, flowSnapshot?.revision ?? sourceGraph.graphRevision, countRevision].join('/'),
    dateRetry.value].join('/'),
);
const dates = computed<MapDates | undefined>(previous => {
  const next = chronological.value ? capture.value?.dates ?? graph.value.activityDates ?? dateRead.data : undefined;
  if (previous === next) return previous;
  if (previous && next && previous.length === next.length &&
      next.every(([id, stamp], i) => previous[i][0] === id && previous[i][1] === stamp)) return previous;
  return next;
});
const mapLayout = useMapLayout(() => graph.value, () => root, createLayoutWorker, () => styling.value, () => planScope.value, () => dates.value);
function reflowPlan() {
  planRevision.value++;
  target.value = { id: '' };
}
const topology = computed(() => mapLayout.layout);
function navigatorNode(id: string) {
  const { index, nodes } = topology.value;
  const i = index.get(id);
  return i === undefined ? undefined : nodes[i].data;
}
const ready = computed(() => mapLayout.ready);
const layout = computed(() => {
  if (!flat.value) return orbitLayout(topology.value);
  if (chronological.value && dates.value && mapLayout.frame?.chronological) return mapLayout.frame.chronological;
  return topology.value;
});
const flowData = computed(() => {
  const applied = mapLayout.frame?.style;
  return styling.value && applied?.options === weightOptions.value && applied.path === styling.value.path &&
    JSON.stringify(applied.data.selectedAssets ?? []) === JSON.stringify(flowAssets) &&
    JSON.stringify(applied.data.amountFilter) === JSON.stringify(amountFilter) && applied.data.period?.from === viewPeriod.value?.from && applied.data.period?.to === viewPeriod.value?.to ? applied.data : undefined;
});
const allCandidates = computed(() => !!archived || !!flows || allLinks.value);
const topologyFamily = computed(() => flows && !archived ? 'both' : linkFamily.value);
const structural = computed(() => {
  void countRevision;
  const o = viewScope.value;
  return visibleGraph(topology.value, o.kind, o.selection, o.local, o.tree, allCandidates.value, topologyFamily.value);
});
const prepared = computed(() => {
  const data = flowData.value;
  return data ? prepareFlows(topology.value, structural.value, data, weightOptions.value) : undefined;
});
const weighted = computed(() => {
  const data = flowData.value;
  if (!data) return flows && linkFamily.value !== 'both' ? filterCapturedLinks(structural.value, linkFamily.value) : structural.value;
  const packet = mapLayout.frame?.weights;
  const o = weightOptions.value;
  return packet ? unpackWeights(topology.value, structural.value, data, packet)
    : prepared.value!(capture.value?.range ?? renderRange.value, o.all, o.local);
});
const rangePending = computed(() => mapLayout.frame?.style?.range !== (capture.value?.range ?? range.value));
const captureReady = computed(() => !!flowData.value && !rangePending.value && !pending);
const needsJournal = computed(() => replayMode.value === 'transaction' && !replaySelection);
const launchDisabled = computed(() => {
  if (needsJournal.value) return false;
  if (!captureReady.value) return true;
  return replayMode.value === 'period' && (!weighted.value.flowStats?.playable || (metric.value === 'volume' && !asset.value));
});
function finishReplay() {
  replay.stop();
  flowControls.value?.focusLaunch();
}
function chooseReplay() {
  if (replayMode.value === 'period') startReplay();
  else if (replaySelection) startReplay(replaySelection);
  else onChooseReplay?.();
}
const styled = computed<MapView>(() => {
  if (!archived) {
    if (frozenView.value) return filterCapturedLinks(frozenView.value, linkFamily.value);
    if (capture.value && linkFamily.value !== 'both') return filterCapturedLinks(weighted.value, linkFamily.value);
    return weighted.value;
  }
  const view = structural.value;
  return {
    ...view,
    canSimplify: false,
    links: view.links.map(link => {
      const a = link.data.annotation!;
      return {
        ...link,
        color: a.first ? '#a99aff' : a.fee ? '#ffbc76' : '#67f4cd',
        flow: {
          pair: emptyPair(link.data.from, link.data.to),
          arrows: 1,
          width: 1.2 + 2.5 * a.weight,
          label: translate('Observé ') + a.observed + translate(' · attribué ') + a.assigned,
        },
      };
    }),
  };
});

// Projection changes coordinates only. Filtering and monetary weights are shared by both cameras.
const periodParticipants = computed(() => weighted.value.periodNodes);
const projectedNodes = computed(() => {
  let source = structural.value.nodes;
  const geometry = layout.value;
  if (frozenView.value) {
    const participating = new Set<number>();
    for (const l of frozenView.value.links) {
      participating.add(l.a);
      participating.add(l.b);
    }
    source = topology.value.nodes.filter(n => participating.has(n.index) || n.data.type === 'transaction');
  } else if (flows && (viewPeriod.value || amountFilter || flowAssets.length)) {
    const participants = periodParticipants.value;
    if (participants) source = topology.value.nodes.filter(n => participants[n.index]);
  }
  if (geometry === topology.value) return source;
  return source === topology.value.nodes ? geometry.nodes : source.map(n => geometry.nodes[n.index]);
});
// Keep the last complete drawing until the measured links and their participant set are ready together.
const unmasked = computed<{ layout: Layout; view: MapView; path?: string }>(previous => {
  const family = linkFamily.value;
  if (flows && !flowData.value && !frozenView.value && previous?.layout === layout.value) {
    if (previous.view.family === family) return previous;
    return { ...previous, view: { ...filterCapturedLinks(previous.view, family), flowStats: undefined } };
  }
  const temporal = flows && !!(flowData.value && (viewPeriod.value || amountFilter || flowAssets.length) || frozenView.value);
  return { layout: layout.value, path: flowData.value ? mapLayout.frame?.style?.path : undefined, view: { ...styled.value, family, nodes: projectedNodes.value,
    links: temporal && !frozenView.value ? styled.value.links.filter(l => !l.flow?.pair.observedSide) : styled.value.links, temporal } };
});
const drawing = computed(() => {
  const frame = unmasked.value;
  const view = withoutHiddenNodes(frame.layout, frame.view, hiddenNodes);
  return view === frame.view ? frame : { ...frame, view };
});
const branches = useOrbitBranches({
  drawing: () => drawing.value,
  enabled: () => !flat.value && !organizing.value && !picking,
  selected: () => selected, timeline: () => replay.index, count: () => replay.count,
  camera: () => api.value?.captureCamera(), restore: value => api.value?.returnToCamera(value),
  select: id => id ? onHighlight(id) : onClearSelection(),
}, branchVisits);
const { scene: branch, canOpen: canOpenBranch } = branches;
watch(() => hiddenNodes, hidden => {
  if (!hidden?.size) return;
  // Keep the inspected record open if its branch no longer has a visible pivot.
  if (branchVisits.value.some(visit => hidden.has(visit.id))) branches.clear();
  if (target.value && hidden.has(target.value.id)) target.value = undefined;
}, { flush: 'sync' });
const trail = computed(() => branches.visits.value.map(({ id }) => {
  const l = drawing.value.layout, i = l.index.get(id), n = i === undefined ? undefined : l.nodes[i].data;
  return { id, label: n && n.label !== n.value ? nodeLabel(n, example) || short(n.value) : short(n?.value ?? id) };
}));
const view = computed(() => branch.value?.view ?? drawing.value.view);
const branchTotal = computed(() => branch.value?.childRanks ? upperBound(branch.value.childRanks, replay.count) : branch.value?.total ?? 0);
const branchShown = computed(() => Math.min(branchTotal.value, branch.value?.children.length ?? 0));
const branchOutside = computed(() => branch.value?.outsideRanks ? upperBound(branch.value.outsideRanks, replay.count) : branch.value?.outside ?? 0);
const sceneTime = computed(() => branch.value?.timeline ?? replay.index);
const overlap = shallowRef<string[]>([]);
const visualChoice = shallowRef(false);
const densityStats = shallowRef(noSynthesis);
const stats = computed(() => display.density === 'auto' && !picking && !organizing.value && !sceneTime.value
  ? densityStats.value : noSynthesis);
watch([flat, chronological, organizing, () => suspended, () => projectId, () => branch.value?.layout.branchId], () => { overlap.value = []; });
const choices = computed(() => overlap.value.flatMap(id => {
  const n = visibleNodes.value.get(id), rank = n && sceneTime.value?.nodeBorn[n.index];
  return n && (!sceneTime.value || rank && rank <= replay.count) ? [n.data] : [];
}));
function chooseOverlap(id: string) {
  const n = choices.value.find(node => node.id === id);
  overlap.value = [];
  if (n) {
    if (visualChoice.value) api.value?.frameMembers([id]);
    pickNode(n);
  }
}
function frameGroup(ids: string[]) {
  overlap.value = [];
  api.value?.frameMembers(ids);
  void nextTick(() => overlay.value?.focus({ preventScroll: true }));
}
function openBranch() {
  branches.open();
  void nextTick(() => overlay.value?.focus({ preventScroll: true }));
}
function backBranch(depth?: number) {
  branches.back(depth);
  void nextTick(() => overlay.value?.focus({ preventScroll: true }));
}
function branchKeys(e: KeyboardEvent) {
  if (e.key !== 'Escape' || suspended || !branch.value || e.defaultPrevented || guide.value || filters.value ||
    document.querySelector('dialog[open], [role="menu"]') || (e.target as HTMLElement)?.closest('.dock-left,input,textarea,select')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  backBranch();
}
onMounted(() => window.addEventListener('keydown', branchKeys, true));
onBeforeUnmount(() => window.removeEventListener('keydown', branchKeys, true));
watch(() => projectId, () => branches.clear());
watch(() => drawing.value.path, path => emit('flowScope', path?.split('?')[1]), { immediate: true });
const flowUpdating = computed(() => flows && replay.phase === 'idle' && !error &&
  (refreshing || pending || !flowData.value || rangePending.value || mapLayout.frame?.style?.data !== sourceFlow.value));
// A server group is a placeholder for undisclosed nodes. Visual groups contain
// known nodes, which still belong in the individual count, at every zoom level.
const foldedRanks = computed(() => {
  const index = sceneTime.value, ranks: number[] = [];
  for (const n of view.value.nodes) {
    if (!n.data.count) continue;
    const rank = index ? index.nodeBorn[n.index] : 1;
    if (rank) ranks.push(rank);
  }
  return Uint32Array.from(ranks).sort();
});
const visibleFolded = computed(() => !visibleDisplay.value.nodes ? 0 :
  sceneTime.value ? upperBound(foldedRanks.value, replay.count) : foldedRanks.value.length);
const replayNodeRanks = computed(() => {
  const index = sceneTime.value;
  if (!index || branch.value || !hiddenNodes?.size) return index?.nodeRanks;
  return Uint32Array.from(view.value.nodes, node => index.nodeBorn[node.index]).filter(Boolean).sort();
});
const nodeCount = computed(() => !visibleDisplay.value.nodes ? 0 :
  (replayNodeRanks.value ? upperBound(replayNodeRanks.value, replay.count) : view.value.nodes.length) - visibleFolded.value);
const replayEdgeRanks = computed(() => {
  const index = sceneTime.value;
  if (!index || branch.value || (linkFamily.value === 'both' && !hiddenNodes?.size)) return index?.edgeRanks;
  const ranks = [];
  for (const link of view.value.links) {
    const rank = link.replayIndex === undefined ? 0 : index.edgeBorn[link.replayIndex];
    if (rank) ranks.push(rank);
  }
  return Uint32Array.from(ranks).sort();
});
const linkCount = computed(() => !display.links ? 0 :
  replayEdgeRanks.value ? upperBound(replayEdgeRanks.value, replay.count) : view.value.links.length);
const drawnLinkCount = computed(() => Math.max(0, linkCount.value - (sceneTime.value ? 0 : stats.value.omittedLinks)));
const availableLinks = computed(() => sceneTime.value ? linkCount.value : view.value.available);
const compareLinks = computed(() => display.links && linkCount.value < availableLinks.value);
const disconnected = computed(() => linkFamily.value === 'both' && !filteredFlows.value && !(flows && (period || amountFilter || flowAssets.length || frozenView.value)) && view.value.outsideRoot > 0);
const multipleSeeds = computed(() => graph.value.nodes.some((n) => n.seed && n.id !== root));
const folded = computed(() => groups.value.filter((g) => g.shown < g.total).length);
const signalGroup = shallowRef('');
const groupVisit = shallowRef(0);
const drawnNodes = computed(() => view.value.nodes);
const visibleNodes = computed(() => new Map(drawnNodes.value.map((n) => [n.data.id, n])));
const locateSignal = computed(() => signalLocator(visibleNodes.value, layout.value.index, !kind && !pathView && !local.value, hiddenNodes));
const bookmarkGroups = computed(() => projectBookmarks(locateSignal.value, capture.value ? [] : marks ?? []));
const decorations = computed(() => projectSignals(locateSignal.value, bookmarkGroups.value, capture.value ? [] : activity?.nodes ?? []));
const individual = computed(() => graph.value.nodes.length - folded.value);
const unhiddenCount = computed(() => {
  let count = individual.value;
  if (hiddenNodes?.size) for (const id of hiddenNodes.keys()) if (layout.value.index.has(id)) count--;
  return Math.max(0, count);
});
const busy = computed(() => pending || !ready.value);

function resetFilters() {
  setKind('');
  tree.value = false;
}

onMounted(() => {
  watch(
    [() => pathView],
    () => {
      if (!capture.value) resetFilters();
    },
    { immediate: true, flush: 'post' },
  );
});

const expansion = useMapUnfold({
  detail: () => detail,
  groups: () => groups.value,
  selected: () => selected,
  pending: () => pending,
  ready: () => ready.value && !suspended && !organizing.value,
  error: () => error,
  blocked: () => !!pathView || !!capture.value,
  stage: value => onStageDetail(value),
  commit: (value, replace) => onDetail(value, replace),
});
const unfold = expansion.step;

function changeMode(mode: MapMode) {
  exitReplay();
  if (mode === 'full' && unfold.value?.scope === 'all') {
    if (error) onRetry();
    else if (unfold.value.paused) expansion.resume();
    return;
  }
  if (mode === 'full' && !pathView && graph.value.totalNodes - individual.value > 2048) {
    resetFilters();
    expansion.start('all');
    return;
  }
  expansion.cancel();
  resetFilters();
  if (pathView) onOverview();
  active.value = '';
  target.value = { id: '' };
  onDetail({ mode, groups: {} });
  const start = graph.value.nodes.find((n) => n.id === root);
  if (start) onHighlight(start.id);
}

function showGroup(g: MapGroup, count: number) {
  if (busy.value) return;
  exitReplay();
  if (count === -1 && g.total - g.shown > 2048) {
    resetFilters();
    active.value = g.id;
    expansion.start(g.id);
    return;
  }
  expansion.cancel();
  const previous =
    count === 0
      ? undefined
      : new Set(
          graph.value.nodes.filter((n) => !n.count && mapGroupId(n) === g.id).map((n) => n.id),
        );
  const pinned = graph.value.nodes.find((n) => n.id === detail.pin),
    chosen = graph.value.nodes.find((n) => n.id === selected);
  const closes = (node?: GraphNode) =>
    count === 0 && node && mapGroupId(node) === g.id && node.id !== root;
  resetFilters();
  active.value = g.id;
  if (!(count > 0 && g.total > 2048)) target.value = { id: g.id, group: count !== 0, previous };
  if (closes(chosen)) onHighlight(root);
  onDetail({
    ...detail,
    near: undefined,
    pin: closes(pinned) ? undefined : detail.pin,
    groups: { ...detail.groups, [g.id]: count },
  });
}

function pickNode(n: GraphNode, gesture?: 'zoom') {
  if (picking) {
    onPick(n.id);
    return;
  }
  if (!n.count) {
    onNode(n);
    if (!capture.value && local.value && detail.near !== n.id) onDetail({ ...detail, near: n.id });
    return;
  }
  const g = groups.value.find((g) => g.id === n.id);
  if (g && gesture !== 'zoom' && decorations.value.has(n.id)) {
    active.value = signalGroup.value = n.id;
    groupVisit.value++;
    onNavigator('groups');
    return;
  }
  if (g) showGroup(g, g.total - g.shown <= revealStep ? -1 : g.shown + revealStep);
}

function globalView() {
  if (branches.visits.value.length) {
    branches.clear();
    void nextTick(() => api.value?.fit());
    return;
  }
  if (capture.value) return api.value?.fit();
  resetFilters();
  active.value = '';
  if (detail.near) onDetail({ ...detail, near: undefined });
  if (pathView) onOverview();
  target.value = { id: '' };
}

function moveDetail(step: number) {
  const dest = step < 0 ? previous : next;
  if (!dest) return;
  exitReplay();
  resetFilters();
  if (pathView) onOverview();
  active.value = '';
  onMove(step);
  const picked = dest.near || dest.pin;
  // The chosen node can still be folded in the currently rendered snapshot.
  const start = graph.value.nodes.find((n) => n.id === root);
  if (!picked && start) onHighlight(start.id);
  target.value = { id: picked || '', select: !!picked };
}

const containsRole = computed(() => graph.value.edges.some((e) => !e.count));
const usedNetworks = computed(() => [...new Set(graph.value.nodes.map((n) => n.chain))]);

const { reduceFlow, reducePlacement, brief } = useMapSpace(
  { host, toolbar: toolbarStrip, footer, window: safeArea }, () => !suspended, () => chronological.value,
  size => emit('workspaceResize', size), blocks => api.value?.exclude(blocks),
);
const infoOpen = shallowRef(false);
const hasSummary = computed(() => folded.value > 0 || detail.mode !== 'auto' || active.value || pathView ||
  local.value || kind || tree.value || (selected && selected !== root) || disconnected.value || (!flows && pending) || error);
const briefInfo = computed(() => (chronological.value || !!hasSummary.value) && brief.value && flows && !organizing.value &&
  !picking && !error && !dateRead.error && !unfold.value && !branch.value);
const hideInfo = computed(() => briefInfo.value && !infoOpen.value);
watch(briefInfo, () => { infoOpen.value = false; });
function prioritize(tool: MapTool, open: boolean) {
  if (!open) emit('prioritize');
  else if (hasDocks && (tool === 'flow' ? reduceFlow.value : reducePlacement.value))
    emit('prioritize', tool);
}
function toggleFlows() {
  const opening = !flows;
  onFlows?.(opening);
  prioritize('flow', opening);
}
function toggleOrganizer() {
  const opening = !organizing.value;
  organizing.value = opening;
  if (!organizerDock) prioritize('arrangement', opening);
}

// Older chronological cameras point into a different arrangement of the evidence.
const framing = computed(() => [pathView, kind, local.value ? anchor.value : '', layout.value.timeAxis && 'chronology-v2'].filter(Boolean).join('|'));
useMapRenderer(api, () => createMapRenderer(
    host.value!,
    base.value!,
    overlay.value!,
    hint.value!,
    mini.value!,
    pickNode,
    safeArea.value!,
    caseId,
    (a, b, contextLink, receipt) => {
      if (!picking) onPair(a, b, contextLink, receipt);
    },
    () => {
      active.value = '';
      signalGroup.value = '';
      target.value = undefined;
      onClearSelection();
    },
    archived ? (id) => archived?.onProof(id) : undefined,
    { readCaseView, rememberCase },
    example,
    projectId && !offline && !example ? {
      commit: changes => void place(changes),
      selected: (ids, keepSeeds) => {
        chosenNodes.value = ids;
        if (!keepSeeds) selectionSeeds.value = ids;
      },
      active: value => moving.value = value,
      close: closeOrganizer,
      undo: () => void placement.undo(placementMode.value),
      redo: () => void placement.redo(placementMode.value),
    } : undefined,
    (ids, visual) => { visualChoice.value = !!visual; overlap.value = ids; },
    next => { densityStats.value = next; },
  ), {
  scene: () => [branch.value?.layout ?? drawing.value.layout, view.value, selected, framing.value, mapLayout.frame?.planScope],
  replay: () => [sceneTime.value, replay.count, replay.generation, replay.proof],
  display: () => visibleDisplay.value, decorations: () => decorations.value, tags: () => tags,
  positions: () => [placement.rows.value, placement.ready.value], organize: () => [organizing.value, placement.busy.value, additiveSelection.value],
  suspended: () => !!suspended, panelLayout: () => panelLayout, spacing: () => [planSpacing.value, planVerticalSpacing.value],
});

onMounted(() => {
  watch(
    [
      () => target.value,
      () => layout.value,
      () => view.value,
      () => busy.value,
      () => error,
      () => graph.value,
      () => onHighlight,
    ],
    () => {
      if (busy.value || error) return;
      if (!target.value) return;
      if (!target.value.id) api.value?.fit();
      else {
        if (
          !api.value?.frame(target.value.id, !!target.value.group, target.value.previous) &&
          !target.value.group
        )
          return;
        if (target.value.select) {
          const n = graph.value.nodes.find((n) => n.id === target.value?.id);
          if (n) onHighlight(n.id);
        }
      }
      target.value = undefined;
    },
    { immediate: true, flush: 'post' },
  );
});

onMounted(() => {
  watch(
    [() => flat.value, () => pan.value, () => picking],
    () => {
      api.value?.mode(pan.value, picking);
    },
    { immediate: true, flush: 'post' },
  );
});

const filterButton = shallowRef<HTMLButtonElement | null>(null);
const guideButton = shallowRef<HTMLButtonElement | null>(null);

onMounted(() => {
  watch(
    [() => guide.value, () => filters.value],
    (_next, _previous, onCleanup) => {
      if (!guide.value && !filters.value) return;
      function dismiss(e: KeyboardEvent) {
        if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        e.stopImmediatePropagation();
        if (guide.value) {
          guide.value = false;
          guideButton.value?.focus();
        } else {
          filters.value = false;
          filterButton.value?.focus();
        }
      }
      function outside(e: PointerEvent) {
        if (!(e.target as HTMLElement).closest('.map-toolbar,.atlas-filters,.map-guide')) {
          guide.value = false;
          filters.value = false;
        }
      }
      window.addEventListener('keydown', dismiss, true);
      document.addEventListener('pointerdown', outside);
      onCleanup(() => {
        window.removeEventListener('keydown', dismiss, true);
        document.removeEventListener('pointerdown', outside);
      });
    },
    { immediate: true, flush: 'post' },
  );
});

watch([()=>projectId,flat,planLayout,()=>!!capture.value,()=>picking,()=>suspended,()=>visibleDisplay.value.nodes],closeOrganizer);
watch(moving,value=>emit('arranging',value),{flush:'sync'});
const types = computed(() => (containsRole.value ? [...kinds, 'context' as const] : kinds));
watch([() => replayRequest, captureReady, () => error, () => flows, () => suspended], ([origin, ready, problem, enabled, hidden]) => {
  if (!origin) return;
  if (!enabled || hidden) return emit('replayHandled');
  replayMode.value = 'transaction';
  flowControls.value?.reveal();
  if (!ready && !problem) return;
  emit('replayHandled');
  if (ready) startReplay(origin);
}, { immediate: true, flush: 'post' });
watch([() => period, () => amountFilter, metric, asset, range, replayMode, () => kind], () => {
  if (replay.phase === 'idle') replay.error = '';
});
</script>

<template>
  <section
    :class="{ 'chronological-map': chronological }"
    :data-scenario="!!archived"
    :data-trace-direction="archived?.direction"
    :data-suspended="suspended"
    :inert="suspended"
    :aria-hidden="suspended || undefined"
    class="relation-map"
    :aria-label="$t(chronological ? 'Carte chronologique' : flat ? 'Carte en plan par relations' : 'Carte tridimensionnelle des relations')"
  >
    <div ref="toolbarStrip" class="map-strip">
      <div class="map-toolbar">
        <button v-if="archived" class="sim-exit" @click="archived.exit">
          <Icon name="close" :size="15" />
          {{ $t('Quitter le scénario') }}
        </button>
        <button
          v-if="archived"
          class="sim-results"
          :aria-label="archived.resultsOpen ? $t('Carte seule') : $t('Ouvrir les résultats')"
          :title="archived.resultsOpen ? $t('Carte seule') : $t('Ouvrir les résultats')"
          @click="archived.toggleResults"
        >
          <Icon :name="archived.resultsOpen ? 'expand' : 'split'" :size="15" />
          <span>{{ archived.resultsOpen ? $t('Carte seule') : $t('Ouvrir les résultats') }}</span>
        </button>
        <button
          class="map-explore-button"
          :aria-label="$t('Navigateur')"
          :title="$t('Parcourir les groupes et les nœuds masqués')"
          :aria-expanded="navigator"
          @click="
            () => {
              onNavigator(navigator ? false : 'groups');
              guide = filters = false;
            }
          "
        >
          <Icon name="network" :size="16" />
          <span>{{ $t('Navigateur') }}</span>
        </button>
        <div class="map-modes" role="group" :aria-label="$t('Projection de la carte')">
          <button :aria-pressed="!flat" :aria-label="$t('Orbite')" :title="$t('Orbite')" @click="flat = false">
            <Icon name="orbit" :size="15" />
            <span>{{ $t('Orbite') }}</span>
          </button>
          <button :aria-pressed="flat" aria-label="Plan" title="Plan" @click="flat = true">
            <Icon name="layers" :size="14" />
            <span>Plan</span>
          </button>
        </div>
        <select v-if="flat" v-model="planLayout" class="plan-layout-select" :aria-label="$t('Disposition du plan')"
          :title="$t(chronological ? 'Chronologique' : 'Par relations')">
          <option value="relations">{{ $t('Par relations') }}</option>
          <option value="chronology">{{ $t('Chronologique') }}</option>
        </select>
        <button
          class="map-neighbors flow-toggle"
          :aria-pressed="flows"
          :aria-label="$t('Flux')"
          @click="toggleFlows"
          :title="$t('Mesurer les échanges de la carte')"
        >
          <Icon name="activity" :size="15" />
          <span>{{ $t('Flux') }}</span>
        </button>
        <button
          class="compare-button"
          :title="$t('Comparer deux points')"
          :aria-label="$t('Comparer deux points')"
          @click="onPair(selected || root, '')"
        >
          <Icon name="link" :size="15" />
          <span>{{ $t('Comparer') }}</span>
        </button>
        <button
          ref="filterButton"
          :aria-expanded="filters"
          :title="$t('Filtres de la carte')"
          :aria-label="$t('Filtres de la carte')"
          :class="'filter-button' + (kind || tree || local ? ' applied' : '')"
          @click="
            () => {
              filters = !filters;
              guide = false;
            }
          "
        >
          <Icon name="sliders" :size="15" />
          <span>{{ $t('Filtres') }}</span>
        </button>
        <button v-if="hiddenNodes?.size" class="map-hidden-trigger applied" type="button"
          :aria-label="$t('Nœuds masqués')" :aria-expanded="navigator && navigatorSection === 'hidden'"
          :title="$t('Nœuds masqués') + ' · ' + number(hiddenNodes.size)"
          @click="guide = filters = false; onNavigator(navigator && navigatorSection === 'hidden' ? false : 'hidden')">
          <Icon name="eyeOff" :size="15" /><span>{{ $t('Masqués') }}</span><b>{{ number(hiddenNodes.size) }}</b>
        </button>
        <button
          ref="guideButton"
          :aria-label="$t('Guide de lecture')"
          :title="$t('Guide de lecture')"
          :aria-expanded="guide"
          @click="
            () => {
              guide = !guide;
              filters = false;
            }
          "
        >
          <Icon name="info" :size="16" />
        </button>
      </div>
      <slot name="caption" />
    </div>
    <div v-if="retainNavigator" v-show="navigator" class="dock dock-left">
      <Navigator
        :section="navigatorSection"
        :hidden-count="hiddenNodes?.size ?? 0"
        @section="onNavigator"
        :detail="detail"
        :groups="groups"
        :busy="busy"
        :pathView="!!pathView"
        :active="active"
        :onClose="() => onNavigator(false)"
        :onMode="changeMode"
        :onGroup="showGroup"
        :onGroupTable="onGroupTable"
        :hasPrevious="!!previous"
        :hasNext="!!next"
        :onMove="moveDetail"
      >
        <template #hidden><slot name="hidden-nodes" :lookup="navigatorNode" /></template>
        <MapSignals
          v-if="!archived"
          :key="groupVisit"
          :activity="activity"
          :marks="marks ?? []"
          :tags="tags"
          :group="signalGroup"
          :decoration="decorations.get(signalGroup)"
          :groups="groups"
          :onAll="() => (signalGroup = '')"
          :onLocate="onLocate"
        />
      </Navigator>
      <slot name="nav-resize" />
    </div>
    <div class="map-stage" ref="host">
      <canvas class="surface" ref="base" aria-hidden="true" />
      <canvas
        class="overlay"
        ref="overlay"
        :tabindex="0"
        :aria-describedby="chronological ? timeKeyId : undefined"
        :aria-label="
          picking
            ? $t('Choisir un point sur la carte. Flèches pour parcourir les nœuds, Entrée pour confirmer.')
            : $t('Carte interactive. Flèches pour parcourir les nœuds, Entrée pour inspecter ou déplier, plus et moins pour zoomer, Début pour recadrer.')
        "
      />
      <div class="map-viewport">
        <Teleport v-if="organizing" :to="organizerDock ?? 'body'" :disabled="!organizerDock">
          <ArrangementPanel :compact="hasDocks && reducePlacement && !organizerDock" @expand="prioritize('arrangement', $event)"
            v-model:additive="additiveSelection" :nodes="view.nodes" :links="view.links"
            :chosen="chosenNodes" :seeds="selectionSeeds" :inspected="selected" :primary="(anchors ?? []).map(anchor => anchor.node)"
            :busy="placement.busy.value || moving" :can-undo="placement.canUndo(placementMode)" :can-redo="placement.canRedo(placementMode)"
            @select="(ids, keepSeeds) => api?.selectNodes(ids, keepSeeds)" @transform="api?.transformSelection($event)"
            @reset="place(chosenNodes.map(node => ({ node, position: null })))" @undo="placement.undo(placementMode)"
            :plan="flat" @reflow="reflowPlan" @frame="api?.frameSelection()" @redo="placement.redo(placementMode)" @close="closeOrganizer" />
        </Teleport>
        <div class="map-context" :data-brief="briefInfo || undefined">
          <slot name="pick" />
          <div v-if="unfold" class="nav-progress">
            <span role="status">{{ number(individual) }} / {{ number(graph.totalNodes) }} {{ $t('nœuds individuels') }}</span>
            <progress :max="graph.totalNodes" :value="individual" :aria-label="$t('Dépliage de la carte')" />
            <template v-if="error">
              <span role="alert">{{ $message(error) }}</span>
              <button @click="onRetry">{{ $t('Réessayer') }}</button>
            </template>
            <button v-else-if="unfold.paused" @click="expansion.resume">{{ $t('Reprendre le dépliage') }}</button>
            <button v-else @click="expansion.pause">{{ $t('Suspendre le dépliage') }}</button>
            <button @click="expansion.cancel">{{ $t('Annuler') }}</button>
          </div>
          <OrbitBranchBar :trail="trail" :can-open="visibleDisplay.nodes && canOpenBranch" :shown="branchShown" :total="branchTotal" :outside="branchOutside"
            @open="openBranch" @back="backBranch" @more="branches.more" />
          <Teleport to="#root">
            <OrbitOverlap v-if="choices.length" :nodes="choices" :example="example" :visual="visualChoice"
              @choose="chooseOverlap" @frame="frameGroup" @close="overlap = []" />
          </Teleport>
          <div v-if="chronological" v-show="!hideInfo" :id="timeKeyId" class="map-time-key" role="status">
            <Icon name="time" :size="14" />
            <template v-if="dateRead.error">
              {{ $t('Lecture des dates impossible.') }}
              <button type="button" @click="dateRetry++">{{ $t('Réessayer') }}</button>
            </template>
            <template v-else-if="!layout.timeAxis">{{ $t('Lecture des dates…') }}</template>
            <template v-else-if="timeAxisLabels(layout.timeAxis).range">
              <span>{{ $t('Première activité observée') }}</span>
              <span class="time-key-range">{{ timeAxisLabels(layout.timeAxis).range }} · UTC</span>
              <span v-if="layout.timeAxis.undated" class="time-key-range">· {{ number(layout.timeAxis.undated) }} {{ $t('sans date') }}</span>
            </template>
            <template v-else>{{ $t('Aucune activité datée dans cette vue.') }}</template>
          </div>
          <button v-if="briefInfo" class="map-details" type="button" :aria-expanded="infoOpen"
            :aria-label="$t('Détails de la vue')" :title="$t('Détails de la vue')" @click="infoOpen = !infoOpen">
            <Icon name="info" :size="16" />
          </button>
          <FlowPanel v-if="flows" v-show="!organizing" ref="flowControls"
            :reduced="hasDocks && reduceFlow" @expand="prioritize('flow', $event)" v-model:metric="metric" :asset="asset" :selected-assets="flowAssets" @scope-assets="onFlowAssets?.($event)" :manual-asset="manualAsset" :locked="!!locked"
            @catalog="catalogAssets = $event" @asset="chooseAsset" @follow="followTransfer" @lock="locked = locked ? undefined : view.flowStats?.domain"
            v-model:show-isolated="showIsolated"
            v-model:range="range" v-model:replay-mode="replayMode" :view="view" :assets="availableAssets"
            :path="flowPath" :revision="liveRevision" :period="period" :amount-filter="amountFilter"
            :settling="!flowData || !!pending" :wallet-count="flowData?.walletCount" :updating="flowUpdating" :range-pending="rangePending"
            :error="error" :playing="replay.phase !== 'idle'" :replay-selection="replaySelection"
            :preparing="!!replayRequest" :launch-disabled="launchDisabled" :replay-error="replay.error"
            @period="onPeriod?.($event)" @amount="onAmountFilter?.($event)" @retry="onRetry"
            @launch="chooseReplay" @cancel="emit('replayHandled')">
            <template #player>
              <FlowPlayback :layout="layout" :example="example" :replay="replay"
                :updated="!!capture && !!liveRevision && liveRevision > capture.data.revision" @exit="finishReplay" />
            </template>
          </FlowPanel>
          <div v-if="hasSummary" v-show="!hideInfo" class="map-summary">
            <span aria-live="polite">
              <template v-if="archived">
                {{ archived.direction === 'backward' ? $t('Provenance · flèches des sources vers la réception') : $t('Scénario isolé · montant attribué / montant observé') }}
              </template>
              <template v-else>
                <template v-if="pathView">
                  {{
                    !multipleSeeds && !kind && disconnected && !busy ? $t('Filiation incomplète') : $t('Chemin isolé')
                  }}
                </template>
                <template v-else>
                  <b>{{ number(unhiddenCount) }}</b>
                  / {{ number(graph.totalNodes) }} {{ $t('nœuds individuels') }}
                  {{
                    folded > 0
                      ? ' · ' +
                        number(folded) +
                        ' ' + $t(folded > 1 ? 'groupes repliés' : 'groupe replié')
                      : ''
                  }}
                </template>
              </template>
            </span>
            <span v-if="error && !unfold" role="alert">
              {{ $message(error) }}
              <button @click="onRetry">{{ $t('Réessayer') }}</button>
            </span>
            <template v-else><span v-if="pending && !unfold && !flows" role="status">{{ $t('Actualisation…') }}</span></template>
            <span v-if="!busy && disconnected && !anchors?.length && multipleSeeds && !kind" role="status">{{ $t('Plusieurs composantes indépendantes.') }}</span>
            <span v-else-if="!busy && disconnected" role="status">
              <template v-if="anchors?.length">{{ number(view.components ?? 1) }} {{ $t('composantes indépendantes') }} {{ kind ? $t('avec ce filtre') : $t('dans cette vue') }}.</template>
              <template v-else>{{ number(view.outsideRoot) }} {{ $t('nœud') }}{{ view.outsideRoot > 1 ? 's' : '' }} {{ $t('hors de la composante principale') }} {{ kind ? $t('avec ce filtre') : $t('dans cette vue') }}.</template>
            </span>
            <button
              v-if="selected && selected !== root && !pathView && !hiddenNodes?.has(selected)"
              @click="
                () => {
                  exitReplay();
                  resetFilters();
                  active = '';
                  target = undefined;
                  onPath(selected);
                }
              "
            >
              {{ $t('Voir le chemin de découverte') }}
            </button>

            <button
              v-if="folded > 0 && !navigator"
              @click="
                () => {
                  onNavigator('groups');
                }
              "
            >
              {{ $t('Explorer les groupes') }}
            </button>
          </div>
          <div v-if="(kind || linkFamily !== 'both') && display.links && !busy && !flowUpdating && !filteredFlows && !view.available" class="map-empty" role="status">
            {{ $t('Aucune relation de ce type dans cette vue.') }}
          </div>
        </div>
        <div class="map-view-space">
          <div class="map-window" ref="safeArea">
            <output ref="hint" class="map-hint" hidden :aria-hidden="!chronological" />
          </div>
        </div>
        <div class="map-foot" ref="footer">
          <canvas
            ref="mini"
            class="map-mini"
            role="img"
            :aria-label="$t('Minicarte de la vue générale')"
            :title="$t('Cliquer ou glisser pour déplacer le cadrage')"
          />
          <div class="map-counts">
            <div v-if="projectId && !offline && !example && !capture && !picking && !chronological" class="arrange-tools">
              <button ref="organizeButton" :aria-expanded="organizing" :aria-pressed="organizing" :disabled="!placement.ready.value || placement.busy.value || !visibleDisplay.nodes"
                @click="toggleOrganizer" :aria-label="$t('Organiser')" :title="$t('Organiser')">
                <Icon name="pan" :size="14"/><span>{{ $t('Organiser') }}</span>
              </button>
            </div>
            <small v-if="placement.error.value" role="alert">{{ $message(placement.error.value) }} <button @click="placement.retry()">{{ $t('Réessayer') }}</button></small>
            <MapDisplayTools :display="visibleDisplay" :can-simplify="view.canSimplify" :available="availableLinks"
              :visible-links="linkCount" :proof-mode="!!archived" :picking="picking"
              :bundled-links="stats.bundledLinks" :internal-links="stats.internalLinks"
              :grouping-paused="organizing || !!sceneTime"
              :groups="stats.groups" :grouped="stats.grouped" :hidden-heads="stats.hiddenHeads"
              @change="emit('changeDisplay', $event)" />
          </div>
          <div class="map-result-row">
            <span class="map-result" :aria-live="replay.playing ? 'off' : 'polite'">
              <template v-if="!visibleDisplay.nodes && !display.links">{{ $t('Nœuds et liens masqués') }}</template>
              <template v-else>
                {{ number(nodeCount) }} {{ $t('nœud') }}{{ nodeCount !== 1 ? 's' : '' }}<span
                  v-if="visibleFolded" class="map-folded" :title="$t(visibleFolded === 1 ? 'groupe replié' : 'groupes repliés')">
                  + {{ number(visibleFolded) }} <i aria-hidden="true" class="glyph g4" />
                  <span class="visually-hidden">{{ $t(visibleFolded === 1 ? 'groupe replié' : 'groupes repliés') }}</span>
                </span> <span class="map-result-separator">·</span> <span class="map-result-links"
                  :title="drawnLinkCount < linkCount ? number(drawnLinkCount) + ' ' + $t(drawnLinkCount === 1 ? 'tracé à ce zoom' : 'tracés à ce zoom') : undefined">
                  {{ number(linkCount) }}<template v-if="compareLinks"> / {{ number(availableLinks) }}</template>
                  {{ linkCount === 1 && !compareLinks ? $t('lien') : $t('liens') }}
                </span>
              </template>
            </span>
            <button v-if="stats.groups" type="button" class="visual-groups"
                :aria-label="$t('Parcourir les groupes visuels')"
                :title="number(stats.grouped) + ' ' + $t('nœuds répartis en') + ' ' + number(stats.groups) + ' ' + $t('groupes visuels')"
                @click="api?.inspectGroups()">
                <Icon name="layers" :size="13" />{{ number(stats.groups) }} <span>{{ $t(stats.groups === 1 ? 'groupe visuel' : 'groupes visuels') }}</span>
            </button>
          </div>
          <div class="map-nav" role="group" :aria-label="$t('Navigation dans la carte')">
            <button
              :aria-label="$t('Centrer sur le nœud sélectionné')" :disabled="!selected || hiddenNodes?.has(selected)"
              :title="$t('Centrer sur la sélection')"
              @click="
                () => {
                  if (!capture) resetFilters();
                  const id = selected || root;
                  if (!graph.nodes.some((n) => n.id === id)) {
                    exitReplay();
                    if (pathView) onOverview();
                    onDetail({ ...detail, pin: id, near: undefined });
                  }
                  target = { id };
                }
              "
            >
              <Icon name="target" :size="15" />
            </button>
            <PlanSpacing v-if="flat" v-model:width="planSpacing" v-model:height="planVerticalSpacing" />
            <button v-else
              :aria-label="$t('Déplacer la carte')"
              :aria-pressed="pan"
              :title="$t('Déplacer la carte')"
              @click="pan = !pan"
            >
              <Icon name="pan" :size="15" />
            </button>
            <button :aria-label="$t('Zoom arrière')" :title="$t('Zoom arrière')" @click="api?.zoom(0.8)">
              <Icon name="minus" :size="15" />
            </button>
            <button :aria-label="$t('Zoom avant')" :title="$t('Zoom avant')" @click="api?.zoom(1.25)">
              <Icon name="plus" :size="15" />
            </button>
            <button :aria-label="$t('Vue globale')" :title="$t('Vue globale')" @click="globalView">
              <Icon name="focus" :size="16" />
              <span>{{ $t('Vue globale') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
    <div v-if="guide" class="map-guide">
      <strong>{{ $t('Lire la carte') }}</strong>
      <p v-if="chronological">{{ $t('Lisez la première activité observée de gauche à droite. Dans les périodes chargées, la position horizontale suit l’heure et les lignes rapprochent les branches de découverte. Les observations simultanées partagent une graduation. Un groupe prend la date de son premier membre daté. Pointez un nœud pour lire son horodatage UTC.') }}</p>
      <p v-else-if="flat">{{ $t('Les branches entrantes et sortantes se déploient de part et d’autre des nœuds principaux. Utilisez Espacement du plan pour ajuster la largeur et la hauteur.') }}</p>
      <p v-else>{{ $t('Chaque branche déploie ses voisins autour de son centre. Sélectionnez un nœud pour ouvrir sa branche. Échap revient au cadrage précédent.') }}</p>
      <p v-if="!archived">
        {{ $t('En mode Auto, les anneaux passent du bleu au turquoise selon le nombre de nœuds regroupés sur toute la carte. Survolez un anneau pour voir son effectif et ses voisins directs. Zoomez pour déployer les nœuds et leurs liens. Un clic sur l’anneau ouvre la liste des nœuds.') }}
        {{ $t('Activez « Effectifs » en bas de la carte pour afficher les nombres en Orbite et en Plan.') }}
        {{ $t('Dans Types de liens, choisissez Complet pour tout séparer.') }}
      </p>
      <p>
        {{ $t('Les nœuds principaux sont ivoire. La couleur des autres nœuds indique leur réseau. Une onde vert citron se propage autour de chaque nœud en cours d’exploration. La flèche d’un lien donne le sens de l’échange. Cliquez sur le lien pour consulter les montants, les transactions et leurs preuves.') }}
      </p>
      <p v-if="!archived">
        {{ $t('En mode Flux, un trait fin et bleu indique une petite valeur. Le trait s’épaissit et passe par le vert jusqu’au rouge pour les grandes valeurs. Les bornes dépendent des liens de la vue et de la mesure choisie. Le gris indique un lien sans valeur positive mesurée. Hors du mode Flux, la couleur d’un lien indique son type.') }}
        {{ $t('Ouvrez Spectre pour limiter les couleurs visibles. Deux flèches opposées indiquent des échanges dans les deux sens.') }}
      </p>
      <div class="glyph-key">
        <span v-for="(name, i) in glyphNames" :key="name">
          <i :class="'glyph g' + i" />
          {{ $t(name) }}
        </span>
      </div>
      <div class="network-key">
        <span v-for="c in usedNetworks" :key="c">
          <i :style="{ background: networks[c] }" />
          {{ chains[c].name }}
        </span>
      </div>
      <div v-if="!archived" class="signal-legend">
        <span v-if="activity"><i class="signal-dot" /> {{ $t('En cours d’exploration') }}</span>
        <span><Icon name="star" :size="14" /> {{ $t('Repère du dossier') }}</span>
      </div>
      <p>
        {{ $t('Un clic sur un groupe éclairé liste ses nœuds signalés. Zoomez sur un hexagone pour déplier ses membres. Le navigateur permet de replier un groupe ou de déplier tout le dossier. La recherche en haut localise aussi les adresses regroupées.') }}
      </p>
      <small>{{ $t(flat ? 'Glisser pour déplacer · Deux doigts pour zoomer' : 'Glisser pour tourner · Maj + glisser pour déplacer · Deux doigts pour zoomer') }}</small>
    </div>
    <section v-if="filters" class="atlas-filters" :aria-label="$t('Filtres de la carte')">
      <h3>{{ $t('Affichage des relations') }}</h3>
      <div class="filter-views">
        <button
          class="map-neighbors map-tree"
          :aria-label="$t('Arbre de découverte')"
          :aria-pressed="tree"
          @click="
            () => {
              exitReplay();
              tree = !tree;
              if (local) onDetail({ ...detail, near: undefined });
            }
          "
          :title="$t('Afficher l’arbre de découverte')"
        >
          <Icon name="route" :size="14" />
          <span>{{ $t('Filiation') }}</span>
        </button>
        <button
          class="map-neighbors"
          :aria-pressed="local"
          @click="
            () => {
              exitReplay();
              if (pathView) onOverview();
              onDetail({ ...detail, near: local ? undefined : selected || root });
              tree = false;
            }
          "
          :title="$t('Afficher les contreparties directes de la sélection')"
        >
          <Icon name="split" :size="14" />
          {{ $t('Liens directs') }}
        </button>
      </div>
      <div class="relation-key" role="group" :aria-label="$t('Relations affichées sur la carte')">
        <button :aria-pressed="!kind" @click="exitReplay(); setKind('')">{{ $t('Tout') }}</button>
        <button
          v-for="k in types"
          :key="k"
          :aria-pressed="kind === k"
          :style="{ '--signal': colors[k] } as CSSProperties"
          @click="exitReplay(); setKind(kind === k ? '' : k)"
        >
          <i :class="k === 'context' ? 'role-mark' : ''" />
          {{ k === 'context' ? 'Participant' : $t(kindNames[k]) }}
        </button>
      </div>
    </section>
  </section>
</template>

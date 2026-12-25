<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, shallowRef, watch, onMounted, onBeforeUnmount } from 'vue';
import {
  type Graph,
  type GraphNode,
  type Relation,
  type Run,
  type Vertex,
  short,
} from '../../../../packages/core/model.ts';
import { flowQuery, readFlowAssets, withinFlowAssets, type FlowAsset, type FlowAmountFilter } from '../../../../packages/core/flows.ts';
import type { ProjectScope, InvestigationFolder, PrimarySource } from '../../../../packages/core/projects.ts';
import ScenarioPassages from './ScenarioPassages.vue';
import { replayPauseReason, type CollectionActivity } from '../../../../packages/core/supervision.ts';
import { evidenceOrigin, transactionOrigin, type ReplayLeg, type ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import BookmarkControl from '../inspection/BookmarkControl.vue';
import NodeTagEditor from '../inspection/NodeTagEditor.vue';
import BranchCommand from './BranchCommand.vue';
import HiddenNodesPanel from './HiddenNodesPanel.vue';
import { useHiddenNodes, visibilitySource } from './hidden-nodes.ts';
import { useInvestigationAnnotations } from './use-investigation-annotations.ts';
import { type ScenarioOverlay, type TraceDirection } from '../../../../packages/core/simulation.ts';
import { scenarioRoot } from './scenario-graph.ts';
import { defaultDetail, initialMapNodes, projectMapDetail } from '../../../../packages/core/map-view.ts';
import { useLiveMap } from '../map/use-live-map.ts';
import { createReplayHold } from '../map/replay-hold.ts';
import GraphMap from '../map/GraphMap.vue';
import type { MapSpace } from '../map/use-map-space.ts';
import type { MapDisplay, MapRequest } from '../map/map-props.ts';
import type { NavigatorSection } from '../map/navigation-groups.ts';
import Icon from '../ui/Icon.vue';
import Inspector from '../inspection/Inspector.vue';
import Evidence from '../inspection/Evidence.vue';
import NodeTable from '../inspection/NodeTable.vue';
import { useExportSelection } from '../inspection/export-selection.ts';
import { emptyNodeFilters } from '../inspection/node-filters.ts';
import ChainBadge from '../inspection/ChainBadge.vue';
import { number, query } from '../api.ts';
import PairSheet from '../map/PairSheet.vue';
import { newPair } from '../map/pair-view.ts';
import { useMapDetail } from '../map/use-detail.ts';
import Journal from './Journal.vue';
import { type JournalRequest } from './journal-state.ts';
import InspectionPanel from './InspectionPanel.vue';
import { useInspection } from '../inspection/use-selection.ts';
import Splitter from './Splitter.vue';
import { usePanels, type Drawer, type WorkspacePanel } from './use-panels.ts';
import { useRightPanel } from './use-right-panel.ts';
import { caseTitle } from './cases.ts';

import { useAtlasServices } from '../providers/composables.ts';
const loadScenarios = () => import('./Scenarios.vue');
const Scenarios = defineAsyncComponent(loadScenarios);
function prepareDrawer(tab: Drawer) {
  if (tab === 'scenarios') void loadScenarios().catch(() => {});
}
const {
  call,
  useLoad,
  noteDrafts,
  archive: archiveRead,
  views: { readCaseView, rememberCase },
} = useAtlasServices();
const {
  run,
  activity,
  scope,
  otherPoints = [], retiredNodes = [], layoutRevision = 0, atlas, folders = [], destination, ensureFolder,
} = defineProps<{
  scope?: ProjectScope;
  atlas?: Run;
  folders?: InvestigationFolder[];
  retiredNodes?: PrimarySource[];
  destination?: string;
  ensureFolder?: ()=>Promise<string|undefined>;
  layoutRevision?: number;
  otherPoints?: Run[];
  run: Run;
  activity?: CollectionActivity;
}>();

const emit = defineEmits<{ promote:[id:string]; addPrimary:[]; explorationVisible: [boolean]; updateRun: [Run] }>();
const writeBase = computed(() => '/runs/' + (atlas && destination ? destination : run.id));
const allPoints=computed(()=>[run,...otherPoints].filter(p=>p.role!=='atlas').sort((a,b)=>a.created-b.created || a.id.localeCompare(b.id)));
const membershipKey=computed(()=>atlas?.id ?? allPoints.value.map(p=>p.id).join(','));
const anchors=computed<{id:string;node:string;name:string}[]>((prior)=>{
  const next=allPoints.value.map(p=>({id:p.id,node:p.root.id,name:p.name}));
  return prior && JSON.stringify(next)===JSON.stringify(prior) ? prior : next;
});
const base = computed(() => scope ? '/projects/'+scope.project+'/atlas' : writeBase.value);
const viewId = computed(() => run.project ?? run.id);
const { hidden, temporary, hide, restore, restoreAll } = useHiddenNodes(viewId.value, archiveRead);
const graphRevision = computed(() =>
  atlas?.graphRevision ?? otherPoints.reduce((n, p) => n + p.graphRevision, run.graphRevision),
);
const recordRevision = shallowRef(0);
const evidenceRevision = shallowRef(graphRevision.value);
let recordTimer: ReturnType<typeof setTimeout> | undefined;
function publishRecordRevision() {
  clearTimeout(recordTimer);
  recordTimer = undefined;
  recordRevision.value++;
  evidenceRevision.value = graphRevision.value;
}
watch([membershipKey, () => atlas ? atlas.revision+atlas.graphRevision : allPoints.value.reduce((sum, p) => sum + p.revision, 0)], (next, previous) => {
  if (!scope) return;
  if (next[0] !== previous[0] || !allPoints.value.some(p => p.status === 'running')) {
    publishRecordRevision();
  } else {
    // Let an open record catch up during collection without competing with every frontier update.
    recordTimer ??= setTimeout(publishRecordRevision, 2500);
  }
});
onBeforeUnmount(() => clearTimeout(recordTimer));
let replayPoints: string[] | undefined;
const heldPoints = new Map<string, string[]>();
const holdPath = (point: string, token: string, action: string) =>
  '/runs/' + point + '/replay-holds/' + token + '/' + action;
const replayHold =
  archiveRead || run.example
    ? undefined
    : createReplayHold(
        async (token, action) => {
          const ids = heldPoints.get(token) ?? replayPoints ?? (atlas ? allPoints.value.map(p=>p.id) : scope?.ids ?? [run.id]);
          heldPoints.set(token, ids);
          const results = await Promise.allSettled(
            ids.map(async (point) => {
              const result = await call<{ held: boolean; run?: Run }>(
                holdPath(point, token, action),
                'POST',
              );
              if (result.run) emit('updateRun', result.run);
              return result.held;
            }),
          );
          if (action === 'release') heldPoints.delete(token);
          const failed = results.find((r) => r.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
          return { held: results.some((r) => r.status === 'fulfilled' && r.value) };
        },
        (token) => {
          for (const point of heldPoints.get(token) ?? [])
            window.navigator.sendBeacon?.('/api/v1' + holdPath(point, token, 'release'));
        },
      );
watch([() => run.status, () => run.reason], ([status, reason]) => {
  if (status !== 'paused' || reason !== replayPauseReason) replayHold?.verify();
});
const root = computed(() => atlas ? atlas.root.id : anchors.value[0]?.node ?? '');
const inspection = useInspection(noteDrafts.take(viewId.value));
const draftOwner = viewId.value;
onBeforeUnmount(() => noteDrafts.keep(draftOwner, inspection.drafts));
const entry = computed(() => inspection.entry);
const current = computed(() => entry.value?.view);
const inspectedId = computed(() => current.value?.type === 'node' ? current.value.id : '');
const { bookmarkIndex, tags, tagsByNode, displayedMarks, annotations, eligible, visibleAnnotations, annotationIds, primary,
  annotationRevision, chooseAnnotation, writeAnnotation, setNodeTag, saveMark, retry: retryAnnotations } = useInvestigationAnnotations({
  drafts: inspection.drafts, run: () => run, others: () => otherPoints, folders: () => folders, destination: () => destination,
  ensureFolder: () => ensureFolder?.(), shared: () => !!scope, durable: () => !!atlas,
  membership: () => membershipKey.value, base: () => base.value, writeBase: () => writeBase.value, node: () => inspectedId.value,
});
const activeIds = computed(() => new Set(activity?.nodes.map((n) => n.id)));
const revision = computed(() => [base.value,membershipKey.value, graphRevision.value].join('/'));
const nodeRevision = computed(() => revision.value + '/' + annotationRevision.value);

const restored = shallowRef(readCaseView(viewId.value).selected);
const selected = shallowRef(restored.value ?? (scope && allPoints.value.length>1 ? '' : root.value));
const scenario = shallowRef<(ScenarioOverlay & { folder?: string }) | null>(null);
const simRequest = shallowRef<{ transfer?: Relation; address?: Vertex; direction: TraceDirection; reference?: string } | null>(null);
function reconstruct(transfer: Relation, direction: TraceDirection = 'backward', reference?: string) {
  simRequest.value = { transfer, direction, reference };
  drawer('scenarios');
}
const simNode = shallowRef<string>();
const scenarioCamera = shallowRef<MapRequest | null>(null);
const mapKind = shallowRef('');
const focus = shallowRef('');
const pathPoint=shallowRef('');
const request = shallowRef<MapRequest | null>(null);
const flows = shallowRef(false);
const flowSettingsRequest = shallowRef(0);
const flowAmount = shallowRef<FlowAmountFilter>();
const flowAssets = shallowRef<FlowAsset[]>(readCaseView(viewId.value).flowAssets ?? []);
function setFlowAssets(next: FlowAsset[]) {
  const assets = readFlowAssets(next);
  if (JSON.stringify(assets) === JSON.stringify(flowAssets.value)) return;
  flowAmount.value = withinFlowAssets(flowAmount.value, assets);
  flowAssets.value = assets;
  rememberCase(viewId.value, { flowAssets: assets });
}
const mapDisplay = shallowRef(readCaseView(viewId.value).display);
function changeDisplay(patch: Partial<MapDisplay>) {
  mapDisplay.value = { ...mapDisplay.value, ...patch };
  rememberCase(viewId.value, { display: mapDisplay.value });
}
const flowPeriod = shallowRef(readCaseView(viewId.value).flowPeriod);
const replaying = shallowRef(false), arranging=shallowRef(false);
const replayRequest = shallowRef<ReplayOrigin>();
function setPeriod(period?: import('../../../../packages/core/flows.ts').FlowPeriod) {
  flowPeriod.value = period;
  rememberCase(viewId.value, { flowPeriod: period });
}
const picking = shallowRef<'a' | 'b' | null>(null);
const nodeSelection = useExportSelection<GraphNode>('noeuds-selectionnes');
const journalSelection = useExportSelection<Relation>('relations-selectionnees');
function clearExportSelections() { nodeSelection.clear(); journalSelection.clear(); }
function totalRecords(key: 'events' | 'nodes') {
  return atlas?.[key] ?? allPoints.value.reduce((sum, point) => sum + point[key], 0);
}
watch([() => totalRecords('events'), () => totalRecords('nodes')], ([events, nodes], [priorEvents, priorNodes]) => {
  if (events < priorEvents || nodes < priorNodes) clearExportSelections();
});
const nodeFilters = shallowRef(emptyNodeFilters);
const journalRequest = shallowRef<JournalRequest | null>(null);
const mapDetail = useMapDetail(() => viewId.value, { readCaseView, rememberCase });
const detail = computed(() => projectMapDetail(mapDetail.detail, scope && !atlas ? allPoints.value[0]?.id : undefined));
const change = mapDetail.change;
const previous = computed(() => mapDetail.previous);
const next = computed(() => mapDetail.next);
const move = mapDetail.move;
const panels = usePanels();
watch([flows, scenario], () => {
  if (!flows.value || scenario.value) panels.prioritize();
});
const organizerDock = shallowRef<HTMLElement | null>(null);
const { exploring, openedExploration, fromExploration, returnsToRecord, sheetExpanded, openExploration: showExploration,
  closeExploration, inspectRight, closeInspection, clearRecord, dismiss: dismissRight } = useRightPanel(
  () => panels.shown('right'), () => panels.show('right'), () => panels.close('right'), () => entry.value,
  saved => {
    inspection.restore(saved);
    const folder = 'folder' in saved.view ? saved.view.folder : undefined;
    if (atlas && folder && !folders.some(f => f.id === folder)) inspection.forgetFolder(folder);
    syncRecordSelection();
  },
);
function openExploration() {
  picking.value = null;
  showExploration();
}
watch(() => destination, next => {
  if (scenario.value?.folder && scenario.value.folder !== next) {
    scenario.value = null; simNode.value = undefined; scenarioCamera.value = null;
  }
});
watch(() => folders.map((f) => f.id), (ids, previous) => {
  if (!atlas) return;
  const live = new Set(ids);
  for (const id of previous ?? []) if (!live.has(id)) inspection.forgetFolder(id);
  for (const key of inspection.drafts.keys()) {
    const split = key.lastIndexOf('/');
    if (split >= 0 && !live.has(key.slice(split + 1))) inspection.drafts.delete(key);
  }
  if (scenario.value?.folder && !live.has(scenario.value.folder)) {
    scenario.value = null;
    simNode.value = undefined;
    scenarioCamera.value = null;
  }
}, { immediate: true });
let checkingLayerChange = false;
const restoredCheck = shallowRef(
  restored.value && restored.value !== root.value ? restored.value : null,
);

const grouped = computed(
  () =>
    (atlas?.nodes ?? allPoints.value.reduce((sum,p)=>sum+p.nodes,0)) > initialMapNodes ||
    detail.value.mode === 'compact' ||
    Object.keys(detail.value.groups).length > 0,
);

const mapBase = computed(() => focus.value && pathPoint.value ? '/runs/' + pathPoint.value : base.value);
const graphPath = computed(() =>
  query(
    mapBase.value + '/graph',
    focus.value
      ? { focus: focus.value, mode: 'path' }
      : {
          mode: detail.value.mode,
          groups: Object.keys(detail.value.groups).length
            ? JSON.stringify(detail.value.groups)
            : undefined,
          pin: detail.value.pin,
          near: grouped.value ? detail.value.near : undefined,
        },
  ),
);

const graph = useLiveMap(call, () => ({
  path: graphPath.value, members:membershipKey.value, points:scope && !atlas ? allPoints.value : undefined,
  kind: mapKind.value,
  flows: flows.value,
  revision: graphRevision.value,
  status: otherPoints.some((p) => p.status === 'running') ? 'running' : run.status,
  period: flowPeriod.value,
  amountFilter: flowAmount.value,
  assets: flowAssets.value,
  suspended: !!scenario.value || replaying.value || arranging.value,
}));

const params = computed(() => flowQuery(graphPath.value.split('?')[1] ?? '', mapKind.value,
  flows.value ? flowAmount.value : undefined, flows.value ? flowPeriod.value : undefined, flows.value ? flowAssets.value : undefined).toString());
const paintedScope = shallowRef<string>();
const inspectionScope = computed(() => flows.value ? paintedScope.value : params.value);
watch([inspectionScope, current], ([search, view]) => {
  if (view?.type === 'pair' && search !== undefined && search !== view.params)
    inspection.changePair({ params: search });
});

onMounted(() => {
  watch(
    [() => run.id, () => selected.value],
    () => {
      rememberCase(viewId.value, { selected: selected.value });
    },
    { immediate: true, flush: 'post' },
  );
});

onMounted(() => {
  watch(
    [
      () => selected.value,
      () => graph.data,
      () => graph.path,
      () => graphPath.value,
      () => detail.value,
      () => change,
      () => root.value,
      () => base.value,
    ],
    (_next, _previous, onCleanup) => {
      const id = restoredCheck.value;
      if (!id || !graph.data || graph.path !== graphPath.value) return;
      if (selected.value !== id || graph.data.nodes.some((n) => n.id === id)) {
        restoredCheck.value = null;
        return;
      }
      const controller = new AbortController();
      call(query(base.value + '/profile', { node: id }), 'GET', undefined, controller.signal).then(
        () => {
          if (!controller.signal.aborted) {
            restoredCheck.value = null;
            change({ ...detail.value, pin: id });
          }
        },
        (e) => {
          if (controller.signal.aborted) return;
          restoredCheck.value = null;
          if (e.status === 404) {
            if (checkingLayerChange) clearSelection();
            else {
              selected.value = root.value;
              request.value = { id: root.value };
            }
            change({ ...detail.value, pin: undefined, near: undefined });
          }
        },
      );
      onCleanup(() => controller.abort());
    },
    { immediate: true, flush: 'post' },
  );
});

const openOverview = () => (focus.value = '');
const openPath = (id: string) => {
  if (scope && !atlas) {
    const observed = graph.data?.nodes.find(n => n.id === id)?.pointIds ?? [];
    const owner = id === inspectedId.value && hasBranch.value ? branchPoint.value.id :
      observed.find(point => point === run.id) ?? observed[0] ?? (allPoints.value.length === 1 ? run.id : undefined);
    if (!owner) return;
    pathPoint.value = owner;
  } else pathPoint.value = '';
  focus.value = id;
};

function pick(id: string) {
  if (!picking.value || entry.value?.view.type !== 'pair') return;
  const side = picking.value;
  inspection.changePair({ [side]: id });
  picking.value = null;
  inspectRight();
  if (panels.compact) sheetExpanded.value = true;
  returnFocus('.flow-endpoint[data-point="' + side.toUpperCase() + '"] .flow-identity');
}

function highlight(id: string) {
  selected.value = id;
  if (entry.value?.view.type === 'node') inspection.visit({ type: 'node', id });
}

function clearSelection() {
  if ((scenario.value ? simNode.value === '' : !selected.value) && !entry.value && !picking.value) return;
  if (scenario.value) simNode.value = '';
  else {
    selected.value = '';
    request.value = null;
  }
  picking.value = null;
  inspection.clear();
  clearRecord();
}

function showNode(id: string, locate: boolean) {
  if (picking.value) {
    pick(id);
    return;
  }
  selected.value = id;
  inspection.visit({ type: 'node', id });
  inspectRight();
  if (locate && !hidden.value.has(id)) {
    if (!mapDisplay.value.nodes) changeDisplay({ nodes: true });
    if (focus.value || detail.value.near || !graph.data?.nodes.some((n) => n.id === id))
      change({ ...detail.value, pin: id, near: undefined });
    focus.value = '';
    request.value = { id };
  }
}
function locateNode(id: string) {
  picking.value = null;
  scenario.value = null;
  showNode(id, true);
}
function inspectMapNode(id: string) {
  const layer = scenario.value;
  if (!layer) return showNode(id, false);
  simNode.value = id;
  const steps = layer.scenario.steps.flatMap((step, index) =>
    step.from.id === id || step.to.id === id ? [{ step, order: index + 1 }] : []);
  const first = steps[0]?.step;
  if (!first) return;
  inspection.visit({
    type: 'passages', id, scenario: layer.scenario.id, archive: layer.simulation, folder: layer.folder,
    address: first.from.id === id ? first.from : first.to, steps,
  });
  inspectRight();
}
const inspectionTarget = computed(() => selected.value || run.root.id || anchors.value[0]?.node ||
  graph.data?.nodes.find(node => !node.count)?.id);
const hasInspectableNodes = computed(() => !!(entry.value || scenario.value || inspectionTarget.value || (atlas?.nodes ?? run.nodes)));
function toggleInspection() {
  if (right.value && !exploring.value) return closePanel('right');
  if (scenario.value && simNode.value) return inspectMapNode(simNode.value);
  if (entry.value) return inspectRight();
  const layer = scenario.value;
  const node = layer ? scenarioRoot(layer.scenario) : inspectionTarget.value;
  if (node) inspectMapNode(node);
  else returnFocus('.atlas-locator input');
}
defineExpose({ clearExportSelections, locateNode, openProof, openExploration, closeExploration });

function openProof(id: string, archive?: string, leg?: ReplayLeg) {
  picking.value = null;
  const source = inspection.entry?.view;
  const folder = !atlas || !archive ? undefined
    : scenario.value?.simulation === archive ? scenario.value.folder
    : source?.type === 'passages' && source.archive === archive ? source.folder : destination;
  inspection.visit({ type: 'proof', id, archive, folder, leg });
  inspectRight();
}

function pair(a: string, b: string, contextLink = false, receipt?: string) {
  if (receipt) return openProof(receipt);
  picking.value = null;
  inspection.visit({ type: 'pair', ...newPair(a, b, inspectionScope.value ?? params.value, contextLink) });
  inspectRight();
  if (panels.compact) sheetExpanded.value = true;
}
function resizeInspection() {
  const view = current.value;
  if (view?.type === 'pair' && !panels.compact) inspection.changePair({ expanded: !view.expanded });
  else sheetExpanded.value = !sheetExpanded.value;
}
function openPairFilters() {
  flows.value = true;
  flowSettingsRequest.value++;
  returnFocus('.flow-heading');
}
function locateInPair(id: string) {
  if (hidden.value.has(id)) return showNode(id, false);
  if (!mapDisplay.value.nodes) changeDisplay({ nodes: true });
  if (!graph.data?.nodes.some(node => node.id === id)) {
    if (focus.value || id.startsWith('group:')) return;
    change({ ...detail.value, pin: id });
  }
  if (panels.compact) sheetExpanded.value = false;
  selected.value = id;
  request.value = { id, preserveFilters: true };
}

async function drawer(tab: Drawer, toggle = false) {
  if(tab==='scenarios' && atlas && !destination && ensureFolder && !await ensureFolder()) return;
  picking.value = null;
  if (toggle && panels.shown('bottom') && panels.drawer === tab) panels.close('bottom');
  else panels.show('bottom', tab);
}
function openTransfers() {
  journalRequest.value = { node: '', side: '', kind: 'transfer' };
  drawer('journal');
  returnFocus('.dock-bottom h2');
}
function searchRecords(target: 'nodes' | 'journal', search: string) {
  if (target === 'journal') journalRequest.value = { search };
  else setNodeFilters({ ...emptyNodeFilters, search });
  void drawer(target);
  returnFocus(target === 'journal' ? '.journal' : '.node-table input');
}

function syncRecordSelection() {
  const view = entry.value?.view;
  if (view?.type === 'node') selected.value = view.id;
  if (view?.type === 'passages' && view.scenario === scenario.value?.scenario.id &&
      view.archive === scenario.value?.simulation) simNode.value = view.id;
}
function back(step: number) {
  picking.value = null;
  inspection.move(step);
  syncRecordSelection();
  returnFocus('.inspection-panel h2');
}

function returnFocus(selector: string) {
  void nextTick(() =>
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }),
  );
}

const navigatorSection = shallowRef<NavigatorSection>('groups');
function showNavigator(section: NavigatorSection | false) {
  if (!section) return closePanel('left');
  picking.value = null;
  navigatorSection.value = section;
  panels.show('left');
  returnFocus('.navigator-sections [aria-selected="true"]');
}

function closePanel(side: WorkspacePanel) {
  picking.value = null;
  if (side === 'right') return exploring.value ? closeExploration() : closeInspection();
  const activeDrawer = panels.drawer;
  panels.close(side);
  if (side === 'arrangement') returnFocus('.arrange-tools button');
  else returnFocus(side === 'left' ? '.map-explore-button' : '.drawer-toggle[data-tab="' + activeDrawer + '"]');
}
function toggleScenarioResults() {
  if (tab.value === 'scenarios') {
    panels.close('bottom');
    dismissRight();
    returnFocus('.sim-results');
  } else {
    drawer('scenarios');
    returnFocus('.dock-bottom h2');
  }
}

onMounted(() => {
  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (picking.value) {
      picking.value = null;
      inspectRight();
    } else if (panels.foreground === 'flow') {
      panels.prioritize();
      returnFocus('.flow-heading');
    } else if (panels.top) {
      const panel = (e.target as HTMLElement)?.closest('.dock');
      if (panel?.classList.contains('dock-left')) closePanel('left');
      else if (panel?.classList.contains('dock-right')) closePanel('right');
      else if (panel?.classList.contains('dock-bottom')) closePanel('bottom');
      else closePanel(panels.top);
    }
  }
  window.addEventListener('keydown', escape);
  onBeforeUnmount(() => window.removeEventListener('keydown', escape));
});

const locatedNode=shallowRef<Vertex>();
const inspectFromRecord = (n: Vertex) => {locatedNode.value=n;showNode(n.id,true);};
const hideTools = computed(() => !!picking.value && panels.compact);
const left = computed(() => !hideTools.value && panels.shown('left'));
const right = computed(() => !hideTools.value && panels.shown('right'));
const retainRight = computed(() => !hideTools.value && panels.requested('right'));
const bottom = computed(() => !hideTools.value && panels.shown('bottom'));
const fullExploration = computed(() => panels.compact && right.value && exploring.value);
watch(
  [() => exploring.value && right.value, () => run.id],
  ([visible]) => emit('explorationVisible', visible),
);
watch(
  () => base.value,
  () => {
    checkingLayerChange = true;
    if (selected.value && selected.value !== root.value) restoredCheck.value = selected.value;
  },
);
const inspectedMembership = shallowRef<{ id: string; ids: string[]; base: string }>();
const selectedNode = computed(() => {
  const view = current.value;
  return view?.type === 'node' ? graph.data?.nodes.find((n) => n.id === view.id) : undefined;
});
const memberIds = computed(
  () =>
    (current.value?.type === 'node' &&
    inspectedMembership.value?.id === current.value.id &&
    inspectedMembership.value.base === base.value
      ? inspectedMembership.value.ids
      : selectedNode.value?.pointIds ?? []),
);

const branchChoice = shallowRef('');
const sources = computed(() => [...allPoints.value, ...retiredNodes]);
const observedLayers = computed(()=>atlas ? sources.value.filter(p=>memberIds.value?.includes(p.id)).map(p=>({point:p.id,observed:true})) : eligible.value.filter(layer=>layer.observed));
const observedIds = computed(() => annotations.data ? observedLayers.value.map(p => p.point) : memberIds.value);
const trailSource = computed(() => [branchChoice.value, run.id, ...observedIds.value].find(id => observedIds.value.includes(id)));
const activeSource = computed(() => allPoints.value.find(p => p.id === trailSource.value));
const hasBranch = computed(() => atlas ? !!activeSource.value : !scope || allPoints.value.length === 1 || observedIds.value.length > 0);
const branchPoint = computed(() => activeSource.value ?? run);
const editableNode = computed(() => !scope || !!primary.value || (!!atlas && !archiveRead));
const pointName=(id:string)=>folders.find(f=>f.id===id)?.name ?? sources.value.find(p=>p.id===id)?.name ?? id;
const hiddenBy = computed(() => hidden.value.get(inspectedId.value));
const visibilityPoint = computed(() => hiddenBy.value ??
  visibilitySource(selectedNode.value, trailSource.value, run.id, sources.value));
const visibilityAction = computed(() => hiddenBy.value ? 'Réafficher ce nœud sur la carte' : 'Masquer ce nœud sur la carte');
function toggleInspectedNode() {
  const id = inspectedId.value;
  if (!id || scenario.value) return;
  if (hiddenBy.value) restore([id]);
  else {
    if (request.value?.id === id) request.value = null;
    hide(id, visibilityPoint.value);
  }
}
const proofRetry = shallowRef(0);
const selectedProof = useLoad<Relation>(() => {
  const view = current.value;
  if (view?.type !== 'proof' || ((!right.value || exploring.value) && !flows.value)) return null;
  return query(
    (view.archive && !atlas ? writeBase.value : base.value) +
      (view.archive ? '/simulations/' + view.archive + '/proof' : '/evidence'),
    { event: view.id },
  );
}, () => [current.value?.type === 'proof' && !current.value.archive ? recordRevision.value : 0, proofRetry.value].join('/'), undefined, undefined, archiveRead ? 'retain' : 'release');
const selectedPoints = computed(() => {
  const ids = current.value?.type === 'proof' ? selectedProof.data?.pointIds : memberIds.value;
  return sources.value.filter((p) => ids?.includes(p.id));
});
const replaySelection = computed(() => {
  const view = current.value;
  if (view?.type === 'proof' && !view.archive && selectedProof.data) {
    return evidenceOrigin(selectedProof.data, view.leg) ?? evidenceOrigin(selectedProof.data, 'arrival');
  }
  if (view && view.type !== 'node') return;
  return transactionOrigin(view?.id ?? selected.value);
});
function replayFrom(origin: ReplayOrigin) {
  picking.value = null;
  scenario.value = null;
  if (origin.evidence) inspection.visit({ type: 'proof', id: origin.evidence.id, leg: origin.evidence.leg });
  if (panels.drawer === 'journal' || panels.drawer === 'chronology' || panels.compact) panels.close('bottom');
  if (panels.compact) {
    dismissRight();
    panels.close('left');
  }
  flows.value = true;
  replayRequest.value = origin;
  returnFocus('.flow-heading');
}
function chooseJournalReplay() {
  drawer('journal');
  returnFocus('.journal');
}
const inspectionHeading = computed(() => {
  const view = current.value;
  const compactId = (id: string) => short(id.replace(/^[^:]+:(?:account|tx):/, ''));
  if (!view) return { title: '', icon: 'focus', context: '' };
  if (view.type === 'pair') return { title: 'Comparer', icon: 'link', context: '' };
  if (view.type === 'passages') return { title: 'Passages sur cette adresse', icon: 'split', context: view.address.label || short(view.address.value) };
  return view.type === 'node' ? { title: 'Fiche du nœud', icon: 'node', context: compactId(view.id) } :
    { title: 'Preuve de la relation', icon: 'file', context: selectedProof.data ? short(selectedProof.data.proof.tx) : '' };
});
const tab = computed(() => (!hideTools.value && panels.requested('bottom') ? panels.drawer : null));
const scenariosOpened = shallowRef(false);
watch(tab, value => { if (value === 'scenarios') scenariosOpened.value = true; }, { immediate: true });
const panelLayout = computed(() =>
  [
    left.value && !scenario.value,
    right.value,
    bottom.value,
    panels.compact,
    ...Object.values(panels.style),
  ].join('/'),
);

const layers = computed(() => [
  ...(graph.data ? [{ layer: null as ScenarioOverlay | null, suspended: !!scenario.value }] : []),
  ...(scenario.value ? [{ layer: scenario.value, suspended: false }] : []),
]);
function setMapKind(value: typeof mapKind.value) {
  mapKind.value = value;
}
function setSimNode(value: typeof simNode.value) {
  simNode.value = value;
}
function locateScenarioNode(id: string) {
  if (!mapDisplay.value.nodes) changeDisplay({ nodes: true });
  simNode.value = id;
  scenarioCamera.value = { id };
}
function setNodeFilters(value: typeof nodeFilters.value) {
  nodeFilters.value = value;
}
function openInspectedPath() {
  if (current.value?.type === 'node') openPath(current.value.id);
}
function inspectEvents(filters: {
  kind: string;
  side: import('../../../../packages/core/inspection.ts').Side | '';
}) {
  if (current.value?.type !== 'node') return;
  journalRequest.value = { node: current.value.id, ...filters };
  drawer('journal');
}
const mapSize = shallowRef<MapSpace>();
const workspaceStyle = computed(() => ({
  ...panels.style,
  '--map-tools-height': mapSize.value ? mapSize.value.toolbar + 'px' : undefined,
  '--map-reserve': mapSize.value ? mapSize.value.reserve + 'px' : undefined,
}));
const drawers = [
  ['journal', 'activity', 'Journal'],
  ['nodes', 'table', 'Table des nœuds'],
  ['chronology', 'time', 'Chronologie'],
  ['scenarios', 'split', 'Scénarios'],
] as const;
</script>

<template>
  <main
    class="atlas-workspace"
    :aria-label="$t('Explorateur de flux')"
    :style="workspaceStyle"
    :data-compact="panels.compact"
    :data-left="left && !scenario"
    :data-right="right"
    :data-pair-wide="right && !exploring && !panels.compact && current?.type === 'pair' && !!current.expanded"
    :data-organizing="panels.shown('arrangement')"
    :data-sheet-expanded="right && !exploring && panels.compact && sheetExpanded"
    :data-bottom="bottom"
  >
    <h1 class="visually-hidden">{{ $t('Carte des relations ·') }} {{ caseTitle(run) }}</h1>
    <div class="workspace-header-slot" :inert="fullExploration">
      <slot name="header" :base="base" :revision="nodeRevision" :locate="inspectFromRecord" :tags="tagsByNode" :search="searchRecords" />
    </div>
    <button v-if="atlas && !archiveRead && atlas.nodes===0" :inert="fullExploration" type="button" class="primary primary-button atlas-empty-action" @click="emit('addPrimary')"><Icon name="plus"/>{{ $t('Ajouter un nœud principal') }}</button>
    <div v-if="scope?.project && !archiveRead" ref="organizerDock" class="dock dock-arrangement"
      v-show="panels.compact && panels.shown('arrangement')" />
    <GraphMap
      v-for="{ layer, suspended } in layers"
      :key="layer ? 'scenario' : 'atlas'"
      :inert="fullExploration || suspended"
      :suspended="suspended"
      :organizing="!layer && panels.shown('arrangement')" :organizer-dock="panels.compact ? organizerDock : undefined"
      @update:organizing="value => value ? panels.show('arrangement') : panels.close('arrangement')"
      :activity="layer ? undefined : activity"
      :hidden-nodes="layer ? undefined : hidden"
      :marks="layer ? undefined : displayedMarks"
      :tags="tagsByNode"
      :onLocate="locateNode"
      @workspace-resize="mapSize = $event"
      :has-docks="left || right || bottom"
      :retain-navigator="!layer && !hideTools && panels.requested('left')"
      @prioritize="panels.prioritize"
      :graph="layer?.graph ?? graph.data!" :anchors="!layer && scope ? anchors : undefined" :project-id="!layer ? scope?.project : undefined" :layout-revision="layoutRevision"
      :graph-path="layer ? undefined : graph.path" :display="mapDisplay" :date-revision="scope ? recordRevision : run.revision"
      @change-display="changeDisplay"
      @arranging="arranging=$event"
      :countRevision="layer || flows ? undefined : graph.countRevision"
      :flows="!layer && flows"
      :flowSnapshot="layer ? undefined : graph.flow" @flow-scope="paintedScope = $event"
      :flowPath="mapBase + '/flows?' + params"
      :flow-settings-request="layer ? undefined : flowSettingsRequest"
      :amount-filter="flowAmount" :on-amount-filter="value => flowAmount = value"
      :flow-assets="flowAssets" :on-flow-assets="setFlowAssets"
      :period="flowPeriod" :liveRevision="graphRevision" :onPeriod="setPeriod"
      :onReplay="(active, ids) => { if (!layer) { replayPoints = ids; replaying = active; } }" :onEvidence="(id, leg) => openProof(id, undefined, leg)"
      :replay-selection="layer ? undefined : replaySelection" :replay-request="layer ? undefined : replayRequest"
      :on-choose-replay="chooseJournalReplay" @replay-handled="replayRequest = undefined"
      :replay-hold="layer ? undefined : replayHold"
      :onFlows="
        (enabled) => {
          flows = enabled;
        }
      "
      :example="run.example"
      :archived="
        layer
          ? {
              direction: layer.scenario.direction ?? 'forward',
              onProof: (id) => openProof(id, layer.simulation),
              exit: () => (scenario = null),
              resultsOpen: tab === 'scenarios',
              toggleResults: toggleScenarioResults,
            }
          : undefined
      "
      :root="layer ? scenarioRoot(layer.scenario) : root"
      :selected="layer ? simNode ?? scenarioRoot(layer.scenario) : selected"
      :kind="layer ? '' : mapKind"
      :setKind="layer ? () => {} : setMapKind"
      :caseId="viewId"
      :refreshing="!layer && graph.readingFlows"
      :pathView="
        layer ? 'scenario/' + layer.scenario.id : graph.path.includes('mode=path') ? graph.path : ''
      "
      :detail="layer ? defaultDetail : detail"
      :onDetail="change"
      :onStageDetail="mapDetail.stage"
      :previous="previous"
      :next="next"
      :onMove="move"
      :request="layer ? scenarioCamera : request"
      :pending="!layer && graph.path !== graphPath && !graph.error"
      :error="layer ? undefined : graph.error"
      :onRetry="graph.retry"
      :onOverview="layer ? () => (scenario = null) : openOverview"
      :onPath="openPath"
      :onNode="(n) => inspectMapNode(n.id)"
      :onHighlight="layer ? setSimNode : highlight"
      :onClearSelection="clearSelection"
      :onPair="pair"
      :picking="!!picking"
      :onPick="pick"
      :navigator="left && !layer"
      :navigator-section="navigatorSection"
      :on-navigator="showNavigator"
      :panelLayout="panelLayout"
      :onGroupTable="
        (group) => {
          nodeFilters = { ...emptyNodeFilters, group };
          drawer('nodes');
        }
      "
    >
      <template #hidden-nodes="{ lookup }">
        <HiddenNodesPanel :hidden="hidden" :sources="sources" :example="run.example"
          :lookup="lookup" :temporary="temporary || archiveRead"
          @restore="restore" @restore-all="restoreAll" @inspect="locateNode" />
      </template>
      <template #pick>
        <div v-if="picking && !layer" class="pick-banner" role="status">
          <Icon name="target" :size="16" />
          {{ $t('Choisir le point') }} {{ picking.toUpperCase() }} {{ $t('sur la carte') }}
          <button
            @click="
              () => {
                picking = null;
                inspectRight();
              }
            "
          >
            {{ $t('Annuler') }}
          </button>
        </div>
      </template>
      <template #caption>
        <div class="atlas-caption">
          <ChainBadge :chain="run.root.chain" />
          <span>
            <b>{{ number(layer?.graph.totalNodes ?? (scope ? graph.data?.totalNodes : run.nodes)) }}</b>
            {{ $t('nœuds') }}
          </span>
          <i />
          <span>
            <b>{{ number(layer?.graph.totalEvents ?? (scope ? graph.data?.totalEvents : run.events)) }}</b>
            {{ $t('relations') }}
          </span>
        </div>
      </template>
      <template #nav-resize>
        <Splitter v-bind="panels.sizeProps('left')" :label="$t('le navigateur')" />
      </template>
    </GraphMap>
    <div v-if="!graph.data && !scenario" :inert="fullExploration" class="atlas-loading" role="status">
      {{ $message(graph.error) || $t('Chargement de la carte…') }}
      <button v-if="graph.error" class="secondary small-button" @click="graph.retry()">
        {{ $t('Réessayer') }}
      </button>
    </div>
    <div
      v-if="openedExploration || (retainRight && entry)"
      v-show="right && (exploring || entry)"
      class="dock dock-right"
      :class="{ 'exploration-dock': exploring }"
    >
      <div v-if="openedExploration" v-show="exploring" class="exploration-view">
        <slot name="exploration" :visible="right && exploring" :close="closeExploration" :returnsToRecord="returnsToRecord" />
      </div>
      <template v-if="retainRight && !exploring && entry && current">
        <InspectionPanel
          v-bind="inspectionHeading"
          :entry="entry" :back="!!inspection.back" :next="!!inspection.next"
          :compact="panels.compact" :expanded="!panels.compact && current.type === 'pair' ? !!current.expanded : sheetExpanded"
          :from-exploration="fromExploration" @exploration="openExploration"
          @resize="resizeInspection" @close="closePanel('right')" @move="back"
        >
          <template v-if="current.type === 'node'" #actions>
            <BranchCommand v-if="hasBranch && !archiveRead && !branchPoint.example && branchPoint.options.explorationMode !== 'manual'"
              icon-only :key="branchPoint.id + current.id" :run="branchPoint" :node="current.id" />
            <BookmarkControl v-if="editableNode && (!archiveRead || (scope ? primary?.color : bookmarkIndex.has(current.id)))" :key="current.id"
              :node="current.id" :color="scope ? primary?.color ?? undefined : bookmarkIndex.get(current.id)?.color" :readonly="archiveRead" :save="saveMark" />
            <button v-if="!scenario" type="button" class="inspection-action node-visibility"
              :aria-label="$t(visibilityAction)" :aria-pressed="!!hiddenBy"
              :title="$t(visibilityAction) + ' · ' + $t('Couche') + ' ' + pointName(visibilityPoint)"
              @click="toggleInspectedNode">
              <Icon :name="hiddenBy ? 'eyeOff' : 'eye'" :size="17" />
            </button>
          </template>
          <Inspector
            v-if="current.type === 'node'"
            :key="entry.key"
            :preview="selectedNode ?? (locatedNode?.id === inspectedId ? locatedNode : undefined)" :run="branchPoint" :anchor-names="scope ? anchors.filter(a=>a.node===inspectedId).map(a=>a.name) : undefined"
            :note="scope ? primary?.note ?? '' : undefined" :save-note="scope ? (node,body)=>writeAnnotation(node,{kind:'note',value:body}) : undefined" :note-key="annotationIds.join(',')"
            :record-revision="scope ? recordRevision : undefined" :evidence-revision="scope ? evidenceRevision : undefined"
            :node="current.id" :read-base="base" :editable="editableNode" :has-branch="hasBranch" :project-trail="atlas ? { point: trailSource } : undefined" @membership="(id,ids)=>inspectedMembership={id,ids,base}"
            :live="activeIds.has(current.id)"
            :drafts="inspection.drafts"
            :view="entry.profile" @view="entry.profile = $event"
            :onSelect="inspectFromRecord"
            :onPath="openInspectedPath"
            :onEvidence="openProof"
            :onReplayFrom="replayFrom"
            :onEvents="inspectEvents"
            :onSimulate="archiveRead || run.example ? undefined : reconstruct"
            :onScenarioAddress="archiveRead || run.example ? undefined : (address) => {
              simRequest = { address, direction: 'backward' }; drawer('scenarios');
            }"
          >
            <template #tags>
              <div v-if="hiddenBy && !scenario" class="node-hidden-note" role="status">
                <Icon name="eyeOff" :size="14" />
                <span>{{ $t('Masqué sur la carte') }} · {{ $t('Couche') }} {{ pointName(hiddenBy) }}
                  <button type="button" class="profile-link" @click="showNavigator('hidden')">{{ $t('Voir les masqués') }}</button>
                </span>
                <button type="button" class="profile-link" @click="toggleInspectedNode">{{ $t('Réafficher') }}</button>
              </div>
              <NodeTagEditor :key="(primary?.point ?? run.id) + '/' + current.id" :node="current.id" :point="primary?.point ?? run.id"
                :tags="tagsByNode.get(current.id) ?? []" :choices="tags.data ?? []" :points="atlas ? folders : [run, ...otherPoints]"
                :editable="editableNode && !archiveRead && !run.example" :ready="!!tags.data" :error="tags.error"
                :save="setNodeTag" @retry="retryAnnotations" />
            </template>
            <template #annotations>
              <p v-if="atlas && selectedPoints.length" class="layer-memberships">{{ $t('Nœuds principaux à l’origine de la découverte') }} · {{ selectedPoints.map(p => p.name).join(' · ') }}</p>
              <details v-if="scope && visibleAnnotations.length" class="layer-annotations">
                <summary>{{ $t('Dossiers d’annotation') }} · {{ annotationIds.map(pointName).join(' · ') }}</summary>
                <label v-for="layer in visibleAnnotations" :key="layer.point">
                  <input v-if="!atlas && !archiveRead && !run.example" type="checkbox" :checked="annotationIds.includes(layer.point)"
                    :disabled="annotationIds.length === 1 && annotationIds[0] === layer.point" @change="chooseAnnotation(layer.point)" />
                  <strong>{{ pointName(layer.point) }}</strong>
                  <i v-if="layer.color" :style="{ background: layer.color }" :title="$t('Repère')" />
                  <small v-if="layer.note">{{ layer.note }}</small>
                </label>
              </details>
              <p v-if="annotations.error" role="alert">{{ $message(annotations.error) }}
                <button class="profile-link" @click="retryAnnotations">{{ $t('Réessayer') }}</button>
              </p>
            </template>
            <template #branch>
              <button v-if="atlas && !archiveRead && !allPoints.some(p=>p.root.id===inspectedId)" class="secondary small-button" @click="emit('promote',inspectedId)">{{ $t('Définir comme nœud principal') }}</button>
              <label v-if="observedLayers.length > 1" class="branch-layer"
                :title="$t('Ce choix détermine le chemin, les actions de branche et le classement dans la liste des nœuds masqués.')">
                {{ $t('Nœud principal de référence') }}
                <select :value="trailSource" @change="branchChoice=($event.target as HTMLSelectElement).value">
                  <option v-for="layer in observedLayers" :key="layer.point" :value="layer.point">{{ pointName(layer.point) }}</option>
                </select>
              </label>
            </template>
          </Inspector>
          <ScenarioPassages v-else-if="current.type === 'passages'" :view="current" :limit="entry.passageLimit"
            @more="entry.passageLimit += 30" @proof="openProof" />
          <template v-else>
            <PairSheet
              v-if="current.type === 'pair'"
              :key="entry.key"
              :base="mapBase"
              :ready="inspectionScope !== undefined && right"
              :marks="displayedMarks" :hidden="hidden" :tags="tagsByNode"
              :locate="locateInPair" :compare="pair" :open-filters="openPairFilters"
              :set-kind="setMapKind" :locked="replaying"
              @editing="panels.compact && (sheetExpanded = true)"
              :revision="graph.flow?.revision ?? run.graphRevision"
              :statusRevision="String(run.revision)"
              :nodes="graph.data?.nodes ?? []"
              :value="current"
              :change="inspection.changePair"
              :pick="
                (side) => {
                  picking = side;
                }
              "
              :onEvidence="openProof"
            />
            <Evidence
              v-else
              :key="entry.key"
              :read-base="base" :relation="selectedProof.data" :error="selectedProof.error" :onReplayFrom="replayFrom"
              :run="run" :sources="scope ? selectedPoints.map(p => p.name) : []" :on-retry="() => proofRetry++"
              :onNode="inspectFromRecord"
              :onCompare="pair"
              :archive="current.archive"
              :onSimulate="archiveRead || run.example ? undefined : reconstruct"
              :timeline="
                (event) => {
                  journalRequest = { event };
                  drawer('chronology');
                }
              "
            />
          </template>
        </InspectionPanel>
      </template>
      <Splitter
        v-if="right && (!exploring || !panels.compact)"
        v-bind="panels.sizeProps('right')"
        :expandable="panels.compact && !exploring" :expanded="sheetExpanded"
        @expand="sheetExpanded = $event"
        :label="exploring ? $t('le panneau Exploration') : $t('l’inspection')"
      />
    </div>
    <section class="dock dock-bottom" :hidden="!bottom" :inert="fullExploration" :aria-label="$t('Données du dossier')">
      <header class="pane-head">
        <span class="pane-icon">
          <Icon :name="drawers.find((d) => d[0] === tab)?.[1] ?? 'table'" :size="16" />
        </span>
        <h2 tabindex="-1">{{ $t(drawers.find((d) => d[0] === tab)?.[2]) }}</h2>
        <button
          class="icon-btn icon-button"
          :aria-label="$t('Fermer le tiroir')"
          @click="closePanel('bottom')"
        >
          <Icon name="close" :size="15" />
        </button>
      </header>
      <div class="pane-body">
        <NodeTable :selection="nodeSelection" @purged="clearExportSelections"
          :example="run.example"
          v-if="tab === 'nodes'"
          :base="base"
          :revision="nodeRevision"
          :tags="tagsByNode"
          :filters="nodeFilters"
          :onFilter="setNodeFilters"
          :selected="selected"
          :onSelect="inspectFromRecord"
        />
        <Scenarios v-if="scenariosOpened && (!atlas || destination)"
          @open-transfers="openTransfers"
          :key="atlas ? destination : undefined" :folder="atlas ? destination : undefined" :base="writeBase" :durable="!!atlas" :scope="scope"
          :run="run"
          :visible="tab === 'scenarios'"
          :request="simRequest"
          :overlay="scenario"
          :selected-node="simNode" @locate="locateScenarioNode"
          :onOverlay="
            (v) => {
              scenario = v ? { ...v, folder: atlas ? destination : undefined } : null;
              simNode = undefined;
              scenarioCamera = null;
            }
          "
          :onProof="openProof"
        />
        <Journal :selection="journalSelection"
          :base="base"
          :revision="revision"
          :tab="tab"
          :request="journalRequest"
          :onTab="drawer"
          :inspectNode="inspectFromRecord"
          :onReplayFrom="replayFrom"
          :onSimulate="archiveRead || run.example ? undefined : reconstruct"
          :onEvidence="openProof"
        />
      </div>
      <Splitter v-if="bottom" v-bind="panels.sizeProps('bottom')" :label="$t('le tiroir')" />
    </section>
    <footer :inert="fullExploration" class="atlas-dockbar">
      <nav :aria-label="$t('Outils du dossier')">
        <button
          v-for="[id, icon, label] in drawers"
          :key="id"
          class="drawer-toggle"
          :data-tab="id"
          :aria-pressed="bottom && tab === id"
          :aria-label="$t(label)"
          :title="$t(label)"
          @pointerenter="prepareDrawer(id)"
          @focus="prepareDrawer(id)"
          @click="drawer(id, true)"
        >
          <Icon :name="icon" :size="16" />
          <span :class="{ 'full-tab-label': id === 'nodes' }">{{ $t(label) }}</span>
          <span v-if="id === 'nodes'" class="compact-tab-label">{{ $t('Nœuds') }}</span>
        </button>
      </nav>
      <div class="root-readout">
        <i />
        {{ $t('Nœuds principaux') }} <b>{{ allPoints.length }}</b>
      </div>
      <button
        class="inspection-toggle"
        :aria-label="$t('Inspection')"
        :aria-pressed="right && !exploring"
        :disabled="!hasInspectableNodes"
        :title="hasInspectableNodes ? undefined : $t('Aucun nœud à inspecter')"
        @click="toggleInspection"
      >
        <Icon name="focus" :size="16" />
        <span>{{ $t('Inspection') }}</span>
      </button>
    </footer>
  </main>
</template>

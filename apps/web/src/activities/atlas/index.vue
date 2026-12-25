<script setup lang="ts">
import { usePointCommands } from './use-point-commands.ts';
import { caseTitle, transportAction } from '../../workspace/cases.ts';
import './style.scss';
import { computed, defineAsyncComponent, shallowRef, watch, onMounted } from 'vue';
import Locator from '../../workspace/Locator.vue';
import ExplorationPanel from '../../workspace/ExplorationPanel.vue';
import RestoreCase from '../../workspace/RestoreCase.vue';
import RenameCase from '../../workspace/RenameCase.vue';
import {
  chains,
  defaults,
  short,
  type Options,
  type Run,
} from '../../../../../packages/core/model.ts';
import type { Candidate } from '../../../../../packages/core/input.ts';
import { storageLabel } from '../../../../../packages/core/storage.ts';
import {
  diagnoseExploration,
  idleActivity,
  type OperationsOverview,
} from '../../../../../packages/core/supervision.ts';
import { date, number } from '../../api.ts';
import Icon from '../../ui/Icon.vue';
import AtlasWelcome from '../../workspace/AtlasWelcome.vue';
import Modal from '../../ui/Modal.vue';
import ChainBadge from '../../inspection/ChainBadge.vue';
import SourceRow from '../../workspace/SourceRow.vue';
import CaseWorkspace from '../../workspace/CaseWorkspace.vue';

import AtlasHeader from '../../workspace/AtlasHeader.vue';
import { type Source, type Dialog, statusLabel } from '../../workspace/cases.ts';
import { useDossiers, useAtlasServices, useCurrentRun, useTransmissions } from './composables.ts';
import DeletionProgress from './DeletionProgress.vue';
import { useCaseDeletions } from './use-case-deletions.ts';
import {
  ProjectScope,
  type Project,
  type ProjectDetail,
} from '../../../../../packages/core/projects.ts';
import PointForm from '../../workspace/PointForm.vue';
import ProjectLibrary from '../../workspace/ProjectLibrary.vue';
import InvestigationFolders from '../../workspace/InvestigationFolders.vue';
import ProjectLayers from '../../workspace/ProjectLayers.vue';
import { mergeRun, useProjectSession } from './use-project-session.ts';
const StorageDialog = defineAsyncComponent(() => import('../../workspace/StorageDialog.vue'));
const Settings = defineAsyncComponent(() => import('../../workspace/Settings.vue'));
const ExportDialog = defineAsyncComponent(() => import('../../workspace/ExportDialog.vue'));
const dossiers = useDossiers();
const {
  call,
  stream,
  useLoad,
  views: { forgetCaseView, forgetAllCaseViews },
} = useAtlasServices();
const id = shallowRef('');
const openingWorkspace = shallowRef(true);
const dialog = shallowRef<Dialog>(null);
const storageCase = shallowRef<Run>();
const deleteTarget = shallowRef<Run | null>(null);
const renameTarget = shallowRef<Run>();
const settings = shallowRef<Options>(defaults);
const depth = shallowRef(1);
const name = shallowRef('');
const input = shallowRef('');
const choices = shallowRef<Candidate[]>([]);
const busy = shallowRef(false);
const error = shallowRef('');
const caseVersion = shallowRef(0);
const {
  entries: deletions,
  unavailable: deletionStatusUnavailable,
  submit: submitDeletion,
  dismiss: dismissDeletion,
} = useCaseDeletions(
  computed(() => dialog.value === 'cases' || dialog.value === 'layers'),
  () => {
    caseVersion.value++;
  },
);
const workspace = shallowRef<InstanceType<typeof CaseWorkspace> | null>(null);
const panelVisible = shallowRef(false);
const cloneOf = shallowRef<Run>();
const clock = shallowRef(0);
const transmissions = useTransmissions();
const session = useProjectSession({ call, stream }, reconcileProject);
const { projectId, project, activity: projectActivity, opening, disconnected } = session;
const { run, retry, activity } = useCurrentRun(computed(()=> projectId.value ? '' : id.value), error, forgetActive);
const addedPoint = shallowRef<Run>();
const removedView = shallowRef('');

onMounted(() => {
  watch(
    [() => id.value],
    () => {
      if (removedView.value && removedView.value !== id.value) {
        // The old renderer has now flushed its final camera before unmounting.
        forgetCaseView(removedView.value);
        removedView.value = '';
      }
    },
    { immediate: true, flush: 'post' },
  );
});

function savedSelection(key: string) {
  try {
    const value = localStorage.getItem(key) || '';
    return /^[a-zA-Z0-9_-]{1,120}$/.test(value) ? value : '';
  } catch {
    return '';
  }
}
const targets = shallowRef<string[]>([]);
const chosenFolder=shallowRef('');
const destination=computed(()=>project.value?.folders?.find(f=>f.id===chosenFolder.value)?.id ?? project.value?.folders?.[0]?.id ?? '');
let pendingFolder: Promise<string | undefined> | undefined;
let resolveFolder: ((id?: string) => void) | undefined;
function ensureFolder(): Promise<string | undefined> {
  if (destination.value) return Promise.resolve(destination.value);
  pendingFolder ??= new Promise(resolve => { resolveFolder = resolve; });
  dialog.value = 'folderNew';
  return pendingFolder;
}
function releaseFolder(id?: string) {
  resolveFolder?.(id);
  resolveFolder = undefined;
  pendingFolder = undefined;
}
function finishFolder() {
  releaseFolder();
  dialog.value = null;
}
async function folderChanged(owner: string, created?: string) {
  if (owner !== projectId.value) return;
  const current = session.owner();
  try {
    await session.refresh(owner);
    if (!current() || !created || !project.value?.folders?.some(f => f.id === created)) return;
    chosenFolder.value = created;
    if (dialog.value === 'folderNew') { releaseFolder(created); dialog.value = null; }
  } catch (cause) {
    if (current()) { error.value = (cause as Error).message; releaseFolder(); }
  }
}
async function promoteNode(node: string) {
  const current = session.owner(), owner = projectId.value;
  try {
    const p = await call<Run>('/projects/' + owner + '/primary-nodes', 'POST', { node, options: settings.value, depth: 1 });
    if (!current()) return;
    includePoint(p);
    await session.refresh(owner);
    if (current() && project.value?.points.some(point => point.id === p.id)) open(p.id);
  } catch (cause) { if (current()) error.value = (cause as Error).message; }
}
const points = computed(() => (project.value?.points ?? []).filter(
  p => !deletions.value.some(d => d.id === p.id && d.phase !== 'unconfirmed')));
const pointIds = computed(() => points.value.map(p=>p.id));
const scope = computed(() => project.value?.atlas ? new ProjectScope(projectId.value,project.value.atlas.id,[],true) : projectId.value && id.value && pointIds.value.includes(id.value)
  ? new ProjectScope(projectId.value,id.value,pointIds.value,true) : undefined);
function saveTargets(ids: string[]) {
  targets.value = Array.from(new Set(ids));
  try { localStorage.setItem('tracer.targets.'+projectId.value,JSON.stringify(targets.value)); } catch {}
}
function setProject(value: string) {
  if (value !== projectId.value) {
    releaseFolder();
    chosenFolder.value = '';
    targets.value = [];
    addedPoint.value = undefined;
  }
  session.select(value);
}
function enterProject(next: ProjectDetail, preferredPoint?: string) {
  setProject(next.id);
  session.publish(next);
  next = project.value!;
  let stored: unknown;
  try { stored=JSON.parse(localStorage.getItem('tracer.targets.'+next.id) ?? 'null'); } catch {}
  saveTargets(Array.isArray(stored) ? stored.filter(id=>next.points.some(p=>p.id===id)) : next.points.slice(0,1).map(p=>p.id));
  open(next.points.find(p=>p.id===preferredPoint)?.id ?? next.points[0]?.id ?? next.atlas?.id ?? '');
}
function reconcileProject(next: ProjectDetail) {
  const members = new Set(next.points.map(point => point.id));
  if (targets.value.some(key => !members.has(key))) saveTargets(targets.value.filter(key => members.has(key)));
  if (id.value && id.value !== next.atlas?.id && !members.has(id.value)) open(next.points[0]?.id ?? next.atlas?.id ?? '');
  else if (!id.value && next.points.length) open(next.points[0].id);
}
function includePoint(p: Run & {membershipRevision?:number}) {
  if (!project.value || project.value.id!==p.project) return;
  if ((p.membershipRevision ?? Infinity) < (project.value.membershipRevision ?? 0)) return;
  session.publish({ ...project.value, membershipRevision: p.membershipRevision ?? project.value.membershipRevision,
    points: [...project.value.points.filter(other => other.id !== p.id), p] });
  saveTargets([...targets.value,p.id]);
}
const readProject = (id: string, signal: AbortSignal) => call<ProjectDetail>('/projects/' + id, 'GET', undefined, signal);
async function navigate(label: string, work: (signal: AbortSignal) => Promise<void>) {
  const signal = session.begin(label);
  error.value = '';
  try { await work(signal); }
  catch (cause) { if (!signal.aborted) error.value = (cause as Error).message; }
  finally { if (!signal.aborted) { opening.value = ''; openingWorkspace.value = false; } }
}
function openProject(value: Project) {
  return navigate(value.name, async signal => {
    const next = await readProject(value.id, signal);
    if (!signal.aborted) enterProject(next);
  });
}
function createProject(name: string) {
  return navigate(name, async signal => {
    const next = await call<ProjectDetail>('/projects', 'POST', { name });
    if (signal.aborted) return;
    enterProject(next);
    if (!next.atlas) show('new');
  });
}
async function readPoint(key: string, signal: AbortSignal) {
  const point = await call<Run>('/runs/' + key, 'GET', undefined, signal);
  if (signal.aborted) return;
  if (point.project) {
    const next = await readProject(point.project, signal);
    if (!signal.aborted) enterProject(next, point.id);
  } else { setProject(''); open(key); run.value = point; }
}
function openSavedPoint(key: string) {
  return navigate('Ouverture du projet…', signal => readPoint(key, signal));
}
function restoreBackup(file: File) {
  return navigate('Vérification et restauration…', async signal => {
    const key = await transmissions.restore(file);
    if (!signal.aborted) { caseVersion.value++; await readPoint(key, signal); }
  });
}
function initializeWorkspace() {
  openingWorkspace.value = true;
  return navigate('Ouverture du projet…', async signal => {
    const savedProject = savedSelection('tracer.project'), savedPoint = savedSelection('tracer.dossier');
    if (savedPoint && !savedProject) {
      try { await readPoint(savedPoint, signal); return; }
      catch (reason) {
        if (signal.aborted || (reason as { status?: number }).status !== 404) throw reason;
        forgetCaseView(savedPoint);
      }
    }
    const projects = await call<Project[]>('/projects', 'GET', undefined, signal);
    if (signal.aborted) return;
    const selected = projects.find(item => item.id === savedProject) ?? (projects.length === 1 ? projects[0] : undefined);
    if (selected) {
      const next = await readProject(selected.id, signal);
      if (!signal.aborted) enterProject(next, savedPoint);
    } else {
      setProject(''); open('');
      if (projects.length) show('projects'); else forgetAllCaseViews();
    }
  });
}
onMounted(initializeWorkspace);

function togglePoint(key: string) {
  saveTargets(targets.value.includes(key) ? targets.value.filter(id=>id!==key) : [...targets.value,key]);
}
function locatePoint(point: Run) {
  dialog.value=null;
  workspace.value?.locateNode(point.root.id);
}
function inspectPoint(point: Run) {
  open(point.id);
  workspace.value?.openExploration();
}
const targeted = computed(()=>points.value.filter(p=>targets.value.includes(p.id)));
async function controlTargets(action: 'pause' | 'resume') {
  if (!project.value) return control(action);
  const owner = session.owner();
  const chosen = targeted.value.filter(p => transportAction(p) === action && !commands.get(p.id)?.pending);
  let index = 0;
  async function worker() {
    while (owner() && index < chosen.length) {
      const point = chosen[index++];
      const current = points.value.find(p => p.id === point.id);
      if (current && transportAction(current) === action) await controlPoint(current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, chosen.length) }, worker));
}
async function controlPoint(point: Run) {
  const action = transportAction(point);
  if (action && await send(point, { action })) caseVersion.value++;
}
async function storageChanged() {
  caseVersion.value++;
  clock.value++;
  const current = session.owner();
  try { await session.refresh(); }
  catch (cause) { if (current()) error.value = (cause as Error).message; }
}
const base = computed(() => '/runs/' + id.value);
const active = computed(() => points.value.find(p=>p.id===id.value) ?? (project.value?.atlas?.id===id.value ? project.value?.atlas : run.value?.id === id.value ? run.value : undefined));
watch(active, value=>{ if(value?.project && run.value!==value) run.value=value; },{flush:'sync'});
watch(
  () => active.value?.project,
  (value) => {
    if (value && value !== projectId.value) setProject(value);
  },
  { immediate: true },
);
const otherPoints = computed(() => points.value.filter(p => p.id !== id.value));
watch(
  [id, panelVisible, () => active.value?.status],
  ([, visible, status], _, cleanup) => {
    if (visible || status === 'running') {
      const timer = setInterval(() => {
        if (!document.hidden) clock.value++;
      }, 5000);
      cleanup(() => clearInterval(timer));
    }
  },
  { immediate: true },
);
const overview = useLoad<OperationsOverview>(
  () => (active.value ? base.value + '/operations?view=summary' : null),
  () =>
    [
      clock.value,
      active.value?.status,
      active.value?.options.explorationMode,
      active.value?.storageIssue,
      active.value?.storageScope,
      panelVisible.value,
    ].join('/'),
);
const diagnosis = computed(() => {
  const r = active.value;
  if (!r) return;
  return overview.data?.revision === r.revision
    ? overview.data.diagnosis
    : diagnoseExploration(r, overview.data);
});
function accept(updated: Run) {
  const current = project.value;
  if (current && current.id === updated.project) {
    if (current.atlas?.id === updated.id) session.publish({ ...current, atlas: updated });
    else if (current.points.some(point => point.id === updated.id)) {
      session.publish({ ...current, points: current.points.map(point => point.id === updated.id ? updated : point) });
    }
  }
  if (updated.id === id.value) run.value = mergeRun(run.value ?? undefined, updated);
}
async function renameCase(target: string, name: string) {
  accept(await dossiers.rename(target, name));
  caseVersion.value++;
}
const { commands, send, clear: clearCommand } = usePointCommands(
  dossiers, () => project.value ? points.value : active.value ? [active.value] : [], accept,
);
const feedback = computed(() => commands.get(id.value));
function setMode(mode: 'auto' | 'manual') {
  if (active.value) void send(active.value, { action: 'mode', mode });
}

const list = useLoad<Run[]>(
  () => (dialog.value === 'cases' ? '/runs' : null),
  () => caseVersion.value,
);
const visibleCases = computed(() => {
  const hidden = new Set(
    deletions.value.filter((entry) => entry.phase !== 'unconfirmed').map((entry) => entry.id),
  );
  return list.data?.filter((item) => !hidden.has(item.id));
});

const sources = useLoad<Source[]>(
  () => (dialog.value === 'sources' ? '/sources' : null),
  () => caseVersion.value,
);

function forgetActive(removed: string) {
  const legacyCase = run.value?.id === removed && !run.value.project;
  removedView.value = removed;
  run.value = undefined;
  id.value = '';
  dialog.value = projectId.value ? 'layers' : legacyCase ? 'cases' : 'projects';
  if (deleteTarget.value?.id === removed) deleteTarget.value = null;
  if (renameTarget.value?.id === removed) renameTarget.value = undefined;
  caseVersion.value = caseVersion.value + 1;
  try {
    if (localStorage.getItem('tracer.dossier') === removed)
      localStorage.setItem('tracer.dossier', '');
  } catch {}
}

function open(next: string) {
  if (next !== id.value) {
    run.value = points.value.find((p) => p.id === next);
    panelVisible.value = false;
    cloneOf.value = undefined;
  }
  id.value = next;
  dialog.value = null;
  error.value = '';

  try {
    localStorage.setItem('tracer.dossier', next);
  } catch {}
}

async function launch(candidate: Candidate) {
  const current = session.owner();
  busy.value = true;
  error.value = '';
  try {
    const request = {
      input: input.value.trim(),
      candidate: candidate.node.id,
      options: settings.value,
      depth: depth.value,
      name: name.value,
    };
    const r = projectId.value
      ? await call<Run>('/projects/' + projectId.value + '/primary-nodes', 'POST', request)
      : await dossiers.create(request);
    if (!current()) return;
    includePoint(r);
    caseVersion.value++;
    if (!id.value || !projectId.value || id.value===project.value?.atlas?.id) { open(r.id); run.value=r; }
    else { dialog.value=null; addedPoint.value=r; }
    input.value = '';
    depth.value = 1;
  } catch (e) {
    if (current()) error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

// Keep the one-level example local to this dialog, including the network
// chooser and collection settings. Other points keep their previous limits.
let beforeExample: Options | undefined;
function useBitcoinExample() {
  beforeExample ??= settings.value;
  settings.value = { ...settings.value, explorationMode: 'manual' };
}
watch(dialog, next => {
  if (!beforeExample || next === 'new' || next === 'newSettings' || next === 'network') return;
  settings.value = beforeExample;
  beforeExample = undefined;
});

function submit(found: Candidate[]) {
  if (found.length === 1) {
    void launch(found[0]);
    return;
  }
  choices.value = found;
  dialog.value = 'network';
}

async function control(action: 'pause' | 'resume' | 'recheck' | 'limits', opts?: Partial<Options>) {
  const point = active.value, opened = dialog.value;
  if (!point) return;
  if (opts && commands.get(point.id)?.pending) throw Error('Une commande est déjà en cours sur ce nœud.');
  if (await send(point, { action, options: opts }) && id.value === point.id) {
    if (opts && dialog.value === opened) dialog.value = null;
    clock.value++;
    caseVersion.value++;
  }
}
function editScope() {
  if (!active.value || active.value.example) return;
  cloneOf.value = active.value;
  dialog.value = 'scope';
}
async function saveSettings(o: Options, n: string) {
  if (dialog.value === 'settings' && active.value) {
    const { maxDepth, maxNodes, maxEvents, maxSeconds, stops } = o;
    await control(active.value.status === 'limited' ? 'resume' : 'limits', {
      maxDepth,
      maxNodes,
      maxEvents,
      maxSeconds,
      stops,
    });
  } else if (dialog.value === 'scope' && cloneOf.value) {
    if (busy.value) return;
    busy.value = true;
    const source = cloneOf.value, current = session.owner();
    try {
      const created = await call<Run>('/runs/' + source.id + '/fork', 'POST', {
        options: o,
        name: n,
      });
      caseVersion.value++;
      if (!current()) return;
      includePoint(created);
      if (source.project) { if(source.role!=='primary') addedPoint.value=created; dialog.value=null; }
      else if (id.value === source.id) open(created.id);
    } finally {
      busy.value = false;
    }
  } else {
    settings.value = o;
    name.value = n;
    dialog.value = dialog.value === 'newSettings' ? 'new' : null;
  }
}

function confirmDeletion(target: Run) {
  deleteTarget.value = target;
}

async function deleteDossier() {
  const target = deleteTarget.value;
  if (!target) return;
  deleteTarget.value = null;
  if(target.role==='primary') {
    const current = session.owner();
    try {
      await call('/projects/'+target.project+'/primary-nodes/'+target.id,'DELETE');
      if (!current()) return;
      await session.refresh(target.project);
      if (!current()) return;
      if(id.value===target.id) open(points.value[0]?.id ?? project.value!.atlas!.id);
      show('layers');
    } catch(e) {if (current()) error.value=(e as Error).message;}
    return;
  }
  if (id.value === target.id) open(points.value.find(p=>p.id!==target.id)?.id ?? '');
  dialog.value = projectId.value ? 'layers' : 'cases';
  if (await submitDeletion(target)) {
    forgetCaseView(target.id);
    caseVersion.value++;
    if (target.project === projectId.value && !id.value && dialog.value === 'layers') {
      const remaining = points.value.find((p) => p.id !== target.id);
      if (remaining) open(remaining.id);
      dialog.value = 'layers';
    }
  }
}

const show = (value: Dialog, storageOwner?: Run) => {
  if (opening.value) { session.cancelNavigation(); openingWorkspace.value = false; }
  if (dialog.value === 'folderNew' && value !== 'folderNew') releaseFolder();
  // A point and the project have separate storage blocks. A targeted action
  // must check that point, while the project menu opens the whole atlas.
  storageCase.value = value === 'storage' ? storageOwner ?? project.value?.atlas ?? active.value : undefined;
  error.value = '';
  if (value === 'layers' || value === 'projects') caseVersion.value++;
  if (value === 'new') {
    depth.value = 1;
    name.value = '';
    input.value = '';
  }
  dialog.value = value;
};
function showCoverage() {
  error.value = '';
  if (project.value && targeted.value.length !== 1) return show('layers');
  if (targeted.value.length === 1 && targeted.value[0].id !== id.value) open(targeted.value[0].id);
  workspace.value?.openExploration();
}
function removeActive() {
  if (active.value) confirmDeletion(active.value);
}
</script>

<template>
  <CaseWorkspace
    v-if="active"
    ref="workspace"
    @exploration-visible="panelVisible = $event"
    @update-run="accept"
    :key="active.project ?? active.id"
    :run="active" :atlas="project?.atlas" :folders="project?.folders" :retired-nodes="project?.retiredNodes" :destination="destination" :ensure-folder="ensureFolder" @promote="promoteNode" @add-primary="show('new')" :scope="scope" :layout-revision="project?.layoutRevision" :other-points="otherPoints"
    :activity="active.project ? projectActivity : active.status === 'running' ? activity : idleActivity"
  >
    <template #exploration="{ visible, close, returnsToRecord }">
      <ExplorationPanel
        :key="active.id"
        :returns-to-record="returnsToRecord"
        :open="visible"
        :run="active"
        :activity="active.project ? projectActivity.points?.[active.id] ?? idleActivity : activity"
        :error="error"
        :feedback="feedback"
        @dismiss-command="clearCommand(active.id)"
        :overview="overview.data"
        :diagnosis="diagnosis!"
        :onClose="close"
        :onMode="setMode"
        :onUpdate="accept"
        :onScope="editScope"
        :onSettings="() => show('settings')"
        :onStorage="() => show('storage', active)"
        :onLocate="(node) => workspace?.locateNode(node)"
        :onProof="(event) => workspace?.openProof(event)"
        :onPause="() => control('pause')"
        :onResume="() => control('resume')"
        :onRecheck="() => control('recheck')"
      />
    </template>
    <template #header="{ base, revision, locate, tags, search }">
      <AtlasHeader
        :active="active" :has-folders="!!project?.atlas" :project-name="project?.name" :point-count="points.length" :targets="project ? targeted : undefined"
        :folder-name="project?.folders?.find(f => f.id === destination)?.name" :show="show"
        :coverage="showCoverage"
        :diagnosis="diagnosis"
        :commands="commands"
        :disconnected="disconnected"
        :expanded="panelVisible"
        @control="controlTargets"
        :remove="removeActive"
      >
        <Locator :base="base" :example="active.example" :revision="revision" :tags="tags" :onLocate="locate" :onSearch="search" />
      </AtlasHeader>
    </template>
  </CaseWorkspace>
  <AtlasWelcome v-else
    :opening="openingWorkspace || (!!id && !error)"
    :project-name="project?.name"
    @open="show('projects')"
    @create="show(projectId ? 'new' : 'projectNew')"
    @sources="show('sources')"
  >
    <AtlasHeader v-if="project && !openingWorkspace"
      :disconnected="disconnected" :project-name="project.name" :point-count="points.length"
      :show="show" :coverage="showCoverage" :remove="removeActive" />
  </AtlasWelcome>
  <div v-if="addedPoint && !dialog && !error" class="atlas-alert added-point" role="status">
    {{ $t('Nœud principal ajouté') }} · {{ addedPoint.name }}
    <button @click="locatePoint(addedPoint); addedPoint=undefined">{{ $t('Localiser') }}</button>
    <button :aria-label="$t('Fermer')" @click="addedPoint=undefined"><Icon name="close" :size="14"/></button>
  </div>
  <div v-if="feedback?.error && !dialog && !panelVisible" class="atlas-alert" role="alert">
    {{ $message(feedback.message) }}
    <button :aria-label="$t('Fermer le message')" @click="clearCommand(id)"><Icon name="close" :size="14" /></button>
  </div>
  <div v-else-if="error && !dialog && !panelVisible" class="atlas-alert" role="alert">
    {{ $message(error) }}
    <button v-if="!active" @click="id ? retry++ : initializeWorkspace()">{{ $t('Réessayer') }}</button>
    <button :aria-label="$t('Fermer le message')" @click="error = ''">
      <Icon name="close" :size="14" />
    </button>
  </div>
  <ProjectLibrary :opening="opening" :problem="error" :create="createProject" :restore="restoreBackup" v-if="dialog === 'projects' || dialog === 'projectNew'" :key="dialog" :creating="dialog==='projectNew'"
    :close="()=>show(null)" @open="openProject" @renamed="caseVersion++" />
  <InvestigationFolders v-if="dialog==='folders' || dialog==='folderNew'" :key="projectId" :project="projectId" :folders="project?.folders ?? []" :nodes="points" :retired="project?.retiredNodes" :destination="destination"
    :creating="dialog==='folderNew'" @choose="chosenFolder=$event" @updated="folderChanged" @patched="session.updateFolder" :problem="error" @close="finishFolder()" />
  <Modal v-if="dialog==='layers'" :title="$t('Nœuds principaux')" :close="()=>show(null)">
    <ProjectLayers :diagnosis="diagnosis" :commands="commands" @dismiss-command="clearCommand" :points="points" :active="id" :targets="targets" @locate="locatePoint" @inspect="inspectPoint" @toggle="togglePoint" @add="show('new')"
      @storage="point => show('storage', point)" @rename="renameTarget=$event" @control="controlPoint" @remove="confirmDeletion"/>
    <DeletionProgress :deletions="deletions.filter(d=>d.project===projectId)" :deletion-status-unavailable="deletionStatusUnavailable" :submit-deletion="submitDeletion" :dismiss-deletion="dismissDeletion" />
    <p v-if="error" role="alert">{{ $message(error) }}</p>
  </Modal>
  <PointForm v-if="dialog === 'new'" :project-point="!!projectId" :busy="busy"
    v-model:input="input" v-model:name="name" v-model:settings="settings"
    v-model:depth="depth" v-model:error="error"
    @configure="dialog = 'newSettings'" @close="show(null)"
    @example="useBitcoinExample" @submit="submit" />
  <Modal v-if="dialog === 'cases'" :title="$t('Dossiers d’enquête')" :close="() => show(null)">
    <div class="utility-intro">
      <p>{{ $t('Choisissez le dossier à afficher sur la carte.') }}</p>
      <button class="primary primary-button" @click="show('projectNew')">
        <Icon name="plus" :size="15" />
        {{ $t('Créer un projet') }}
      </button>
    </div>
    <RestoreCase :restore="restoreBackup" />
    <p v-if="error" role="alert">{{ $message(error) }}</p>
    <section class="white-list">
      <template v-if="list.error">{{ $message(list.error) }}</template>
      <template v-else>
        <div v-for="r in visibleCases" :key="r.id" class="case-entry">
          <button class="case-row" @click="openSavedPoint(r.id)">
            <span class="icon-tile">
              <Icon name="folder" />
            </span>
            <span>
              <strong>
                {{ caseTitle(r) }}
                <em v-if="r.example">{{ $t('Exemple local') }}</em>
              </strong>
              <small v-if="r.storageLevel">{{
                $t(
                  r.storageLevel === 100
                    ? storageLabel(r.storageIssue, r.storageScope)
                    : 'Plus de 80 % du quota de stockage est utilisé.',
                )
              }}</small>
              <small>
                {{ chains[r.root.chain].name }} · {{ short(r.root.value) }} · {{ date(r.created) }}
              </small>
            </span>
            <span>{{ number(r.events) }} {{ $t('relations') }}</span>
            <span :class="'status ' + r.status">
              <i />
              {{ $t(statusLabel(r)) }}
            </span>
            <Icon name="right" :size="16" />
          </button>
          <button v-if="!r.example" type="button" class="icon-btn icon-button"
            :aria-label="$t('Renommer le dossier') + ' · ' + caseTitle(r)" :title="$t('Renommer le dossier')"
            @click="renameTarget = r">
            <Icon name="pencil" :size="16" />
          </button>
          <button
            class="icon-btn icon-button"
            :aria-label="$t('Stockage') + ' · ' + caseTitle(r)"
            :title="$t('Stockage')"
            @click="show('storage', r)"
          >
            <Icon name="database" :size="16" />
          </button>
          <button
            class="icon-btn delete-case icon-button"
            :aria-label="$t('Supprimer le dossier ') + r.name"
            :title="$t('Supprimer le dossier')"
            @click="confirmDeletion(r)"
          >
            <Icon name="trash" :size="16" />
          </button>
        </div>
      </template>
      <p v-if="visibleCases?.length === 0" class="empty">{{ $t('Aucun dossier enregistré.') }}</p>
    </section>
    <DeletionProgress :deletions="deletions" :deletion-status-unavailable="deletionStatusUnavailable" :submit-deletion="submitDeletion" :dismiss-deletion="dismissDeletion" />
  </Modal>
  <Modal v-if="dialog === 'sources'" :title="$t('Sources de données')" :close="() => show(null)">
    <div class="utility-intro">
      <p>{{ $t('Ces services reçoivent les identifiants publics des branches interrogées.') }}</p>
      <button class="secondary small-button" @click="caseVersion = caseVersion + 1">
        {{ $t('Actualiser') }}
      </button>
    </div>
    <section class="white-list">
      <template v-if="sources.error">{{ $message(sources.error) }}</template>
      <template v-else>
        <SourceRow v-for="s in sources.data" :key="s.chain" :source="s" />
      </template>
    </section>
    <p class="footnote">
      {{
        $t(
          'Les clés et les URL se règlent dans le fichier .env du serveur. La couverture historique est indiquée dans chaque dossier.',
        )
      }}
    </p>
  </Modal>
  <Modal
    v-if="deleteTarget"
    :title="$t(deleteTarget.role === 'primary' ? 'Retirer le statut principal' : deleteTarget.project ? 'Supprimer le point d’enquête' : 'Supprimer ce dossier ?')"
    :close="
      () => {
        deleteTarget = null;
      }
    "
  >
    <p v-if="deleteTarget.role==='primary'">{{ $t('La collecte dédiée s’arrêtera. Les mouvements, les preuves et les références des dossiers resteront consultables.') }}</p>
    <p v-else>
      {{ $t('Les relations, les preuves et les notes de') }}
      <strong>{{ caseTitle(deleteTarget) }}</strong>
      {{ $t('seront supprimées définitivement.') }}
      {{ deleteTarget.status === 'running' ? $t(' La collecte en cours s’arrêtera.') : '' }}
    </p>
    <p v-if="deleteTarget.project && !deleteTarget.role">{{ $t('Cette collecte historique sera retirée du projet.') }}</p>
    <p class="cleanup-scope">
      {{ number(deleteTarget.nodes) }} {{ $t('nœuds') }} · {{ number(deleteTarget.events) }}
      {{ $t('relations') }}
    </p>
    <p v-if="!deleteTarget.role" class="muted">
      {{ $t('Les exports préparés de ce dossier seront aussi supprimés.') }}
      {{ $t('Vous pourrez ouvrir un autre dossier pendant la suppression.') }}
    </p>
    <footer>
      <button class="secondary small-button" @click="deleteTarget = null">
        {{ $t('Annuler') }}
      </button>
      <button class="danger-action" @click="deleteDossier">
        {{ $t(deleteTarget.role === 'primary' ? 'Retirer le statut principal' : deleteTarget.project ? 'Supprimer le point d’enquête' : 'Supprimer le dossier') }}
      </button>
    </footer>
  </Modal>
  <Modal
    v-if="dialog === 'network'"
    :title="$t('Choisir le réseau de départ')"
    :close="() => (dialog = 'new')"
  >
    <p class="muted">{{ $t('Cet identifiant correspond à plusieurs formats publics.') }}</p>
    <button
      v-for="c in choices"
      :key="c.node.id"
      class="choice"
      :disabled="busy"
      @click="launch(c)"
    >
      <ChainBadge :chain="c.node.chain" />
      <span>
        {{ chains[c.node.chain].name }}
        <small>{{ $t(c.format) }}</small>
      </span>
      <Icon name="right" :size="15" />
    </button>
    <p v-if="error" class="error">{{ $message(error) }}</p>
  </Modal>
  <RenameCase v-if="renameTarget" :key="renameTarget.id" :run="renameTarget" :save="renameCase" @close="renameTarget = undefined" />
  <Settings
    v-if="dialog === 'settings' || dialog === 'newSettings' || dialog === 'scope'"
    :key="dialog"
    :project-point="!!projectId" :primary-node="active?.role==='primary'"
    :initial="
      dialog === 'scope' && cloneOf
        ? cloneOf.options
        : dialog === 'settings' && active
          ? active.options
          : settings
    "
    :name="
      dialog === 'scope' && cloneOf
        ? cloneOf.name
        : dialog === 'settings' && active
          ? active.name
          : name
    "
    :activeCase="dialog === 'settings' && !!active"
    :limited="active?.status === 'limited'"
    :createCopy="dialog === 'scope'"
    :close="
      () => {
        dialog = dialog === 'newSettings' ? 'new' : null;
        cloneOf = undefined;
      }
    "
    :onSave="saveSettings"
  />
  <ExportDialog v-if="dialog === 'export' && active" :run="project?.atlas ?? active" :points="points" :folders="project?.folders" :destination="destination" :close="() => (dialog = null)" />
  <StorageDialog @purged="workspace?.clearExportSelections()"
    v-if="dialog === 'storage' && storageCase"
    :key="storageCase.id"
    :run="storageCase"
    @changed="storageChanged"
    :close="
      () => {
        clock++;
        show(null);
      }
    "
  />
</template>

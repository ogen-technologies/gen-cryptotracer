import { onScopeDispose, shallowRef, watch } from 'vue';
import type { Run } from '../../../../../packages/core/model.ts';
import type { InvestigationFolder, ProjectDetail } from '../../../../../packages/core/projects.ts';
import { idleActivity, type CollectionActivity } from '../../../../../packages/core/supervision.ts';
import type { AtlasService } from '../../providers/atlas/atlas.provider.ts';

export function mergeRun(previous: Run | undefined, next: Run): Run {
  if (!previous || previous.id !== next.id) return next;
  const metadata = previous.revision > next.revision ? previous : next;
  const graph = previous.graphRevision > next.graphRevision ? previous : next;
  const marks = Math.max(previous.marksRevision ?? 0, next.marksRevision ?? 0);
  const structure = Math.max(previous.structureRevision ?? 0, next.structureRevision ?? 0);
  if (metadata === graph && (metadata.marksRevision ?? 0) === marks && (metadata.structureRevision ?? 0) === structure) {
    return metadata;
  }
  return {
    ...metadata,
    nodes: graph.nodes,
    events: graph.events,
    graphRevision: graph.graphRevision,
    structureRevision: structure,
    marksRevision: marks,
  };
}

export function mergeProject(previous: ProjectDetail | undefined, next: ProjectDetail): ProjectDetail {
  if (!previous || previous.id !== next.id) return next;
  const membership = (next.membershipRevision ?? 0) >= (previous.membershipRevision ?? 0) ? next : previous;
  const other = membership === next ? previous : next;
  const pointsById = new Map(other.points.map(p => [p.id, p]));
  const points = membership.points.map(point => mergeRun(pointsById.get(point.id), point));
  let folders = membership.folders;
  if (folders && other.folders) {
    const knownFolders = new Map(other.folders.map(folder => [folder.id, folder]));
    folders = folders.map(folder => {
      const known = knownFolders.get(folder.id);
      if (!known || known.revision < folder.revision) return folder;
      if (known.revision === folder.revision && membership === previous) return folder;
      return known;
    });
    if (previous.folders?.length === folders.length && folders.every((folder, i) => previous.folders![i] === folder)) {
      folders = previous.folders;
    }
  }
  return {
    ...membership,
    points,
    ...(membership.primaryNodes && { primaryNodes: points }),
    layoutRevision: Math.max(previous.layoutRevision ?? 0, next.layoutRevision ?? 0),
    ...(membership.atlas && { atlas: mergeRun(other.atlas, membership.atlas) }),
    ...(folders && { folders }),
  };
}

export function useProjectSession(api: Pick<AtlasService, 'call' | 'stream'>, reconcile: (value: ProjectDetail) => void) {
  const projectId = shallowRef('');
  const project = shallowRef<ProjectDetail>();
  const activity = shallowRef<CollectionActivity & { points?: Record<string, CollectionActivity> }>(idleActivity);
  const disconnected = shallowRef(false);
  const opening = shallowRef('');
  let navigation = new AbortController();
  let refreshRead: AbortController | undefined;

  function cancelNavigation() {
    navigation.abort();
    navigation = new AbortController();
    opening.value = '';
  }
  function begin(label: string) {
    cancelNavigation();
    opening.value = label;
    return navigation.signal;
  }
  function owner() {
    const id = projectId.value, intent = navigation.signal;
    return () => id === projectId.value && !intent.aborted;
  }
  function select(id: string) {
    if (id !== projectId.value) {
      refreshRead?.abort();
      project.value = undefined;
      activity.value = idleActivity;
      disconnected.value = false;
      projectId.value = id;
    }
    try { localStorage.setItem('tracer.project', id); } catch { /* The in-memory selection is usable. */ }
  }
  function publish(next: ProjectDetail) {
    if (projectId.value !== next.id) return;
    project.value = mergeProject(project.value, next);
    return project.value;
  }
  function updateFolder(id: string, folder: InvestigationFolder) {
    const current = project.value;
    if (current?.id !== id || !current.folders) return;
    const known = current.folders.find(f => f.id === folder.id);
    if (known && folder.revision > known.revision) {
      project.value = { ...current, folders: current.folders.map(f => f.id === folder.id ? folder : f) };
    }
  }
  async function refresh(id = projectId.value) {
    if (!id || id !== projectId.value) return;
    refreshRead?.abort();
    const read = new AbortController();
    refreshRead = read;
    try {
      const next = await api.call<ProjectDetail>('/projects/' + id, 'GET', undefined, read.signal);
      if (!read.signal.aborted) {
        const updated = publish(next);
        if (updated) reconcile(updated);
      }
    } catch (error) {
      if (!read.signal.aborted) throw error;
    } finally { if (refreshRead === read) refreshRead = undefined; }
  }
  watch(projectId, (id, _, cleanup) => {
    if (!id) return;
    const subscription = api.stream('/projects/' + id + '/stream');
    subscription.source.onmessage = ({ data }) => {
      if (projectId.value !== id) return;
      const next: ProjectDetail = JSON.parse(data);
      if (next.id !== id) return;
      disconnected.value = false;
      const updated = publish(next);
      if (updated) reconcile(updated);
    };
    subscription.source.onerror = () => { if (projectId.value === id) disconnected.value = true; };
    subscription.source.addEventListener('activity', ({ data }) => {
      if (projectId.value === id) activity.value = JSON.parse(data);
    });
    cleanup(subscription.close);
  });
  onScopeDispose(() => { navigation.abort(); refreshRead?.abort(); });
  return { projectId, project, activity, disconnected, opening, begin, cancelNavigation, owner, select, publish, updateFolder, refresh };
}

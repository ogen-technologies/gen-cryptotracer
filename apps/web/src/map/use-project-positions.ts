import { computed, shallowRef, watch } from 'vue';
import type {
  LayoutEdit,
  NodePosition,
  PositionChange,
  ProjectPositions,
  ProjectionMode,
} from '../../../../packages/core/project-layout.ts';
import { useAtlasServices } from '../providers/composables.ts';

export function useProjectPositions(project: () => string | undefined, revision: () => number) {
  const { call, useLoad, archive } = useAtlasServices();
  const url = () => (project() ? '/projects/' + project() + '/atlas/positions' : null);
  const version = shallowRef(-1),
    busy = shallowRef(false),
    error = shallowRef(''),
    retry = shallowRef(0);
  const rows = shallowRef<NodePosition[]>([]);
  type Step = { mode: ProjectionMode; changes: PositionChange[] };
  const undoSteps = shallowRef<Step[]>([]), redoSteps = shallowRef<Step[]>([]);
  const resetHistory = () => { undoSteps.value = []; redoSteps.value = []; };
  function append(stack: Step[], step: Step) {
    const next = [...stack, step];
    let entries = next.reduce((sum, item) => sum + item.changes.length, 0);
    while (next.length > 1 && (next.length > 20 || entries > 20_000)) entries -= next.shift()!.changes.length;
    return next;
  }
  const load = useLoad<ProjectPositions>(url, () => revision() + '/' + retry.value);
  watch(project, () => { version.value = -1; rows.value = []; busy.value = false; error.value = ''; resetHistory(); });
  watch(() => load.data, data => {
    if (!data || data.revision < version.value) return;
    if (data.revision > version.value && !busy.value) resetHistory();
    rows.value = data.positions;
    version.value = data.revision;
  }, { immediate: true });

  async function save(mode: ProjectionMode, changes: PositionChange[], kind: 'edit' | 'undo' | 'redo' = 'edit') {
    const path = url(), expected = version.value;
    if (!path || archive || !changes.length || busy.value || expected < 0) return false;
    busy.value = true;
    error.value = '';
    const current = new Map(rows.value.filter(p => p.mode === mode).map(p => [p.node, p]));
    const inverse = { mode, changes: changes.map(({ node }) => {
      const p = current.get(node);
      return { node, position: p ? { x: p.x, y: p.y, z: p.z } : null };
    }) };
    try {
      const ack = await call<{ revision: number }>(path, 'PUT', { mode, changes, revision: expected } satisfies LayoutEdit);
      if (url() !== path) return false;
      if (version.value > ack.revision) { resetHistory(); return false; }
      for (const { node, position } of changes) {
        if (position) current.set(node, { ...position, node, mode });
        else current.delete(node);
      }
      rows.value = [...rows.value.filter(p => p.mode !== mode), ...current.values()];
      version.value = ack.revision;
      if (kind === 'undo') {
        undoSteps.value = undoSteps.value.filter(step => step.changes !== changes);
        redoSteps.value = append(redoSteps.value, inverse);
      } else {
        redoSteps.value = redoSteps.value.filter(step => kind === 'redo' ? step.changes !== changes : step.mode !== mode);
        undoSteps.value = append(undoSteps.value, inverse);
      }
      return true;
    } catch (e) {
      if (url() === path) { error.value = (e as Error).message; resetHistory(); retry.value++; }
      return false;
    } finally { if (url() === path) busy.value = false; }
  }
  function travel(mode: ProjectionMode, kind: 'undo' | 'redo') {
    const stack = kind === 'undo' ? undoSteps.value : redoSteps.value;
    const step = stack.findLast(item => item.mode === mode);
    if (step) return save(mode, step.changes, kind);
  }
  return {
    rows,
    busy,
    error: computed(() => error.value || load.error),
    ready: computed(() => version.value >= 0),
    save,
    canUndo: (mode: ProjectionMode) => undoSteps.value.some(step => step.mode === mode),
    canRedo: (mode: ProjectionMode) => redoSteps.value.some(step => step.mode === mode),
    retry: () => retry.value++,
    undo: (mode: ProjectionMode) => travel(mode, 'undo'),
    redo: (mode: ProjectionMode) => travel(mode, 'redo'),
  };
}

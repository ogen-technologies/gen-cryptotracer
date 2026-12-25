import { computed, watch, type ShallowRef } from 'vue';
import { revealStep } from '../../../../packages/core/map-view.ts';
import { branchScene, orbitForest, type BranchScene } from './orbit-branch.ts';
import type { CameraView } from '../workspace/preferences.ts';
import type { Layout, MapView } from './layout.ts';
import type { ReplayIndex } from './replay-index.ts';

export interface OrbitVisit { id: string; limit: number; camera: CameraView; selection: string; ancestors: string[] }
interface Options {
  drawing: () => { layout: Layout; view: MapView };
  enabled: () => boolean;
  timeline: () => ReplayIndex | undefined;
  count: () => number;
  selected: () => string;
  camera: () => CameraView | undefined;
  restore: (camera: CameraView) => void;
  select: (id: string) => void;
}
export function useOrbitBranches(options: Options, visits: ShallowRef<OrbitVisit[]>) {
  const current = computed(() => visits.value.at(-1));
  const layout = computed(() => options.drawing().layout);
  const nodes = computed(() => options.drawing().view.nodes);
  const forest = computed(() => orbitForest(layout.value));
  const visible = computed(() => new Set(nodes.value.map(n => n.index)));
  function born(i: number) {
    const time = options.timeline(), rank = time?.nodeBorn[i];
    return !time || !!rank && rank <= options.count();
  }
  function available(id: string) {
    const i = options.drawing().layout.index.get(id);
    return i !== undefined && visible.value.has(i) && born(i);
  }
  const scene = computed<BranchScene | undefined>(previous => {
    const visit = current.value;
    if (!visit || !options.enabled()) return;
    const { layout, view } = options.drawing(), pivot = layout.index.get(visit.id);
    if (pivot === undefined || !visible.value.has(pivot)) return;
    return branchScene(layout, view, forest.value, visible.value, pivot, visit.limit, options.timeline(), previous);
  });
  const canOpen = computed(() => {
    const id = options.selected();
    if (!options.enabled() || !id || current.value?.id === id || !available(id)) return false;
    const { layout } = options.drawing(), n = layout.nodes[layout.index.get(id)!];
    const local = scene.value;
    if (local?.timeline && (!local.timeline.nodeBorn[n.index] || local.timeline.nodeBorn[n.index] > options.count())) return false;
    return !n.data.count && (!local || local.layout.discoveryOrder.includes(n.index)) &&
      forest.value.children[n.index].some(i => visible.value.has(i) && born(i));
  });
  // Each visit retains only the navigator's scalar state. All geometry belongs to the current frame.
  function back(depth = visits.value.length - 1, select = true) {
    const visit = visits.value[depth];
    if (!visit) return;
    options.restore(visit.camera);
    visits.value = visits.value.slice(0, depth);
    if (select) options.select(available(visit.selection) ? visit.selection : current.value?.id ?? '');
  }
  function open() {
    const id = options.selected(), camera = options.camera();
    if (!canOpen.value || !camera) return;
    const earlier = visits.value.findIndex(v => v.id === id);
    if (earlier >= 0) { back(earlier + 1, false); return; }
    visits.value = [...visits.value, { id, camera, selection: id, limit: revealStep, ancestors: ancestry(id) }];
  }
  function more(all: boolean) {
    const visit = current.value;
    if (visit) visits.value = [...visits.value.slice(0, -1), { ...visit, limit: all ? Infinity : visit.limit + revealStep }];
  }
  function ancestry(id: string) {
    const ancestors: string[] = [], shape = layout.value;
    let n = shape.nodes[shape.index.get(id) ?? -1];
    while (n && n.orbitParent >= 0) {
      n = shape.nodes[n.orbitParent];
      ancestors.push(n.data.id);
    }
    return ancestors;
  }
  watch(() => current.value && (!options.enabled() ? '' : available(current.value.id) ? current.value.id :
    current.value.ancestors.find(available) ?? ''), nearest => {
    const visit = current.value;
    if (!visit || nearest === visit.id) return;
    if (!nearest) { back(0); return; }
    const earlier = visits.value.findIndex(v => v.id === nearest);
    if (earlier >= 0) back(earlier + 1, false);
    else visits.value = [...visits.value.slice(0, -1), { ...visit, id: nearest, limit: revealStep, ancestors: ancestry(nearest) }];
    options.select(nearest);
  });
  return { visits, scene, canOpen, open, back, more, clear: () => back(0, false) };
}

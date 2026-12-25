import { onScopeDispose, shallowRef, watch } from 'vue';
import type { Graph, GraphCounts, GraphEdge, Run, RunStatus } from '../../../../packages/core/model.ts';
import { flowQuery, type FlowAsset, type FlowSnapshot, type FlowPeriod, type FlowAmountFilter } from '../../../../packages/core/flows.ts';

import { initialMapNodes } from '../../../../packages/core/map-view.ts';
import { publicLabel } from '../../../../packages/core/labels.ts';

type Read = <T>(path: string, method: 'GET', body: undefined, signal: AbortSignal) => Promise<T>;
type Scope = {
  path: string;
  members?: string;
  points?: Run[];
  kind: string;
  flows: boolean;
  period?: FlowPeriod;
  amountFilter?: FlowAmountFilter;
  assets?: FlowAsset[];
  revision: number;
  status: RunStatus;
  suspended: boolean;
};

// A newly created address point carries its complete evidence in the creation response.
function appendEmptyPoints(graph: Graph, previous: Scope, next: Scope): Graph | undefined {
  if (!previous.points?.length || !next.points || previous.path !== next.path ||
      !next.path.includes('/atlas/graph') || graph.grouped || graph.totalNodes !== graph.nodes.length) return;
  const params = new URLSearchParams(next.path.split('?')[1]);
  if (params.has('focus') || params.get('mode') === 'path' || params.has('groups')) return;
  const old = new Map(previous.points.map(p => [p.id, p]));
  const additions = next.points.filter(p => !old.has(p.id));
  if (!additions.length || old.size + additions.length !== next.points.length ||
      next.points.some(p => old.has(p.id) && p.graphRevision !== old.get(p.id)!.graphRevision) ||
      additions.some(p => p.nodes !== 1 || p.events || p.root.type === 'transaction') ||
      (params.get('mode') !== 'full' && graph.nodes.length + additions.length > initialMapNodes)) return;
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  if (additions.some(p => nodes.has(p.root.id) && !nodes.get(p.root.id)!.seed)) return;
  for (const p of additions) {
    const n = nodes.get(p.root.id);
    nodes.set(p.root.id,n ? {...n,pointIds:[...(n.pointIds ?? []),p.id]} : {
      ...p.root, depth:0, seed:true, pointIds:[p.id], homePoint:p.id, label:p.root.label ?? publicLabel(p.root)?.name,
    });
  }
  return {...graph, nodes:[...nodes.values()], totalNodes:nodes.size, graphRevision:next.revision,
    structureRevision:next.points.reduce((sum,p)=>sum+(p.structureRevision ?? 0),0)};
}

// Keep one coherent picture on screen while the collector advances independently.
export function useLiveMap(read: Read, state: () => Scope) {
  const data = shallowRef<Graph>(),
    flow = shallowRef<FlowSnapshot>(),
    readingFlows = shallowRef(false),
    error = shallowRef(''),
    path = shallowRef('');
  let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | undefined;
  let generation = 0,
    dirty = false,
    urgent = false,
    disposed = false,
    last = 0,
    cadence = 1000,
    seen = -1;
  let activeKey = '', paintedKey = '', failedKey = '', paintedMembers: string | undefined;
  let indexed: Graph | undefined;
  const edges = new Map<string, GraphEdge>(),
    countRevision = shallowRef(0);
  const key = (s: Scope, members = s.members) => JSON.stringify([s.path, members, s.flows, s.flows && s.kind, s.flows && s.period, s.flows && s.amountFilter, s.flows && s.assets]);
  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  function schedule(immediate = false) {
    // Live revisions must not resubmit a failed change of scope on every tick.
    if (failedKey && failedKey === activeKey) return;
    dirty = true;
    urgent ||= immediate;
    if (disposed || document.hidden || state().suspended || controller) return;
    if (timer && !urgent) return;
    cancelTimer();
    const delay =
      urgent || state().status !== 'running' ? 0 : Math.max(0, last + cadence - performance.now());
    timer = setTimeout(load, delay);
  }
  async function load() {
    timer = undefined;
    if (disposed || document.hidden || state().suspended) return;
    const s = state(),
      stamp = generation,
      request = new AbortController();
    controller = request;
    readingFlows.value = s.flows;
    dirty = urgent = false;
    last = performance.now();
    try {
      if (s.flows) {
        const [resource, search] = s.path.split('?');
        const params = flowQuery(search, s.kind, s.amountFilter, s.period, s.assets);
        if (data.value && paintedMembers===s.members && path.value === s.path) {
          if (data.value.structureRevision !== undefined)
            params.set('structureRevision', String(data.value.structureRevision));
          if (data.value.graphRevision !== undefined)
            params.set('graphRevision', String(data.value.graphRevision));
        } else params.set('topology', '1');
        const { topology, ...values } = await read<FlowSnapshot>(
          resource.replace(/\/graph$/, '/flows') + '?' + params,
          'GET',
          undefined,
          request.signal,
        );
        if (disposed || stamp !== generation || request.signal.aborted || state().suspended) return;
        if (topology) data.value = topology;
        flow.value = values;
        seen = values.revision;
      } else {
        const current = data.value,
          sameScope = current && paintedMembers===s.members && path.value === s.path && current.structureRevision !== undefined;
        const resource = sameScope
          ? s.path +
            (s.path.includes('?') ? '&' : '?') +
            'structureRevision=' +
            current.structureRevision
          : s.path;
        const next = await read<Graph | GraphCounts>(resource, 'GET', undefined, request.signal);
        if (disposed || stamp !== generation || request.signal.aborted || state().suspended) return;
        if ('counts' in next && current) {
          if (indexed !== current) {
            edges.clear();
            indexed = current;
            for (const e of current.edges)
              if (e.count) edges.set(JSON.stringify([e.from, e.to, e.kind]), e);
          }
          for (const [a, b, kind, count, proof, majorTransfer] of next.counts) {
            const edge = edges.get(JSON.stringify([a, b, kind]));
            if (edge) {
              edge.count = count;
              edge.majorTransfer = majorTransfer;
              edge.eventId = proof;
              edge.id = proof;
            }
          }
          current.totalEvents = next.totalEvents;
          current.graphRevision = next.graphRevision;
          countRevision.value++;
        } else if ('nodes' in next) {
          data.value = next;
          indexed = undefined;
          edges.clear();
        }
        flow.value = undefined;
        seen = next.graphRevision ?? s.revision;
      }
      paintedMembers=s.members;
      paintedKey = activeKey;
      path.value = s.path;
      error.value = '';
      const cost = 4 * (performance.now() - last);
      cadence = (s.period || s.amountFilter) && s.flows ? Math.max(3000, Math.min(15000,cost)) : Math.max(1000, Math.min(3000,cost));
      if (seen >= state().revision && !urgent) dirty = false;
    } catch (e) {
      if (!disposed && stamp === generation && !request.signal.aborted) {
        if (activeKey !== paintedKey) {
          failedKey = activeKey;
          dirty = urgent = false;
        }
        error.value = (e as Error).message;
      }
    } finally {
      controller = undefined;
      readingFlows.value = false;
      if (dirty) schedule(urgent);
    }
  }
  watch(
    state,
    (s, previous) => {
      const nextKey = key(s);
      if (s.suspended && !previous?.suspended) {
        dirty ||= !!controller || !!timer;
        generation++; controller?.abort(); cancelTimer();
      }
      if (nextKey !== activeKey) {
        failedKey = '';
        if (previous && activeKey === paintedKey && !s.suspended && !controller && !dirty && data.value && seen === previous.revision &&
            data.value.graphRevision === seen && paintedMembers === previous.members && previous.members !== s.members &&
            key(s, previous.members) === activeKey) {
          const merged = appendEmptyPoints(data.value,previous,s);
          if (merged) {
            data.value = merged;
            paintedMembers = s.members;
            seen = s.revision;
            activeKey = paintedKey = nextKey;
            if (s.flows) {
              // An isolated address adds no transfers. A balance or volume filter must still evaluate that wallet.
              if (!flow.value || s.amountFilter?.basis === 'wallets') schedule(true);
              else flow.value = { ...flow.value, revision: s.revision };
            }
            return;
          }
        }
        generation++;
        controller?.abort();
        cancelTimer();
        activeKey = nextKey;
        error.value = '';
        if (nextKey === paintedKey && data.value && !s.flows && seen >= s.revision) {
          dirty = urgent = false;
          flow.value = undefined;
          return;
        }
        if (!previous || !s.flows || previous.path !== s.path || previous.members === s.members)
          flow.value = undefined;
        schedule(true);
      } else if (!s.suspended && (s.revision > seen || dirty)) {
        schedule(previous?.suspended || s.status !== previous?.status);
      }
    },
    { immediate: true },
  );
  function visibility() {
    if (document.hidden) cancelTimer();
    else if (dirty || state().revision > seen) schedule(true);
  }
  document.addEventListener('visibilitychange', visibility);
  onScopeDispose(() => {
    disposed = true;
    cancelTimer();
    controller?.abort();
    document.removeEventListener('visibilitychange', visibility);
  });
  return {
    get readingFlows() {
      return readingFlows.value;
    },
    get countRevision() {
      return countRevision.value;
    },
    get data() {
      return data.value;
    },
    get flow() {
      return flow.value;
    },
    get path() {
      return path.value;
    },
    get error() {
      return error.value;
    },
    retry() {
      failedKey = '';
      error.value = '';
      schedule(true);
    },
  };
}

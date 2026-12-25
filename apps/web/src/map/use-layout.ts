import { placesOf, type Places } from './project-placement.ts';
import { onScopeDispose, shallowRef, watch } from 'vue';
import type { Graph } from '../../../../packages/core/model.ts';
import type { MapDates } from '../../../../packages/core/map-view.ts';
import { buildTimePlan, chronologicalLayout, type TimePlan } from './chronological-plan.ts';
import type { FlowMap } from '../../../../packages/core/flows.ts';
import { unpackLayout, type LayoutPacket } from './layout-packet.ts';
import type { FlowPacket, WeightOptions } from './flow-packet.ts';
import type { FlowRange } from './flow-view.ts';
import { layoutGraph, type Layout } from './layout.ts';

type Style = { path: string; data: FlowMap; options: WeightOptions; range: FlowRange };
type Request = { generation: number; graph: Graph; root: string; planScope: string; style?: Style; dates?: MapDates };
export type WorkerRequest = {
  generation: number;
  graph?: Graph;
  previous?: Places;
  freshPlan?: boolean;
  dates?: MapDates;
  root: string;
  data?: FlowMap;
  options?: WeightOptions;
  range?: FlowRange;
};
export type WorkerReply = { generation: number; packet?: LayoutPacket; weights?: FlowPacket; timePlan?: TimePlan };
const empty = layoutGraph(
  { nodes: [], edges: [], grouped: false, totalNodes: 0, totalEvents: 0 },
  '',
);

export function useMapLayout(
  graph: () => Graph,
  root: () => string,
  createWorker: () => Worker,
  style: () => Style | undefined,
  planScope: () => string = () => '',
  dates: () => MapDates | undefined = () => undefined,
) {
  const frame = shallowRef<Request & { layout: Layout; chronological?: Layout; weights?: FlowPacket }>();
  let worker: Worker | undefined,
    workerGraph: Graph | undefined,
    workerRoot = '', workerPlanScope = '';
  let workerMoney: FlowMap | undefined, running: Request | undefined, waiting: Request | undefined;
  let workerOptions: WeightOptions | undefined;
  let workerDates: MapDates | undefined;
  let generation = 0,
    failed = false;

  function stop() {
    worker?.terminate();
    worker = undefined;
    workerGraph = undefined;
    workerMoney = undefined;
    workerOptions = undefined;
    workerDates = undefined;
    running = undefined;
    waiting = undefined;
  }
  function publish(r: Request, reply?: WorkerReply) {
    const prior = frame.value;
    const layout = reply?.packet
      ? unpackLayout(reply.packet, r.graph)
      : prior?.graph === r.graph && prior.root === r.root && prior.planScope === r.planScope
        ? prior.layout
        : layoutGraph(r.graph, r.root, r.graph.anchors && prior ? placesOf(prior.layout) : undefined, r.planScope !== prior?.planScope);
    const weights = reply?.weights;
    if (weights?.periodNodes && prior?.weights?.periodNodes && prior.layout === layout &&
        r.style?.data === prior.style?.data && r.style?.options === prior.style?.options) {
      weights.periodNodes = prior.weights.periodNodes;
      weights.walletNodes = prior.weights.walletNodes;
    }
    const chronological = !r.dates ? undefined
      : prior?.dates === r.dates && prior.layout === layout ? prior.chronological
      : chronologicalLayout(layout, reply?.timePlan ?? buildTimePlan(layout, r.dates));
    frame.value = { ...r, layout, chronological, weights };
  }
  function fallback() {
    const latest = waiting ?? running;
    stop();
    failed = true;
    if (latest) publish(latest);
  }
  function start(r: Request) {
    if (running) {
      waiting = r;
      return;
    }
    running = r;
    try {
      if (!worker) {
        const w = createWorker();
        worker = w;
        w.onerror = () => {
          if (worker === w) fallback();
        };
        w.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
          if (worker !== w || !running || data.generation !== running.generation) return;
          // Publish a complete frame even if another is waiting. Continuous collection cannot starve the display.
          publish(running, data);
          running = undefined;
          const next = waiting;
          waiting = undefined;
          if (next) start(next);
        };
      }
      const freshPlan = r.planScope !== (workerGraph ? workerPlanScope : frame.value?.planScope);
      const changed = workerGraph !== r.graph || workerRoot !== r.root || freshPlan;
      const needDates = r.dates && (changed || workerDates !== r.dates);
      if (!changed && !r.style && !needDates) {
        workerDates = r.dates;
        publish(r);
        running = undefined;
        return;
      }
      const message: WorkerRequest = {
        generation: r.generation,
        root: r.root,
        graph: changed ? r.graph : undefined,
        freshPlan,
        dates: needDates ? r.dates : undefined,
        previous: !workerGraph && r.graph.anchors && frame.value ? placesOf(frame.value.layout) : undefined,
        options: r.style?.options !== workerOptions ? r.style?.options : undefined,
        data: r.style && r.style.data !== workerMoney ? r.style.data : undefined,
        range: r.style?.range,
      };
      worker.postMessage(message);
      workerGraph = r.graph;
      workerRoot = r.root;
      workerPlanScope = r.planScope;
      workerDates = r.dates;
      if (r.style) {
        workerMoney = r.style.data;
        workerOptions = r.style.options;
      }
    } catch {
      fallback();
    }
  }
  watch(
    [graph, root, style, planScope, dates],
    ([graph, root, style, planScope, dates]) => {
      const request = { graph, root, style, planScope, dates, generation: ++generation };
      if (
        failed ||
        typeof Worker === 'undefined' ||
        (graph.nodes.length < 160 && graph.edges.length < 450)
      ) {
        stop();
        publish(request);
      } else start(request);
    },
    { immediate: true },
  );
  onScopeDispose(stop);
  return {
    get frame() {
      return (graph().anchors || frame.value?.root === root()) ? frame.value : undefined;
    },
    get layout() {
      return frame.value && (graph().anchors || frame.value.root === root()) ? frame.value.layout : empty;
    },
    get ready() {
      return frame.value?.graph === graph() && frame.value.root === root() &&
        frame.value.planScope === planScope() && frame.value.dates === dates();
    },
  };
}

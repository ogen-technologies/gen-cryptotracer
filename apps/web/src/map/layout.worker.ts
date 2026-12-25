import { placesOf } from './project-placement.ts';
import { layoutGraph, visibleGraph, type Layout } from './layout.ts';
import { layoutBuffers, packLayout } from './layout-packet.ts';
import { buildTimePlan, chronologicalLayout } from './chronological-plan.ts';
import { indexScene } from './visibility.ts';
import { packWeights, weightIndices, type WeightOptions } from './flow-packet.ts';
import { prepareFlows } from './flow-view.ts';
import { language } from '../locales/messages.ts';
import type { FlowMap } from '../../../../packages/core/flows.ts';
import type { WorkerRequest, WorkerReply } from './use-layout.ts';

import { buildReplay, type ReplayJob, type MomentInfo } from './replay-index.ts';
import type { FlowMoment } from '../../../../packages/core/flow-time.ts';
let moments: FlowMoment[] = [], proofs: string[] = [], info: MomentInfo[] = [];
let layout: Layout, money: FlowMap | undefined;
let options: WeightOptions | undefined;
let structure: ReturnType<typeof visibleGraph> | undefined;
let indices: ReturnType<typeof weightIndices> | undefined;
let selectFlows: ReturnType<typeof prepareFlows> | undefined;
self.onmessage = ({ data: request }: MessageEvent<WorkerRequest | ReplayJob>) => {
  if ('replay' in request) {
    if (request.replay === 'append') moments.push(...request.moments);
    else if (request.replay === 'proof') self.postMessage({ proof: proofs[request.at], at: request.at });
    else if (request.replay === 'detail') self.postMessage({ detail: info[request.at], at: request.at });
    else if (request.replay === 'build') {
      const result = buildReplay(moments, request.links, request.nodes, request.period, request.transactionNodes, request.origin);
      moments = []; proofs = result.proofs; info = result.info;
      self.postMessage({ index: result.index }, { transfer: Object.values(result.index)
        .filter(ArrayBuffer.isView).map(value => value.buffer as ArrayBuffer) });
    }
    return;
  }
  const reply: WorkerReply = { generation: request.generation };
  const transfer: ArrayBuffer[] = [];
  if (request.graph) {
    layout = layoutGraph(request.graph, request.root, request.previous ?? (request.graph.anchors && layout ? placesOf(layout) : undefined), request.freshPlan);
    reply.packet = packLayout(layout, request.graph);
    transfer.push(...layoutBuffers(reply.packet));
  }
  if (request.dates) {
    const plan = buildTimePlan(layout, request.dates);
    const spatial = indexScene(chronologicalLayout(layout, plan), false);
    plan.spatial = spatial;
    reply.timePlan = plan;
    transfer.push(plan.positions.buffer as ArrayBuffer);
    for (const tree of [spatial.nodes, spatial.links])
      transfer.push(tree.bounds.buffer as ArrayBuffer, tree.ids.buffer as ArrayBuffer);
  }
  money = request.data ?? money;
  const next = request.options;
  if (request.graph || (next && (next.selection !== options?.selection || next.kind !== options?.kind ||
      next.local !== options?.local || next.tree !== options?.tree))) structure = undefined;
  options = request.options ?? options;
  if (request.graph || request.data) indices = undefined;
  if (request.graph || request.data || request.options) selectFlows = undefined;
  if (request.range && options && money) {
    if (!selectFlows) {
      language.value = options.lang;
      structure ??= visibleGraph(layout, options.kind, options.selection, options.local, options.tree, true);
      selectFlows = prepareFlows(layout, structure, money, options);
    }
    indices ??= weightIndices(layout, money);
    reply.weights = packWeights(selectFlows(request.range, options.all, options.local), indices);
    transfer.push(reply.weights.ink.buffer as ArrayBuffer);
    if (reply.weights.candidatePairs) transfer.push(reply.weights.candidatePairs.buffer as ArrayBuffer);
    if (reply.weights.spectrumNodes) transfer.push(reply.weights.spectrumNodes.buffer as ArrayBuffer);
  }
  self.postMessage(reply, { transfer });
};

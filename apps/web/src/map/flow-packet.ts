import { emptyPair, type FlowMap } from '../../../../packages/core/flows.ts';
import type { Layout, MapView } from './layout.ts';
import type { FlowMeasureOptions } from './flow-view.ts';
import { linkFamilyMask, type LinkFamily } from './link-family.ts';
export interface WeightOptions extends FlowMeasureOptions {
  selection: string;
  kind: string;
  local: boolean;
  tree: boolean;
  all: boolean;
  family: LinkFamily;
  lang: 'en' | 'fr';
}
export interface FlowPacket {
  family: MapView['family'];
  flowStats: MapView['flowStats'];
  walletNodes?: Uint8Array;
  ink: Float64Array;
  labels: string[];
  scale: MapView['scale'];
  flowExtent: MapView['flowExtent'];
  flowMatches: number;
  spectrumNodes?: Uint8Array;
  periodNodes?: Uint8Array;
  available: number;
  candidatePairs?: Uint32Array;
  canSimplify: boolean;
}
export function weightIndices(layout: Layout, data: FlowMap) {
  return {
    sources: new Map(layout.links.map((l, i) => [l.data, i])),
    pairs: new Map(data.pairs.map((p, i) => [p, i])),
  };
}
export function packWeights(view: MapView, { sources, pairs }: ReturnType<typeof weightIndices>): FlowPacket {
  const ink = new Float64Array(view.links.length * 6),
    labels: string[] = [];
  for (let i = 0; i < view.links.length; i++) {
    const l = view.links[i],
      f = l.flow!;
    ink.set(
      [
        sources.get(l.data)!,
        pairs.get(f.pair) ?? -1,
        f.width,
        f.arrows,
        parseInt(l.color.slice(1), 16),
        // Keep the spectrum band even when a muted pair shares the context colour.
        Number(!!f.muted) | (Number(!!f.unmeasured) << 1) | (Number(!!f.replayable) << 2) |
          (linkFamilyMask(l) << 3) | ((f.kindMask ?? 0) << 5) | (((f.band ?? -2) + 2) << 13),
      ],
      6 * i,
    );
    labels.push(f.label);
  }
  return {
    ink, family: view.family,
    labels,
    flowStats: view.flowStats, walletNodes: view.walletNodes,
    scale: view.scale,
    flowExtent: view.flowExtent,
    flowMatches: view.flowMatches!,
    spectrumNodes: view.spectrumNodes,
    periodNodes: view.periodNodes,
    available: view.available,
    candidatePairs: view.candidatePairs,
    canSimplify: view.canSimplify,
  };
}
export function unpackWeights(
  layout: Layout,
  view: MapView,
  data: FlowMap,
  packet: FlowPacket,
): MapView {
  const ink = packet.ink,
    links = [];
  for (let i = 0; i < ink.length; i += 6) {
    const l = layout.links[ink[i]],
      pair = data.pairs[ink[i + 1]] ?? emptyPair(l.data.from, l.data.to);
    links.push({
      ...l,
      lane: 0,
      color: '#' + ink[i + 4].toString(16).padStart(6, '0'),
      flow: { pair, familyMask: (ink[i + 5] >> 3) & 3, width: ink[i + 2], arrows: ink[i + 3], label: packet.labels[i / 6],
        ...(ink[i + 5] >> 13 ? { band: (ink[i + 5] >> 13) - 2, kindMask: (ink[i + 5] >> 5) & 255 } : {}),
        ...(ink[i + 5] & 1 ? { muted: true, replayable: false } : {}),
        ...(ink[i + 5] & 2 ? { unmeasured: true } : {}), ...(ink[i + 5] & 4 ? { replayable: true } : {}) },
    });
  }
  return {
    ...view,
    family: packet.family,
    links,
    flowStats: packet.flowStats, walletNodes: packet.walletNodes,
    scale: packet.scale,
    flowExtent: packet.flowExtent,
    flowMatches: packet.flowMatches,
    spectrumNodes: packet.spectrumNodes,
    periodNodes: packet.periodNodes,
    available: packet.available,
    candidatePairs: packet.candidatePairs,
    canSimplify: packet.canSimplify,
  };
}

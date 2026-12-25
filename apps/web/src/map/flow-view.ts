import { kinds, type Asset } from '../../../../packages/core/model.ts';
import { translate } from '../locales/messages.ts';
import { displayAmount } from '../locales/format.ts';
import { linkFamilies, linkFamilyMask, showsLink, type LinkFamily } from './link-family.ts';
import { indexCandidates } from './node-visibility.ts';
import {
  assetKey,
  emptyPair,
  pairKey,
  type FlowMap,
  type FlowPair,
} from '../../../../packages/core/flows.ts';

import {
  contextColor,
  linkCoverage,
  overviewLinkBudget,
  onSelectedPath,
  type Layout,
  type Link,
  type MapView,
} from './layout.ts';

export type FlowMetric = 'transactions' | 'volume';
export interface FlowMeasureOptions {
  metric: FlowMetric;
  asset: string;
  family?: LinkFamily;
  locked?: [string, string];
  showIsolated?: boolean;
  assetInfo?: Asset;
}
const stops = [
  [38, 134, 255],
  [24, 236, 255],
  [47, 255, 78],
  [255, 226, 48],
  [255, 51, 57],
] as const;
// Quantize once so a changing investigation cannot grow the GPU's color cache indefinitely.
const stepsPerStop = 32;
const ramp = Array.from({ length: (stops.length - 1) * stepsPerStop + 1 }, (_, index) => {
  const segment = Math.min(Math.floor(index / stepsPerStop), stops.length - 2);
  const t = index / stepsPerStop - segment;
  const channels = stops[segment].map((start, channel) =>
    Math.round(start + t * (stops[segment + 1][channel] - start)).toString(16).padStart(2, '0'),
  );
  return '#' + channels.join('');
});
export const flowGradient = `linear-gradient(90deg, ${stops.map((_, i) => ramp[i * stepsPerStop]).join(', ')})`;
export const lastFlowBand = ramp.length - 1;
export interface FlowRange { min: number; max: number }
export const fullFlowRange: Readonly<FlowRange> = { min: 0, max: lastFlowBand };
export const isFilteredRange = (range: FlowRange) => range.min > 0 || range.max < lastFlowBand;
export const flowBandColor = (band: number) => ramp[band];
export function rangeSwatch({ min, max }: FlowRange) {
  if (min === max) return ramp[min];
  if (min === 0 && max === lastFlowBand) return flowGradient;
  const bands = [min];
  for (let band = stepsPerStop; band < max; band += stepsPerStop)
    if (band > min) bands.push(band);
  bands.push(max);
  return `linear-gradient(90deg, ${bands.map((band) =>
    ramp[band] + ' ' + ((band - min) / (max - min) * 100) + '%').join(', ')})`;
}

function logarithm(n: bigint) {
  const digits = String(n);
  return Math.log(Number(digits.slice(0, 15))) + Math.max(0, digits.length - 15) * Math.LN10;
}
function relativeScale(min: bigint, max: bigint): (n: bigint) => number {
  if (min === max) return (n: bigint) => n === min ? 0.5 : n < min ? 0 : 1;
  if (min === 0n) {
    const positive = relativeScale(1n, max + 1n);
    return (n: bigint) => positive(n + 1n);
  }
  const low = logarithm(min);
  const span = logarithm(max) - low;
  // For nearly equal large integers, subtract exactly before converting to display precision.
  if (span < 1e-6) {
    const range = max - min;
    return (n: bigint) => n <= min ? 0 : n >= max ? 1 : Number(((n - min) * 1_000_000n) / range) / 1_000_000;
  }
  return (n: bigint) => Math.max(0, Math.min(1, (logarithm(n) - low) / span));
}
// Keep the measurement and its color scale stable across changes to the displayed range.
export function prepareFlows(
  layout: Layout,
  view: MapView,
  data: FlowMap,
  { metric, asset, family = 'both', locked, showIsolated = false, assetInfo }: FlowMeasureOptions,
) {
  const values = new Map(data.pairs.map((p) => [pairKey(p.a, p.b), p]));
  const representatives = new Map<string, { link: Link; mask: number; kindMask: number }>();
  const protectedPairs = new Set<string>();
  for (const l of view.links) {
    const key = pairKey(l.data.from, l.data.to);
    const mask = linkFamilyMask(l);
    const kindMask = l.data.count && (mask & linkFamilies[family]) ? 1 << kinds.indexOf(l.data.kind) : 0;
    if (values.get(key)?.majorTransfer || l.data.majorTransfer || l.data.kind === 'bridge') protectedPairs.add(key);
    const entry = representatives.get(key);
    if (!entry) {
      representatives.set(key, { link: l, mask, kindMask });
      continue;
    }
    entry.mask |= mask;
    entry.kindMask |= kindMask;
    if (!(mask & linkFamilies[family])) continue;
    const prev = entry.link;
    if (!showsLink(prev, family) ||
      (l.data.majorTransfer && !prev.data.majorTransfer) ||
      (!prev.data.majorTransfer && ((l.tree && !prev.tree) ||
      (!prev.tree && !prev.groupParent && (l.groupParent || l.data.count > prev.data.count))))
    )
      entry.link = l;
  }
  const assetIndex = data.assets.findIndex((a) => assetKey(a) === asset);
  const periodNodes = data.period || data.amountFilter || data.selectedAssets?.length ? new Uint8Array(layout.nodes.length) : undefined;
  const walletNodes = data.matchedWallets ? new Uint8Array(layout.nodes.length) : undefined;
  if (walletNodes) {
    const walletIds = new Set(data.matchedWallets);
    for (const n of view.nodes) if (walletIds.has(n.data.id)) walletNodes[n.index] = 1;
  }
  const format = (n: bigint) => metric === 'transactions' ? String(n) : displayAmount(String(n), data.assets[assetIndex] ?? assetInfo);
  const items: { link: Link; familyMask: number; kindMask: number; pair: FlowPair; weight?: bigint; arrows: number; label: string; dated: boolean }[] = [];
  const hiddenDatedWeights: bigint[] = [];
  let min: bigint | undefined, max = 0n, datedPairs = 0;
  for (const [key, { link, mask, kindMask }] of representatives) {
    if (periodNodes && !values.has(key)) continue;
    const pair = values.get(key) ?? emptyPair(link.data.from, link.data.to);
    const v = pair.volumes.find(v => v.asset === assetIndex);
    if (periodNodes) {
      if (pair.observedSide) {
        const observed = pair[pair.observedSide];
        periodNodes[link.data.from === observed ? link.a : link.b] = 1;
      } else periodNodes[link.a] = periodNodes[link.b] = 1;
    }
    const money = v && (v.abKnown || v.baKnown) ? BigInt(v.ab) + BigInt(v.ba) : undefined;
    const weight = metric === 'transactions' ? (pair.events ? BigInt(pair.transactions) : undefined)
      : v?.missing ? undefined : money;
    if (weight !== undefined && !pair.observedSide) {
      if (min === undefined || weight < min) min = weight;
      if (weight > max) max = weight;
    }
    // Display families share participants, playback and color thresholds. Only
    // eligible pairs enter the visual counts, coverage forest and density budget.
    const dated = metric === 'transactions' ? !!pair.events && !pair.undated : !!v && !v.undated;
    if (dated) datedPairs++;
    if (!(mask & linkFamilies[family])) {
      if (dated && weight !== undefined) hiddenDatedWeights.push(weight);
      continue;
    }
    const forward = metric === 'transactions' ? !!pair.ab : !!v && v.abKnown + v.abUnknown > 0;
    const backward = metric === 'transactions' ? !!pair.ba : !!v && v.baKnown + v.baUnknown > 0;
    const directions = Number(forward) + 2 * Number(backward);
    const arrows = link.data.from === pair.a ? directions : (directions >> 1) | ((directions & 1) << 1);
    let label: string;
    if (!pair.events) label = translate('Lien de découverte · aucun échange direct enregistré');
    else if (metric === 'transactions') label = pair.transactions + (pair.transactions === 1 ? ' transaction' : ' transactions');
    else if (!v) label = translate('Aucun montant connu pour cet actif');
    else if (money === undefined) label = translate('Montant inconnu');
    else label = (v.missing ? '≥ ' : '') + format(money);
    items.push({ link, familyMask: mask, kindMask, pair, weight, arrows, label, dated });
  }
  let isolated = 0;
  if (periodNodes && walletNodes) for (const node of view.nodes) {
    if (walletNodes[node.index] && !periodNodes[node.index]) {
      isolated++;
      if (showIsolated) periodNodes[node.index] = 1;
    }
  }
  const low = locked ? BigInt(locked[0]) : min;
  const high = locked ? BigInt(locked[1]) : max;
  const position = relativeScale(low ?? high, high);
  const bandOf = (n: bigint) => Math.round(position(n) * lastFlowBand);
  const replayBands = new Uint32Array(lastFlowBand + 2);
  for (const weight of hiddenDatedWeights) replayBands[bandOf(weight) + 1]++;
  const bands: { min: bigint; max: bigint }[] = [];
  const measured = items.map(({ link, familyMask, kindMask, pair, weight, arrows, label, dated }) => {
    const t = weight === undefined ? 0 : position(weight);
    const band = weight === undefined ? -1 : bandOf(weight);
    if (dated && band >= 0) replayBands[band + 1]++;
    if (weight !== undefined && !pair.observedSide) {
      const bounds = bands[band];
      if (!bounds) bands[band] = { min: weight, max: weight };
      else if (weight < bounds.min) bounds.min = weight;
      else if (weight > bounds.max) bounds.max = weight;
    }
    const styled: Link = {
      ...link, lane: 0, color: band < 0 ? '#63788a' : ramp[band],
      flow: { pair, familyMask, kindMask, band, width: band < 0 ? 0 : 1 + 3.5 * t, arrows, label,
        ...(band < 0 ? { unmeasured: true } : {}), ...(dated ? { replayable: true } : {}) },
    };
    const muted: Link = {
      ...styled, color: band < 0 && pair.events ? '#63788a' : contextColor,
      flow: { ...styled.flow!, width: band < 0 ? 0 : 1, muted: true, replayable: false },
    };
    return { band, weight: weight ?? 0n, link: styled, muted };
  });
  const matchingPairs = new Map<string, number>();
  for (let i = 1; i < replayBands.length; i++) replayBands[i] += replayBands[i - 1];
  if (data.transactionNodes?.length) for (const { band, link } of measured) {
    if (link.flow!.pair.events) matchingPairs.set(pairKey(link.data.from, link.data.to), band);
  }
  if (periodNodes && data.transactionNodes) for (const [seed, from, to] of data.transactionNodes) {
    const index = layout.index.get(seed);
    const key = pairKey(from, to);
    if (index !== undefined && representatives.has(key) && values.get(key)?.events) periodNodes[index] = 1;
  }
  const uniform = low === high && (min === undefined || min === low && max === high);
  const scale = low === undefined ? undefined : {
    min: format(low), max: format(high), uniform,
    swatch: uniform ? ramp[lastFlowBand / 2] : flowGradient,
  };
  // Find exact integer thresholds for the quantized logarithmic colors; cache them between drags.
  const cuts = new Map<number, bigint>();
  function firstBand(band: number) {
    const found = cuts.get(band);
    if (found !== undefined) return found;
    let a = low!, b = high + 1n;
    while (a < b) {
      const middle = (a + b) / 2n;
      if (bandOf(middle) < band) a = middle + 1n;
      else b = middle;
    }
    cuts.set(band, a);
    return a;
  }
  const available = measured.filter(item => !item.link.flow!.pair.observedSide).length;
  const measurable = measured.filter(item => item.band >= 0 && !item.link.flow!.pair.observedSide).length;
  let required: Set<Link> | undefined, ranked: typeof measured | undefined;
  return (range: FlowRange, all: boolean, local: boolean): MapView => {
    const filtered = isFilteredRange(range);
    const matches = (band: number) => band >= range.min && band <= range.max;
    const spectrumNodes = filtered || measurable < available && metric === 'volume' ? new Uint8Array(layout.nodes.length) : undefined;
    const playable = filtered ? replayBands[range.max + 1] - replayBands[range.min] : datedPairs;
    let flowMatches = 0;
    for (const { band, link } of measured) {
      const hit = matches(band);
      if (!hit || link.flow!.pair.observedSide) continue;
      flowMatches++;
      if (spectrumNodes) spectrumNodes[link.a] = spectrumNodes[link.b] = 1;
    }
    if (spectrumNodes && data.transactionNodes) for (const [seed, from, to] of data.transactionNodes) {
      const key = pairKey(from, to), index = layout.index.get(seed);
      if (index !== undefined && matchingPairs.has(key) && matches(matchingPairs.get(key)!)) spectrumNodes[index] = 1;
    }
    let candidates = measured, canSimplify = false;
    if (!local && available > overviewLinkBudget) {
      if (!required) {
        required = linkCoverage(measured.map(item => item.link), layout.nodes.length, layout.root).required;
        for (const {link} of measured) if (protectedPairs.has(pairKey(link.data.from,link.data.to)) ||
            link.a === view.selectedIndex || link.b === view.selectedIndex || onSelectedPath(link,view.path)) required.add(link);
      }
      const budget = Math.max(overviewLinkBudget, required.size + 120);
      canSimplify = available > budget;
      if (canSimplify && !all) {
        ranked ??= measured.slice().sort((a, b) => a.weight === b.weight ? 0 : a.weight > b.weight ? -1 : 1);
        const forest = required;
        candidates = measured.filter(item => forest.has(item.link));
        for (const inRange of [true, false]) {
          for (const item of ranked) {
            if (candidates.length === budget) break;
            if (matches(item.band) === inRange && !forest.has(item.link)) candidates.push(item);
          }
        }
      }
    }
    const foreground: Link[] = [], context: Link[] = [];
    for (const item of candidates) {
      if (!filtered || matches(item.band)) foreground.push(item.link);
      else context.push(item.muted);
    }
    if (view.path.size) {
      const byPath = (a: Link, b: Link) => Number(onSelectedPath(a, view.path)) - Number(onSelectedPath(b, view.path));
      foreground.sort(byPath);
      context.sort(byPath);
    }
    let flowExtent: MapView['flowExtent'];
    if (filtered && flowMatches) {
      const occupied = bands.slice(range.min, range.max + 1).filter(Boolean);
      flowExtent = [format(occupied[0].min), format(occupied[occupied.length - 1].max)];
    }
    const drawnMatches = candidates.reduce((n, item) => n + Number(matches(item.band) && !item.link.flow!.pair.observedSide), 0);
    let bounds: [string, string] | undefined;
    if (low !== undefined) {
      const left = range.min === 0 ? low : firstBand(range.min);
      const right = range.max === lastFlowBand ? high : firstBand(range.max + 1) - 1n;
      // Some logarithmic bands lie entirely between two adjacent integer base units.
      if (left <= right) bounds = [format(left), format(right)];
      else if (flowExtent) bounds = flowExtent; // An end color on a locked, single-value domain.
    }
    const candidatePairs = candidates !== measured ? indexCandidates(measured, available,
      item => !filtered || matches(item.band) ? item.link : item.muted) : undefined;
    return { ...view, family, links: context.length ? context.concat(foreground) : foreground, available, candidatePairs,
      canSimplify, scale, flowExtent, flowMatches, spectrumNodes, periodNodes, walletNodes,
      flowStats: { measured: measurable, drawnMatches, playable, isolated, bounds,
        domain: low === undefined ? undefined : [String(low), String(high)],
        below: low !== undefined && min !== undefined && min < low, above: max > high } };
  };
}

export function weightedView(
  layout: Layout, view: MapView, data: FlowMap, metric: FlowMetric, asset: string,
  all: boolean, local: boolean, range = fullFlowRange,
): MapView {
  return prepareFlows(layout, view, data, { metric, asset })(range, all, local);
}

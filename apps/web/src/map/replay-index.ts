import { evidenceOrder } from '../../../../packages/core/evidence-order.ts';
import { pairKey, type FlowPeriod } from '../../../../packages/core/flows.ts';
import type { FlowMoment, MomentType, ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { kinds, type Chain } from '../../../../packages/core/model.ts';

export const momentTypes: MomentType[] = [...kinds, 'creation', 'arrival', 'deployment'];
export type MomentInfo = {
  chain: Chain;
  tx: string;
  amount?: string;
  symbol?: string;
  decimals?: number | null;
};
export type ReplayLink = [from: string, to: string, a: number, b: number];
export interface ReplayIndex {
  from: number;
  to: number;
  rate: number;
  compactEnd: number;
  times: Float64Array;
  compact: Float64Array;
  senders: Uint32Array;
  recipients: Uint32Array;
  edges: Uint32Array;
  types: Uint8Array;
  nodeBorn: Uint32Array;
  edgeBorn: Uint32Array;
  nodeRanks: Uint32Array;
  edgeRanks: Uint32Array;
  edgeOffsets: Uint32Array;
  edgeEvents: Uint32Array;
}
export function upperBound(values: ArrayLike<number>, at: number) {
  let lo = 0,
    hi = values.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
const proofOrder = (m: FlowMoment) => ({
  chain: m[4],
  height: m[5],
  index: m[6],
  tx: m[7],
  position: m[8],
});
const compare = (a: FlowMoment, b: FlowMoment) => {
  if (a[3] !== b[3]) return a[3] - b[3];
  // Across chains and between transactions with unknown indices these are display tie-breakers.
  return (
    a[4].localeCompare(b[4]) ||
    a[5] - b[5] ||
    (a[6] ?? Infinity) - (b[6] ?? Infinity) ||
    a[7].localeCompare(b[7]) ||
    evidenceOrder(proofOrder(a), proofOrder(b)) ||
    a[8].localeCompare(b[8]) ||
    a[0].localeCompare(b[0])
  );
};
function visibleMoments(rows: FlowMoment[], edges: Map<string, number>, period?: FlowPeriod, origin?: ReplayOrigin) {
  const visible = (m: FlowMoment) =>
    (!period || (m[3] >= period.from && m[3] <= period.to)) && edges.has(pairKey(m[1], m[2]));
  if (!origin) return rows.filter(visible).sort(compare);

  // Find the first visible occurrence before sorting. A selected proof pins one precise bridge leg or log.
  const tx = origin.chain === 'sol' ? origin.tx : origin.tx.toLowerCase();
  let first: FlowMoment | undefined;
  for (const m of rows) {
    if (m[4] !== origin.chain || (m[4] === 'sol' ? m[7] : m[7].toLowerCase()) !== tx) continue;
    if (!visible(m)) continue;
    if (origin.evidence) {
      if (m[0] !== origin.evidence.id || (m[9] === 'arrival') !== (origin.evidence.leg === 'arrival')) continue;
      first = m;
      break;
    }
    if (!first || compare(m, first) < 0) first = m;
  }
  const start = first;
  return start ? rows.filter(m => compare(m, start) >= 0 && visible(m)).sort(compare) : [];
}
export function buildReplay(
  rows: FlowMoment[],
  links: ReplayLink[],
  nodes: number,
  period?: FlowPeriod,
  transactionNodes: [string, number][] = [],
  origin?: ReplayOrigin,
) {
  const edges = new Map(links.map(([a, b], i) => [pairKey(a, b), i]));
  const events = visibleMoments(rows, edges, period, origin);
  const n = events.length;
  const from = (origin && n ? events[0][3] : period?.from) ?? events[0]?.[3] ?? 0,
    to = period?.to ?? events.at(-1)?.[3] ?? from;
  const rate = Math.max(1, (to - from) / 60000),
    gap = rate * 1500;
  const index: ReplayIndex = {
    from,
    to,
    rate,
    compactEnd: 0,
    times: new Float64Array(n),
    compact: new Float64Array(n),
    senders: new Uint32Array(n),
    recipients: new Uint32Array(n),
    edges: new Uint32Array(n),
    types: new Uint8Array(n),
    nodeBorn: new Uint32Array(nodes),
    edgeBorn: new Uint32Array(links.length),
    edgeOffsets: new Uint32Array(links.length + 1),
    edgeEvents: new Uint32Array(n),
    nodeRanks: new Uint32Array(0),
    edgeRanks: new Uint32Array(0),
  };
  const proofs: string[] = [],
    info: MomentInfo[] = [],
    nodeRanks: number[] = [],
    edgeRanks: number[] = [];
  let previous = from,
    elapsed = 0;
  const seeded = new Map(transactionNodes),
    bridgeLegs = new Set<string>();
  for (let i = 0; i < n; i++) {
    const m = events[i],
      edge = edges.get(pairKey(m[1], m[2]))!,
      l = links[edge];
    const direct = l[0] === m[1],
      a = direct ? l[2] : l[3],
      b = direct ? l[3] : l[2];
    index.times[i] = m[3];
    elapsed += Math.min(gap, m[3] - previous);
    index.compact[i] = elapsed;
    previous = m[3];
    index.senders[i] = a;
    index.recipients[i] = b;
    index.edges[i] = edge;
    index.types[i] = momentTypes.indexOf(m[9]);
    proofs.push(m[0]);
    info.push({ chain: m[4], tx: m[7], amount: m[10], symbol: m[11], decimals: m[12] });
    index.edgeOffsets[edge + 1]++;
    // A cross-chain link appears on receipt. A departure alone only establishes its source.
    const arrival = m[9] === 'arrival',
      departure = m[9] === 'bridge';
    const participants = departure ? [a] : arrival ? [b] : [a, b];
    const transaction = seeded.size ? seeded.get(m[4] + ':tx:' + m[7]) : undefined;
    if (transaction !== undefined) participants.push(transaction);
    for (const id of participants) {
      if (!index.nodeBorn[id]) {
        index.nodeBorn[id] = i + 1;
        nodeRanks.push(i + 1);
      }
    }
    let complete = !arrival && !departure;
    if (!complete) {
      complete = bridgeLegs.delete(m[0]);
      if (!complete) bridgeLegs.add(m[0]);
    }
    if (complete && !index.edgeBorn[edge]) {
      index.edgeBorn[edge] = i + 1;
      edgeRanks.push(i + 1);
    }
  }
  for (let i = 1; i < index.edgeOffsets.length; i++)
    index.edgeOffsets[i] += index.edgeOffsets[i - 1];
  const write = index.edgeOffsets.slice();
  for (let i = 0; i < n; i++) index.edgeEvents[write[index.edges[i]]++] = i;
  index.compactEnd = elapsed + Math.min(gap, to - previous);
  index.nodeRanks = Uint32Array.from(nodeRanks);
  index.edgeRanks = Uint32Array.from(edgeRanks);
  return { index, proofs, info };
}
// Piecewise-linear mapping; binary search is also the checkpoint for arbitrary backward seeks.
export function translateClock(index: ReplayIndex, value: number, toCompact: boolean) {
  const xs = toCompact ? index.times : index.compact,
    ys = toCompact ? index.compact : index.times;
  const i = upperBound(xs, value);
  const x0 = i ? xs[i - 1] : toCompact ? index.from : 0;
  const x1 = i < xs.length ? xs[i] : toCompact ? index.to : index.compactEnd;
  const y0 = i ? ys[i - 1] : toCompact ? 0 : index.from;
  const y1 = i < ys.length ? ys[i] : toCompact ? index.compactEnd : index.to;
  return x1 === x0 ? y0 : y0 + (y1 - y0) * Math.max(0, Math.min(1, (value - x0) / (x1 - x0)));
}
export type ReplayJob =
  | { replay: 'append'; moments: FlowMoment[] }
  | {
      replay: 'build';
      links: ReplayLink[];
      nodes: number;
      period?: FlowPeriod;
      transactionNodes: [string, number][];
      origin?: ReplayOrigin;
    }
  | { replay: 'proof' | 'detail'; at: number };

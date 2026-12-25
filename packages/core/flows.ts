import type { Anchor, Asset, Chain, Graph, Kind, Relation, RunStatus, Vertex } from './model.ts';

export const pairKey = (a: string, b: string) => JSON.stringify(a < b ? [a, b] : [b, a]);
export const assetKey = (asset: Pick<Asset, 'id' | 'tokenId'>) => JSON.stringify([asset.id, asset.tokenId ?? null]);
export type FlowAsset = Pick<Asset, 'id' | 'tokenId'>;

/** An empty selection means the whole history, including events without an attributed asset. */
export function readFlowAssets(raw: unknown): FlowAsset[] {
  if (raw === undefined) return [];
  const invalid = () => Object.assign(Error('Sélection d’actifs invalide.'), { statusCode: 400 });
  let list: unknown;
  try { list = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw invalid(); }
  if (!Array.isArray(list)) throw invalid();
  const selected = new Map<string, FlowAsset>();
  for (const asset of list) {
    if (!asset || typeof asset.id !== 'string' || !asset.id || asset.id.length > 8192 ||
        (asset.tokenId !== undefined && (typeof asset.tokenId !== 'string' || !asset.tokenId || asset.tokenId.length > 8192))) throw invalid();
    selected.set(assetKey(asset), asset.tokenId === undefined ? { id: asset.id } : { id: asset.id, tokenId: asset.tokenId });
  }
  return [...selected.keys()].sort().map(key => selected.get(key)!);
}

export interface PairVolume {
  undated?: true;
  receivedAB?: string;
  receivedBA?: string;
  feesAB?: string;
  feesBA?: string;
  unknownCreditAB?: number;
  unknownCreditBA?: number;
  asset: number;
  ab: string;
  ba: string;
  missing: number;
  abKnown: number;
  baKnown: number;
  abUnknown: number;
  baUnknown: number;
}
export interface FlowPair {
  undated?: true;
  majorTransfer?: boolean;
  // A bounded period may contain just one dated leg of a cross-chain bridge.
  observedSide?: 'a' | 'b';
  a: string;
  b: string;
  transactions: number;
  transactionsAB: number;
  transactionsBA: number;
  events: number;
  ab: number;
  ba: number;
  volumes: PairVolume[];
  missing: number;
}
export function emptyPair(a: string, b: string): FlowPair {
  return {
    a,
    b,
    transactions: 0,
    transactionsAB: 0,
    transactionsBA: 0,
    events: 0,
    ab: 0,
    ba: 0,
    missing: 0,
    volumes: [],
  };
}
export interface FlowMap {
  selectedAssets?: FlowAsset[];
  amountFilter?: FlowAmountFilter;
  matchedWallets?: string[];
  walletCount?: number;
  revision: number;
  period?: FlowPeriod;
  transactionNodes?: [node: string, from: string, to: string][];
  assets: Asset[];
  pairs: FlowPair[];
}
export interface AmountBounds {
  asset: string;
  tokenId?: string;
  min?: string;
  max?: string;
}
export type FlowAmountFilter = ({ basis: 'transfer' } & AmountBounds) | {
  basis: 'wallets';
  balance?: AmountBounds;
  volume?: AmountBounds;
  peers: boolean;
};

/** Keep compatible bounds when changing the asset selection, including independent wallet criteria. */
export function withinFlowAssets(filter: FlowAmountFilter | undefined, assets: FlowAsset[]) {
  if (!filter || !assets.length) return filter;
  const allowed = new Set(assets.map(assetKey));
  const includes = (bounds: AmountBounds) => allowed.has(assetKey({ id: bounds.asset, tokenId: bounds.tokenId }));
  if (filter.basis === 'transfer') return includes(filter) ? filter : undefined;
  const balance = filter.balance && includes(filter.balance) ? filter.balance : undefined;
  const volume = filter.volume && includes(filter.volume) ? filter.volume : undefined;
  if (balance === filter.balance && volume === filter.volume) return filter;
  return balance || volume ? { ...filter, balance, volume } : undefined;
}

function invalidBounds(): never {
  throw Object.assign(Error('Bornes de montant invalides.'), { statusCode: 400 });
}
function readBounds(v: Partial<AmountBounds>): AmountBounds {
  const key = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 8192;
  const amount = (s: unknown) => typeof s === 'string' && /^(0|[1-9]\d{0,365})$/.test(s);
  if (!v || !key(v.asset) || (v.tokenId !== undefined && !key(v.tokenId)) ||
      (v.min === undefined && v.max === undefined) || (v.min !== undefined && !amount(v.min)) ||
      (v.max !== undefined && !amount(v.max)) ||
      (v.min !== undefined && v.max !== undefined && BigInt(v.min) > BigInt(v.max))) return invalidBounds();
  return { asset: v.asset!, tokenId: v.tokenId, min: v.min, max: v.max };
}
export function readAmountFilter(raw: unknown): FlowAmountFilter | undefined {
  if (raw === undefined) return;
  let f;
  try { f = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return invalidBounds(); }
  if (!f || typeof f !== 'object' || (f.peers !== undefined && typeof f.peers !== 'boolean')) return invalidBounds();
  if (f.basis === 'wallets') {
    if ((!f.balance && !f.volume) || f.asset !== undefined || f.transfer !== undefined || f.min !== undefined || f.max !== undefined) return invalidBounds();
    return { basis: 'wallets', peers: f.peers !== false,
      balance: f.balance === undefined ? undefined : readBounds(f.balance),
      volume: f.volume === undefined ? undefined : readBounds(f.volume) };
  }
  if (f.balance !== undefined || f.volume !== undefined) return invalidBounds();
  if (f.basis === 'transfer') return { basis: 'transfer', ...readBounds(f) };
  // URLs produced by older consoles express one wallet criterion at the top level.
  if (f.basis === 'balance' || f.basis === 'volume')
    return { basis: 'wallets', peers: f.peers === true, [f.basis]: readBounds(f) };
  return invalidBounds();
}
export interface FlowPeriod { from: number; to: number }
export function flowQuery(search: string, kind: string, filter?: FlowAmountFilter, period?: FlowPeriod, assets?: FlowAsset[]) {
  const params = new URLSearchParams(search);
  if (kind) params.set('kind', kind);
  if (filter) params.set('amountFilter', JSON.stringify(filter));
  if (assets?.length) params.set('assets', JSON.stringify(assets));
  if (period) {
    params.set('from', String(period.from));
    params.set('to', String(period.to));
  }
  return params;
}
export interface FlowHistogram { from: number | null; to: number | null; bins: number[] }
export interface FlowSnapshot extends FlowMap {
  topology?: Graph;
}
export interface BitcoinPair {
  shared: number;
  ambiguous: number;
  ab: string;
  ba: string;
  proofs: {
    tx: string;
    attributed: boolean;
    sourceInputs: number | null;
    legs: { id: string; input: boolean; point: string; amount: string | null; included: boolean }[];
  }[];
}
export interface PairDetail extends Omit<FlowMap, 'pairs'> {
  pair: FlowPair;
  first: number | null;
  last: number | null;
  kinds: Partial<Record<Kind, number>>;
  coverage: {
    status: RunStatus;
    after: number | null;
    before: number | null;
    anchors: Partial<Record<Chain, Anchor>>;
    gaps: number;
  };
  proofs: Relation[];
  bitcoin?: BitcoinPair;
}

export type PairDirection = 'ab' | 'ba';
export interface ActivityFilter {
  direction?: PairDirection;
  eventKind?: Kind;
  asset?: FlowAsset;
  tx?: string;
  bin?: number;
}
export interface PairActivity {
  revision: number;
  histogram: FlowHistogram;
  total: number;
  items: { event: Relation; at: number; direction: PairDirection }[];
}
export interface CommonPattern {
  kind: 'source' | 'target' | 'ab' | 'ba' | 'adjacent';
  first: Relation;
  second: Relation;
}
export interface PairCommon {
  revision: number;
  total: number;
  items: { node: Vertex; eventsA: number; eventsB: number; patterns: CommonPattern[] }[];
}
export type PairExportPart =
  | { summary: PairDetail }
  | { proofs: Relation[] }
  | { bitcoin: BitcoinPair['proofs'] }
  | { done: true };

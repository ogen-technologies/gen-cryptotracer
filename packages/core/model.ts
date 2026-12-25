export const chains = {
  btc: { name: 'Bitcoin', symbol: 'BTC', decimals: 8, explorer: 'https://mempool.space/tx/' },
  eth: { name: 'Ethereum', symbol: 'ETH', decimals: 18, explorer: 'https://eth.blockscout.com/tx/' },
  bsc: { name: 'BNB Smart Chain', symbol: 'BNB', decimals: 18, explorer: 'https://bscscan.com/tx/' },
  etc: {
    name: 'Ethereum Classic',
    symbol: 'ETC',
    decimals: 18,
    explorer: 'https://etc.blockscout.com/tx/',
  },
  tron: { name: 'TRON', symbol: 'TRX', decimals: 6, explorer: 'https://tronscan.org/#/transaction/' },
  sol: { name: 'Solana', symbol: 'SOL', decimals: 9, explorer: 'https://explorer.solana.com/tx/' },
} as const;
export type Chain = keyof typeof chains;
export const allChains = Object.keys(chains) as Chain[];
export const ONDO = '0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3';
export const kinds = ['transfer', 'call', 'approval', 'bridge', 'operation'] as const;
export type Kind = (typeof kinds)[number];
export const kindNames: Record<Kind, string> = {
  transfer: 'Transfert',
  call: 'Appel',
  approval: 'Autorisation',
  bridge: 'Pont',
  operation: 'Opération de compte',
};
export type NodeType = 'address' | 'contract' | 'transaction' | 'script';
export interface Vertex {
  id: string;
  chain: Chain;
  value: string;
  type: NodeType;
  label?: string;
}
export function vertex(
  chain: Chain,
  value: string,
  type: NodeType = 'address',
  label?: string,
): Vertex {
  const canonical = ['eth', 'bsc', 'etc'].includes(chain) ? value.toLowerCase() : value;
  return {
    id: [chain, type === 'transaction' ? 'tx' : 'account', canonical].join(':'),
    chain,
    value: canonical,
    type,
    label,
  };
}
export interface Anchor {
  height: number;
  hash: string;
  time: number;
}
export interface Asset {
  id: string;
  symbol: string;
  decimals: number | null;
  tokenId?: string;
}
export function nativeAsset(chain: Chain): Asset {
  return { id: chain + ':native', symbol: chains[chain].symbol, decimals: chains[chain].decimals };
}
export interface Evidence {
  chain: Chain;
  tx: string;
  height: number;
  blockHash: string;
  time: number;
  index: number | null;
  source: string;
  position: string;
  raw: unknown;
}
export interface Relation {
  id: string;
  pointIds?: string[];
  from: Vertex;
  to: Vertex;
  kind: Kind;
  asset?: Asset;
  amount?: string;
  credited?: string;
  proof: Evidence;
  counterpart?: Evidence;
  protocol?: string;
}
export function relation(
  proof: Evidence,
  from: Vertex,
  to: Vertex,
  kind: Kind,
  asset?: Asset,
  amount?: string,
): Relation {
  return {
    id: [proof.chain, proof.tx, proof.position, kind].join('/'),
    from,
    to,
    kind,
    asset,
    amount,
    proof,
  };
}
export type ExplorationMode = 'auto' | 'manual';
export interface Options {
  explorationMode?: ExplorationMode;
  direction: 'both' | 'in' | 'out';
  kinds: Kind[];
  assets: string[];
  minAmounts: Record<string, string>;
  after: number | null;
  before: number | null;
  maxDepth: number | null;
  maxNodes: number | null;
  maxEvents: number | null;
  maxSeconds: number | null;
  stops: string[];
}
export const defaults: Options = {
  explorationMode: 'auto',
  direction: 'both',
  kinds: [...kinds],
  assets: [],
  minAmounts: {},
  after: null,
  before: null,
  maxDepth: null,
  maxNodes: null,
  maxEvents: null,
  maxSeconds: null,
  stops: [],
};
export function options(input: Partial<Options> = {}): Options {
  const value = { ...defaults, ...input };
  if (
    !['auto', 'manual'].includes(value.explorationMode ?? '') ||
    !['both', 'in', 'out'].includes(value.direction) ||
    !Array.isArray(value.kinds) ||
    !value.kinds.length ||
    !value.kinds.every((k) => kinds.includes(k))
  )
    throw Error('Sens ou types de relations invalides.');
  for (const key of ['maxDepth', 'maxNodes', 'maxEvents', 'maxSeconds', 'after', 'before'] as const) {
    if (
      value[key] !== null &&
      (!Number.isSafeInteger(value[key]) || value[key]! < (key === 'maxNodes' ? 1 : 0))
    )
      throw Error('Limite invalide pour ' + key);
  }
  if (value.after !== null && value.before !== null && value.before < value.after)
    throw Error('La fin précède le début de la période.');
  for (const list of [value.assets, value.stops])
    if (!Array.isArray(list) || list.some((v) => typeof v !== 'string'))
      throw Error('Liste de filtres invalide.');
  if (
    !value.minAmounts ||
    typeof value.minAmounts !== 'object' ||
    Array.isArray(value.minAmounts) ||
    !Object.values(value.minAmounts).every((v) => typeof v === 'string' && /^\d+$/.test(v))
  )
    throw Error('Les seuils sont des entiers en unités minimales.');
  return value;
}
export function displayAmount(amount?: string, asset?: Asset, language: 'fr' | 'en' = 'fr') {
  if (amount === undefined || !asset) return '—';
  if (asset.decimals === null) return amount + (language === 'fr' ? ' unités brutes' : ' base units');
  const digits = amount.padStart(asset.decimals + 1, '0'),
    split = digits.length - asset.decimals;
  const fraction = digits.slice(split).replace(/0+$/, '');
  return (
    digits.slice(0, split) +
    (fraction ? (language === 'fr' ? ',' : '.') + fraction : '') +
    ' ' +
    asset.symbol +
    (asset.tokenId ? ' #' + asset.tokenId : '')
  );
}
export type RunStatus = 'running' | 'paused' | 'limited' | 'partial' | 'complete' | 'waiting';
export const statusNames: Record<RunStatus, string> = {
  waiting: 'En attente de votre choix',
  running: 'Exploration en cours',
  paused: 'En pause',
  limited: 'Limite atteinte',
  partial: 'Couverture partielle',
  complete: 'Exploration complète',
};
export const caseNameLimit = 120;
export interface Run {
  role?: 'atlas' | 'primary' | 'folder';
  atlasMulti?: boolean;
  project?: string;
  storageLevel?: 80 | 100;
  storageIssue?: import('./storage.ts').StorageIssue;
  storageScope?: import('./storage.ts').StorageScope;
  id: string;
  name: string;
  root: Vertex;
  options: Options;
  status: RunStatus;
  created: number;
  revision: number;
  graphRevision: number;
  structureRevision?: number;
  marksRevision?: number;
  anchors: Partial<Record<Chain, Anchor>>;
  example: boolean;
  reason: string;
  nodes: number;
  events: number;
  pending: number;
}
export interface GraphNode extends Vertex {
  homePoint?: string;
  pointIds?: string[];
  seed?: boolean;
  orbitSlot?: number;
  groupParents?: string[];
  depth: number;
  parent?: string;
  via?: string;
  discovery?: { kind: Kind; incoming: boolean };
  count?: number;
}
export interface GraphEdge {
  majorTransfer?: boolean;
  id: string;
  from: string;
  to: string;
  kind: Kind;
  count: number;
  eventId?: string;
  annotation?: { observed: string; assigned: string; weight: number; first: boolean; fee: boolean };
}
export interface GraphCounts {
  graphRevision: number;
  totalEvents: number;
  counts: Array<[from: string, to: string, kind: Kind, count: number, proof: string, majorTransfer?: boolean]>;
}
export interface InvestigationAnchor { id:string; node:string; name:string }
export interface Graph {
  /** Available locally on isolated scenario graphs. */
  activityDates?: import('./map-view.ts').MapDates;
  anchors?: InvestigationAnchor[];
  graphRevision?: number;
  structureRevision?: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  grouped: boolean;
  totalNodes: number;
  totalEvents: number;
}
export interface Gap {
  node: string;
  reason: string;
}
export function short(value: string) {
  return value.length > 17 ? value.slice(0, 7) + '…' + value.slice(-6) : value;
}

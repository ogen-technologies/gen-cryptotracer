import type { Asset, Evidence, GraphNode, Kind, Relation, Vertex } from './model.ts';
import type { PublicLabel } from './labels.ts';
import { displayAmount } from './model.ts';

export const sides = ['in', 'out', 'self', 'context'] as const;
export type Side = (typeof sides)[number];
export type Page<T> = { items: T[]; total: number; nextCursor?: string };
export interface Peer {
  node: GraphNode;
  count: number;
}
export interface NodeProfile {
  node: GraphNode;
  publicLabel?: PublicLabel;
  first: number | null;
  last: number | null;
  count: number;
  directions: Record<Side, number>;
  kinds: Partial<Record<Kind, number>>;
  peerCount: number;
  counterparties: Peer[];
  note: string;
  volumes: {
    asset: Asset;
    in: string;
    out: string;
    fees?: string;
    unknown?: number;
    known?: number;
    grossIn?: string;
    sentUnknown?: number;
    sentKnown?: number;
  }[];
  path: { nodes: GraphNode[]; events: string[] };
  transaction?: Pick<Evidence, 'height' | 'blockHash' | 'time' | 'source' | 'index'>;
  collection: { pending: number; completed: number; issues: number; reason?: string };
}
export function eventSide(event: Relation, id: string): Side {
  if (event.from.id === id) return event.to.id === id ? 'self' : 'out';
  return event.to.id === id ? 'in' : 'context';
}
// Keccak-256 of ApprovalForAll(address,address,bool), also present in archived receipts.
const operatorTopic = '17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31';
export function eventAmount(e: Relation, language: 'fr' | 'en' = 'fr') {
  if (e.kind === 'approval' && e.asset) {
    const raw = e.proof.raw;
    if (
      raw &&
      typeof raw === 'object' &&
      'topics' in raw &&
      Array.isArray(raw.topics) &&
      String(raw.topics[0]).replace(/^0x/i, '').toLowerCase() === operatorTopic &&
      (e.amount === '0' || e.amount === '1')
    )
      return e.amount === '1' ? 'Autorisation globale accordée' : 'Autorisation globale retirée';
    if (e.asset.tokenId !== undefined) return e.asset.symbol + ' #' + e.asset.tokenId;
  }
  const amount = displayAmount(e.amount, e.asset, language);
  return e.amount !== undefined && e.asset?.decimals === null
    ? amount + ' · ' + e.asset.symbol
    : amount;
}
export const typeLabels = {
  address: 'Adresse',
  contract: 'Contrat',
  transaction: 'Transaction',
  script: 'Script',
};
export function nodeType(node: Pick<Vertex, 'chain' | 'type' | 'value'>) {
  if (node.type === 'script' && node.value.startsWith('émission/'))
    return node.chain === 'sol' ? 'Émission ou destruction' : 'Adresse nulle';
  if (node.type === 'contract' && node.chain === 'sol') return 'Programme Solana';
  if (node.type === 'address' && node.chain === 'sol') return 'Compte Solana';
  return typeLabels[node.type];
}
export function scriptType({ node: { value, chain }, kinds, directions }: NodeProfile) {
  if (value.startsWith('émission/')) {
    if (kinds.approval && !kinds.transfer)
      return 'L’autorisation enregistrée désigne l’adresse nulle.';
    if (directions.out && !directions.in) return 'Émission de jetons observée dans la preuve.';
    if (directions.in && !directions.out) return 'Destruction de jetons observée dans la preuve.';
    return 'Point de création ou de destruction de jetons inscrit dans la preuve.';
  }
  if (chain !== 'btc') return 'Script enregistré dans ce dossier.';
  if (/^6a(?:[\da-f]{2})*$/i.test(value)) return 'OP_RETURN · sortie de données';
  if (/^(?:21(?:02|03)[\da-f]{64}|4104[\da-f]{128})ac$/i.test(value))
    return 'P2PK · paiement à une clé publique';
  return 'Script de verrouillage Bitcoin';
}
export function sideName(side: Side, node: Pick<Vertex, 'type'>) {
  if (side === 'in') return 'Entrée';
  if (side === 'out') return 'Sortie';
  if (side === 'self') return 'Vers soi';
  return node.type === 'transaction' ? 'Dans la transaction' : 'Activité du jeton';
}
export const peerPageSize = 5;

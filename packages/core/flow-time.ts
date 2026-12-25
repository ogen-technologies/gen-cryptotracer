import { chains, type Chain, type Graph, type Kind, type Relation } from './model.ts';
import type { FlowMap } from './flows.ts';

export type MomentType = Kind | 'creation' | 'deployment' | 'arrival';
export type ReplayLeg = 'source' | 'arrival';
export interface ReplayOrigin {
  chain: Chain;
  tx: string;
  time?: number;
  evidence?: { id: string; position: string; leg: ReplayLeg };
}
const dated = (time?: number): time is number =>
  time !== undefined && Number.isSafeInteger(time) && time > 0 && time <= 8640000000000000;

export function evidenceOrigin(event: Relation, leg: ReplayLeg = 'source'): ReplayOrigin | undefined {
  const proof = leg === 'source' ? event.proof : event.kind === 'bridge' ? event.counterpart : undefined;
  if (!proof || !dated(proof.time)) return;
  return {
    chain: proof.chain, tx: proof.tx, time: proof.time,
    evidence: { id: event.id, position: proof.position, leg },
  };
}

export function transactionOrigin(nodeId: string, time?: number): ReplayOrigin | undefined {
  const match = /^([^:]+):tx:(.+)$/.exec(nodeId);
  if (!match || !Object.hasOwn(chains, match[1])) return;
  return { chain: match[1] as Chain, tx: match[2], ...(dated(time) ? { time } : {}) };
}
// The proof id retrieves the original evidence. Raw receipts never enter the animation buffer.
export type FlowMoment = [
  proof: string,
  from: string,
  to: string,
  time: number,
  chain: Chain,
  height: number,
  index: number | null,
  tx: string,
  position: string,
  type: MomentType,
  amount?: string,
  symbol?: string,
  decimals?: number | null,
];
export type ReplayHeader = { revision: number; snapshot?: FlowMap & { topology: Graph } };
export type ReplayChunk = ReplayHeader | { moments: FlowMoment[] } | { done: true };

import type { Relation, Asset } from './model.ts';
export const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const unsignedUnits = /^[0-9]+$/;
export function creditedAmount(e: Relation) {
  if (e.amount !== undefined && !unsignedUnits.test(e.amount)) return undefined;
  if (e.credited !== undefined) {
    if (!unsignedUnits.test(e.credited)) return undefined;
    return e.amount === undefined || BigInt(e.credited) <= BigInt(e.amount)
      ? e.credited
      : undefined;
  }
  const instruction = e.proof.raw as { programId?: string; parsed?: { type?: string } } | null;
  if (
    e.proof.chain === 'sol' &&
    (instruction?.programId === token2022 || instruction?.parsed?.type === 'transferCheckedWithFee')
  )
    return undefined;
  return e.amount;
}

export const precisionKey = (a: Asset) => JSON.stringify([a.id, a.tokenId ?? null]);
export function assetPrecision(current: Asset, incoming: Asset, conflicts: Set<string>) {
  const key = precisionKey(current);
  const invalid = (v: number | null) => v !== null && (!Number.isInteger(v) || v < 0 || v > 255);
  if (
    invalid(incoming.decimals) ||
    invalid(current.decimals) ||
    (incoming.decimals !== null &&
      current.decimals !== null &&
      incoming.decimals !== current.decimals)
  )
    conflicts.add(key);
  if (conflicts.has(key)) return { ...current, decimals: null };
  return current.decimals === null && incoming.decimals !== null ? incoming : current;
}

export function withheldAmount(e: Relation) {
  const net = creditedAmount(e);
  return net !== undefined && e.amount !== undefined && BigInt(e.amount) >= BigInt(net)
    ? (BigInt(e.amount) - BigInt(net)).toString()
    : undefined;
}

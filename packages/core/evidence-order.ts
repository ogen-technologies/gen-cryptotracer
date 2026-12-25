import type { Evidence } from './model.ts';

export function hasBlockPosition(proof: Pick<Evidence, 'chain' | 'index'>) {
  return proof.chain !== 'sol' || (Number.isSafeInteger(proof.index) && proof.index! >= 0);
}
export function evidenceOrder(
  a: Pick<Evidence, 'chain' | 'height' | 'tx' | 'index' | 'position'>,
  b: Pick<Evidence, 'chain' | 'height' | 'tx' | 'index' | 'position'>,
): number {
  if (a.chain !== b.chain || !hasBlockPosition(a) || !hasBlockPosition(b)) return 0;
  if (a.height !== b.height) return a.height - b.height;
  if (a.tx !== b.tx) return a.index !== null && b.index !== null && a.index >= 0 && b.index >= 0
    ? a.index - b.index : 0;
  if (a.position === b.position) return 0;
  const rank = (p: string) => (p.startsWith('vin/') ? 0 : p.startsWith('vout/') ? 1 : undefined);
  const ar = rank(a.position),
    br = rank(b.position);
  if (ar !== undefined && br !== undefined && ar !== br) return ar - br;
  const pa = a.position.split(/[/.]/),
    pb = b.position.split(/[/.]/);
  if (pa[0] !== pb[0]) return 0;
  for (let i = 1; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === pb[i]) continue;
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    // A TRON internal hash identifies a call. Only numeric instruction indices order siblings.
    if ((pa[0] === 'internal' && i === 1) || !/^\d+$/.test(pa[i]) || !/^\d+$/.test(pb[i])) return 0;
    const left = BigInt(pa[i]),
      right = BigInt(pb[i]);
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

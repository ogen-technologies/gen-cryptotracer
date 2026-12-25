import type { Evidence } from './model.ts';
export function outpoint(tx: unknown, index: unknown) {
  if (
    typeof tx !== 'string' ||
    !tx ||
    typeof index !== 'number' ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index > 0xffffffff
  )
    return;
  return 'btc/' + tx + '/' + index;
}
export function createdOutput(proof: Pick<Evidence, 'tx' | 'position'>) {
  const n = /^vout\/(0|[1-9]\d*)$/.exec(proof.position);
  return n ? outpoint(proof.tx, Number(n[1])) : undefined;
}

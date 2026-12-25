import type { Chain, Evidence } from '../../packages/core/model.ts';
import { vertex } from '../../packages/core/model.ts';
import type { Decoded } from './adapters/base.ts';
import { hasBlockPosition } from '../../packages/core/evidence-order.ts';
export function readReceipt(
  data: string | undefined,
  chain: Chain,
  tx: string,
): Decoded | undefined {
  if (!data) return;
  try {
    const value = JSON.parse(data),
      p = value?.proof;
    if (
      p?.chain === chain &&
      p.tx === vertex(chain, tx, 'transaction').value &&
      Number.isSafeInteger(p.height) &&
      p.height >= 0 &&
      hasBlockPosition(p) &&
      typeof p.blockHash === 'string' &&
      p.blockHash &&
      Array.isArray(value.events)
    )
      return value;
  } catch {}
}
export function matchesBlock(proof: Evidence, expected: Pick<Evidence, 'blockHash' | 'height'>) {
  return proof.height === expected.height && proof.blockHash === expected.blockHash;
}

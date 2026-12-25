import { nativeAsset, vertex } from '../../../packages/core/model.ts';
import type { Decoded } from '../adapters/base.ts';
import type { Move } from './index.ts';
export function receiptFee(d: Decoded): Move | undefined {
  const p = d.proof,
    raw = p.raw as Record<string, any> | null,
    asset = nativeAsset(p.chain);
  if (!raw) return;
  let payer = raw.feePayer as string | undefined,
    units = raw.fee;
  if (units == null || !/^\d+$/.test(String(units)) || BigInt(units) <= 0n) return;
  if (p.chain === 'btc') {
    if (d.events.some((e) => e.amount !== undefined && !/^\d+$/.test(e.amount))) return;
    const sum = (part: string) =>
      d.events
        .filter((e) => e.proof.position.startsWith(part))
        .reduce((n, e) => n + BigInt(e.amount!), 0n);
    if (d.gaps?.length || units == null || sum('vin/') - sum('vout/') !== BigInt(units)) return;
    payer = p.tx;
  } else if (p.chain === 'tron' && !payer) {
    const first = d.events.find(
      (e) =>
        e.proof.position === 'contract/0' && (e.proof.raw as any)?.parameter?.value?.owner_address,
    );
    payer = first?.from.value;
  }
  if (!payer) return;
  const from = vertex(p.chain, payer, p.chain === 'btc' ? 'transaction' : 'address');
  const id = 'fee/' + (p.chain + '/' + p.tx);
  return {
    id,
    from,
    to: vertex(p.chain, 'frais/' + p.tx, 'script'),
    at: {
      chain: p.chain,
      tx: p.tx,
      height: p.height,
      index: p.index,
      blockHash: p.blockHash,
      time: p.time,
      position: 'fee',
    },
    kind: 'fee',
    debit: JSON.stringify([asset.id, from.id]),
    credit: id,
    asset,
    amount: String(units),
    proofIds: [id],
  };
}

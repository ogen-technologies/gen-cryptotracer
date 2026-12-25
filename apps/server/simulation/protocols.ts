import { base58 } from '@scure/base';
import type { Chain, Relation } from '../../../packages/core/model.ts';
import type { Decoded } from '../adapters/base.ts';
import { addr, cMessengers, pda, usdc, W_SOL, W_TOKENS, wChains } from '../adapters/protocols.ts';
import type { Move } from './index.ts';

function party(m: Move, value: string, dest = false) {
  return (
    (dest ? m.to : m.from).value === value ||
    (dest ? m.credit : m.debit) === JSON.stringify([m.asset.id, value])
  );
}
const emission = (v: string) => v.startsWith('émission/');
function wrapped(m: Move, canonical: number, token: Buffer, d?: Decoded) {
  const chain = m.at.chain,
    name = m.asset.id.slice(chain.length + 1);
  if (wChains[canonical] === chain) return name === addr(chain, token);
  if (chain === 'sol') {
    const network = Buffer.alloc(2);
    network.writeUInt16BE(canonical);
    return (
      name ===
      base58.encode(
        Buffer.from(pda(Buffer.concat([Buffer.from('wrapped'), network, token]), W_SOL), 'hex'),
      )
    );
  }
  return d?.wrappedOrigins?.[m.asset.id] === canonical + '/' + token.toString('hex');
}
const circleVault = base58.encode(
  Buffer.from(
    pda(
      Buffer.concat([Buffer.from('custody'), Buffer.from(base58.decode(usdc.sol))]),
      cMessengers.sol,
    ),
    'hex',
  ),
);
const circleAuthority = base58.encode(
  Buffer.from(pda(Buffer.from('token_minter'), cMessengers.sol), 'hex'),
);
const circleCustody = (m: Move, receive: boolean) =>
  (receive ? m.from : m.to).value === circleAuthority &&
  (receive ? m.debit : m.credit) === JSON.stringify(['sol:' + usdc.sol, circleVault]);
export const bridgeOrigin = (m: Move) =>
  m.from.value === W_TOKENS[m.at.chain] || (m.at.chain === 'sol' && circleCustody(m, true));
export function bridgeCorridors(
  edges: Relation[],
  txs: Map<string, Move[]>,
  receipts: Map<string, Decoded>,
) {
  const corridors: { e: Relation; debit: Move; credit: Move; fee: bigint }[] = [];
  const uses = new Map<string, number>();
  for (const e of edges) {
    if (!e.counterpart) continue;
    const sendKey = e.proof.chain + '/' + e.proof.tx,
      receiveKey = e.counterpart.chain + '/' + e.counterpart.tx;
    const send = txs.get(sendKey) || [],
      receive = txs.get(receiveKey) || [];
    for (const m of receive)
      if (
        emission(m.from.value) ||
        m.from.value === W_TOKENS[m.at.chain] ||
        (m.at.chain === 'sol' && circleCustody(m, true))
      )
        m.originBoundary =
          'Débit du pont ou correspondance avec la réception insuffisamment documentés.';
    const raw = e.proof.raw as Record<string, any>,
      sc = e.proof.chain,
      dc = e.counterpart.chain;
    for (const v of send) {
      if (
        emission(v.to.value) ||
        v.to.value === W_TOKENS[sc] ||
        (sc === 'sol' && circleCustody(v, false)) ||
        (e.protocol === 'Circle CCTP V2' &&
          send.some(
            (b) =>
              emission(b.to.value) &&
              b.from.id === v.to.id &&
              b.amount === v.amount &&
              b.asset.id === v.asset.id,
          ))
      )
        v.boundary = 'Réception du pont ou montant net non établi.';
    }
    let debits: Move[] = [],
      credits: Move[] = [],
      fee = 0n;
    if (
      e.protocol === 'Circle CCTP V2' &&
      (sc === 'eth' || sc === 'sol') &&
      (dc === 'eth' || dc === 'sol')
    ) {
      const message = raw?.event?.message;
      if (typeof message !== 'string' || !/^0x[0-9a-f]+$/i.test(message)) continue;
      const m = Buffer.from(message.slice(2), 'hex');
      if (
        m.length < 376 ||
        m.readUInt32BE(0) !== 1 ||
        m.readUInt32BE(148) !== 1 ||
        m.readUInt32BE(4) !== (sc === 'eth' ? 0 : 5) ||
        m.readUInt32BE(8) !== (dc === 'eth' ? 0 : 5) ||
        raw.messageId !== sc + '/' + m.subarray(12, 44).toString('hex') ||
        addr(sc, m.subarray(152, 184)) !== usdc[sc]
      )
        continue;
      const gross = BigInt('0x' + m.subarray(216, 248).toString('hex'));
      fee = BigInt('0x' + m.subarray(312, 344).toString('hex'));
      if (fee >= gross) continue;
      const src = send.filter(
        (v) => v.asset.id === sc + ':' + usdc[sc] && BigInt(v.amount) === gross,
      );
      debits = src.filter(
        (v) =>
          party(v, addr(sc, m.subarray(248, 280))) &&
          (emission(v.to.value) ||
            (sc === 'sol' && circleCustody(v, false)) ||
            src.some((b) => b.from.id === v.to.id && emission(b.to.value))),
      );
      credits = receive.filter(
        (v) =>
          v.asset.id === dc + ':' + usdc[dc] &&
          BigInt(v.amount) === gross - fee &&
          party(v, addr(dc, m.subarray(184, 216)), true) &&
          (emission(v.from.value) ||
            (dc === 'sol' && circleCustody(v, true)) ||
            receive.some(
              (b) =>
                emission(b.from.value) &&
                b.to.id === v.from.id &&
                b.asset.id === v.asset.id &&
                BigInt(b.amount) === gross,
            )),
      );
    } else if (e.protocol === 'Wormhole WTT') {
      const messageId = String(raw?.messageId ?? '').split('/');
      if (
        messageId.length !== 3 ||
        wChains[Number(messageId[0])] !== sc ||
        !/^[a-f0-9]{64}$/i.test(messageId[1]) ||
        !/^\d+$/.test(messageId[2])
      )
        continue;
      const sd = receipts.get(sendKey),
        rd = receipts.get(receiveKey);
      const payload =
        raw?.transferPayload ||
        sd?.signals?.find(
          (s) => s.protocol === e.protocol && s.side === 'send' && s.key === raw?.messageId,
        )?.payload;
      if (typeof payload !== 'string' || !/^[0-9a-f]+$/i.test(payload)) continue;
      const m = Buffer.from(payload, 'hex');
      if (m.length < 133 || ![1, 3].includes(m[0]) || wChains[m.readUInt16BE(99)] !== dc) continue;
      const token = m.subarray(33, 65),
        canonical = m.readUInt16BE(65),
        qty = BigInt('0x' + m.subarray(1, 33).toString('hex'));
      const units = (v: Move) =>
        v.asset.decimals === null ? 0n : 10n ** BigInt(Math.max(0, v.asset.decimals - 8));
      const custody = (v: Move, dest: boolean) => {
        const key = dest ? v.debit : v.credit,
          account = dest ? v.from.value : v.to.value;
        if (wChains[canonical] !== v.at.chain) return emission(account);
        if (v.at.chain !== 'sol') return account === W_TOKENS[v.at.chain];
        try {
          const vault = base58.encode(
            Buffer.from(pda(Buffer.from(base58.decode(v.asset.id.slice(4))), W_SOL), 'hex'),
          );
          return key === JSON.stringify([v.asset.id, vault]);
        } catch {
          return false;
        }
      };
      debits = send.filter(
        (v) =>
          wrapped(v, canonical, token, sd) &&
          custody(v, false) &&
          BigInt(v.amount) === qty * units(v),
      );
      const dest = addr(dc, m.subarray(67, 99));
      const output = receive.filter((v) => wrapped(v, canonical, token, rd) && custody(v, true));
      credits = output.filter((v) => party(v, dest, true) && BigInt(v.amount) <= qty * units(v));
      if (debits.length === 1 && credits.length === 1) {
        const c = credits[0],
          scale = units(c);
        if (!scale || BigInt(c.amount) % scale) continue;
        const diff = qty - BigInt(c.amount) / scale;
        // Only an actual, distinct payout in the same redemption can explain a relayer fee.
        if (
          diff &&
          (m[0] !== 1 ||
            output.filter(
              (v) => v !== c && v.asset.id === c.asset.id && BigInt(v.amount) === diff * scale,
            ).length !== 1 ||
            diff !== BigInt('0x' + m.subarray(101, 133).toString('hex')))
        )
          continue;
        fee = diff * units(debits[0]);
      }
    }
    for (const m of debits) m.boundary = 'Réception du pont ou montant net non établi.';
    if (debits.length !== 1 || credits.length !== 1) continue;
    const debit = debits[0],
      credit = credits[0];
    if (debit.uncertainPrecision || credit.uncertainPrecision) continue;
    if (e.protocol === 'Circle CCTP V2') {
      if ([debit, credit].some((m) => m.asset.decimals !== null && m.asset.decimals !== 6))
        continue;
      for (const m of [debit, credit])
        if (m.asset.decimals === null) m.asset = { ...m.asset, decimals: 6, symbol: 'USDC' };
    }
    if (debit.asset.decimals === null || credit.asset.decimals === null) continue;
    if (
      (BigInt(debit.amount) - fee) * 10n ** BigInt(credit.asset.decimals) !==
      BigInt(credit.amount) * 10n ** BigInt(debit.asset.decimals)
    )
      continue;
    corridors.push({ e, debit, credit, fee });
    for (const id of [debit.id, credit.id]) uses.set(id, (uses.get(id) || 0) + 1);
  }
  const extra: Move[] = [];
  for (const { e, debit, credit, fee } of corridors) {
    if (uses.get(debit.id) !== 1 || uses.get(credit.id) !== 1) continue;
    debit.boundary = undefined;
    debit.missingTokenDestination = undefined;
    if (fee) debit.bridgeNet = String(BigInt(debit.amount) - fee);
    credit.originBoundary = undefined;
    credit.missingTokenSource = undefined;
    debit.pending = true;
    debit.credit = e.id;
    const vault = {
      ...debit.to,
      id: 'transit/' + e.id,
      label: e.protocol,
      type: 'transaction' as const,
    };
    debit.receivedBy = debit.to;
    debit.to = vault;
    credit.debit = e.id;
    credit.from = vault;
    credit.kind = 'bridge';
    credit.after = debit.id;
    credit.proofIds = [e.id, credit.id, debit.id];
    if (fee)
      extra.push({
        ...credit,
        id: 'bridge-fee/' + e.id,
        kind: 'fee',
        to: { ...vault, id: 'fees/' + e.id, label: 'Frais du pont', type: 'script' },
        asset: debit.asset,
        amount: String(fee),
        credit: 'fees/' + e.id,
        pending: false,
      });
  }
  return extra;
}

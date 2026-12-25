import { createHash } from 'node:crypto';
import { base58, hex } from '@scure/base';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { type Evidence, type Chain } from '../../../packages/core/model.ts';
import { config, boundedURL, request, rpc, evtProof, type Data, type Signal } from './base.ts';
const sig = (s: string) => '0x' + hex.encode(keccak_256(Buffer.from(s)));
const disc = (s: string) =>
  createHash('sha256')
    .update('global:' + s)
    .digest()
    .subarray(0, 8);
export const W_CORE = '0x98f3c9e6e3face36baad05fe09d375ef1464288b';
export const W_SOL = 'wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb',
  W_SOL_CORE = 'worm2ZoG2kUd4vFXhvjh93UUH596ayRfgQ2MgjNMTth';
export const W_TOKENS: Partial<Record<Chain, string>> = {
  eth: '0x3ee18b2214aff97000d974cf647e7c347e8fa585',
  bsc: '0xb6f6d86a8f9879a9c87f643768d9efc38c1da6e7',
};
export const wChains: Record<number, Chain> = { 1: 'sol', 2: 'eth', 4: 'bsc' };
export const C_ETH = '0x81d40f21f12a8f0e3252bccb954d722d4c464b64',
  C_SOL = 'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC';
export const cMessengers = {
  eth: '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d',
  sol: 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe',
};
export const usdc = {
  eth: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  sol: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};
export function pda(seed: Buffer, program: string) {
  for (let bump = 255; bump >= 0; bump--) {
    const bytes = createHash('sha256')
      .update(
        Buffer.concat([
          seed,
          Buffer.from([bump]),
          base58.decode(program),
          Buffer.from('ProgramDerivedAddress'),
        ]),
      )
      .digest();
    try {
      ed25519.Point.fromBytes(bytes);
    } catch {
      return bytes.toString('hex');
    }
  }
  throw Error('PDA introuvable.');
}
const solEmitter = pda(Buffer.from('emitter'), W_SOL);
const emitter = (chain: Chain) =>
  chain === 'sol' ? solEmitter : W_TOKENS[chain]?.slice(2).padStart(64, '0');
export const addr = (chain: Chain, b: Buffer) =>
  chain === 'sol' ? base58.encode(b) : '0x' + b.subarray(-20).toString('hex');
const bytes = (chain: Chain, s: string) =>
  chain === 'sol' ? Buffer.from(base58.decode(s)) : Buffer.from(s.slice(2).padStart(64, '0'), 'hex');
const abi = (data: Buffer, index: number) => {
  const off = Number(BigInt('0x' + data.subarray(index * 32, index * 32 + 32).toString('hex')));
  const length = Number(BigInt('0x' + data.subarray(off, off + 32).toString('hex')));
  if (!Number.isSafeInteger(length) || off + 32 + length > data.length) throw Error('ABI tronquée.');
  return data.subarray(off + 32, off + 32 + length);
};
const wPublished = sig('LogMessagePublished(address,uint64,uint32,bytes,uint8)'),
  wRedeemed = sig('TransferRedeemed(uint16,bytes32,uint64)');
const cSent = sig('MessageSent(bytes)'),
  cReceived = sig('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)');
function worm(
  proof: Evidence,
  side: Signal['side'],
  src: number,
  em: string,
  seq: bigint,
  body?: Buffer,
): Signal | undefined {
  const source = wChains[src];
  if (!source || em !== emitter(source)) return;
  const destination =
    body && body.length >= 101 && [1, 3].includes(body[0])
      ? wChains[body.readUInt16BE(99)]
      : side === 'receive'
        ? proof.chain
        : undefined;
  if (
    !destination ||
    source === destination ||
    (side === 'send' ? source : destination) !== proof.chain
  )
    return;
  return {
    protocol: 'Wormhole WTT',
    side,
    key: [src, em, seq].join('/'),
    source,
    destination,
    target: body ? addr(destination, body.subarray(67, 99)) : '',
    payload: body?.toString('hex') || '',
    proof,
  };
}
function circle(proof: Evidence, side: Signal['side'], m: Buffer): Signal | undefined {
  if (m.length < 376 || m.readUInt32BE(0) !== 1 || m.readUInt32BE(148) !== 1) return;
  const domain = (n: number) => (n === 0 ? 'eth' : n === 5 ? 'sol' : undefined);
  const source = domain(m.readUInt32BE(4)),
    destination = domain(m.readUInt32BE(8));
  if (
    !source ||
    !destination ||
    source === destination ||
    (side === 'send' ? source : destination) !== proof.chain
  )
    return;
  if (
    addr(source, m.subarray(44, 76)) !== cMessengers[source] ||
    addr(destination, m.subarray(76, 108)) !== cMessengers[destination] ||
    addr(source, m.subarray(152, 184)) !== usdc[source]
  )
    return;
  const nonce = m.subarray(12, 44).toString('hex');
  // Iris assigns the nonce and the executed finality, fee and expiration after the burn.
  const immutable = Buffer.concat([
    m.subarray(0, 12),
    m.subarray(44, 144),
    m.subarray(148, 312),
    m.subarray(376),
  ]);
  return {
    protocol: 'Circle CCTP V2',
    side,
    key: source + '/' + nonce,
    source,
    destination,
    target: addr(destination, m.subarray(184, 216)),
    sender: addr(source, m.subarray(248, 280)),
    payload: createHash('sha256').update(immutable).digest('hex'),
    proof,
  };
}
export function evmSignals(proof: Evidence, tx: Data, receipt: Data): Signal[] {
  const out: Signal[] = [];
  for (const log of receipt.logs || []) {
    const topics = log.topics || [],
      contract = log.address?.toLowerCase(),
      p = evtProof(proof, 'log/' + Number(log.logIndex), log);
    const data = Buffer.from((log.data || '').slice(2), 'hex');
    let s: Signal | undefined;
    if (
      contract === W_CORE &&
      topics[0] === wPublished &&
      topics[1]?.slice(-40) === W_TOKENS[proof.chain]?.slice(2)
    )
      s = worm(
        p,
        'send',
        proof.chain === 'eth' ? 2 : 4,
        topics[1].slice(2),
        data.readBigUInt64BE(24),
        abi(data, 2),
      );
    if (contract === W_TOKENS[proof.chain] && topics[0] === wRedeemed && topics.length === 4)
      s = worm(p, 'receive', Number(topics[1]), topics[2].slice(2), BigInt(topics[3]));
    if (proof.chain === 'eth' && contract === C_ETH) {
      if (topics[0] === cSent) s = circle(p, 'send', abi(data, 0));
      if (topics[0] === cReceived && topics[2]) {
        // Reconstruct the verified envelope from the successful transmitter event and its burn body.
        const m = Buffer.alloc(148);
        m.writeUInt32BE(1);
        m.writeUInt32BE(Number(BigInt('0x' + data.subarray(0, 32).toString('hex'))), 4);
        Buffer.from(topics[2].slice(2), 'hex').copy(m, 12);
        data.subarray(32, 64).copy(m, 44);
        bytes('eth', cMessengers.eth).copy(m, 76);
        if (
          tx.to?.toLowerCase() === C_ETH &&
          tx.input?.slice(0, 10) === sig('receiveMessage(bytes,bytes)').slice(0, 10)
        ) {
          const full = abi(Buffer.from(tx.input.slice(10), 'hex'), 0);
          if (full.subarray(12, 44).equals(m.subarray(12, 44))) s = circle(p, 'receive', full);
        }
        if (!s) {
          const body = abi(data, 2);
          s = circle(p, 'receive', Buffer.concat([m, body]));
          if (s) s.payload = '';
        }
      }
    }
    if (s) out.push(s);
  }
  return out;
}
function flat(t: Data): Data[] {
  return t.transaction.message.instructions.flatMap((ix: Data, i: number) => [
    ix,
    ...(t.meta.innerInstructions?.find((g: Data) => g.index === i)?.instructions || []),
  ]);
}
export async function loadWormAccounts(t: Data) {
  if (t.meta?.err) return;
  const ops = flat(t).filter(
    (ix) => ix.programId === W_SOL && ix.data && [2, 3].includes(base58.decode(ix.data)[0]),
  );
  for (const ix of ops) {
    const k = ix.accounts?.[2];
    if (!k) continue;
    const r = await rpc(config.sol, 'getAccountInfo', [
      k,
      { encoding: 'base64', commitment: 'finalized' },
    ]);
    if (r?.value?.owner === W_SOL_CORE) ix.postedVaa = r.value.data[0];
  }
}
export function solSignals(proof: Evidence, t: Data): Signal[] {
  const out: Signal[] = [];
  const seqs: bigint[] = [];
  let active = '';
  const stack: string[] = [];
  for (const line of t.meta?.logMessages || []) {
    const invoke = /^Program (\w+) invoke \[(\d+)\]/.exec(line);
    if (invoke) {
      stack.length = Number(invoke[2]) - 1;
      stack.push(invoke[1]);
      active = stack.at(-1)!;
    }
    const seq = /^Program log: Sequence: (\d+)/.exec(line);
    if (seq && active === W_SOL_CORE) seqs.push(BigInt(seq[1]));
    if (/^Program \w+ (success|failed)/.test(line)) {
      stack.pop();
      active = stack.at(-1) || '';
    }
  }
  for (const [i, ix] of flat(t).entries()) {
    if (!ix.data || ![W_SOL_CORE, W_SOL, C_SOL].includes(ix.programId)) continue;
    const d = Buffer.from(base58.decode(ix.data)),
      p = evtProof(proof, 'bridge-ix/' + i, ix);
    let s: Signal | undefined;
    if (ix.programId === W_SOL_CORE && [1, 8].includes(d[0]) && d.length >= 9) {
      const sequence = seqs.shift();
      if (sequence !== undefined && ix.accounts?.[2] === base58.encode(Buffer.from(solEmitter, 'hex')))
        s = worm(p, 'send', 1, solEmitter, sequence, d.subarray(9, 9 + d.readUInt32LE(5)));
    }
    if (ix.programId === W_SOL && ix.postedVaa) {
      const m = Buffer.from(ix.postedVaa, 'base64');
      if (m.length >= 95 && m.subarray(0, 3).toString() === 'vaa')
        s = worm(
          p,
          'receive',
          m.readUInt16LE(57),
          m.subarray(59, 91).toString('hex'),
          m.readBigUInt64LE(49),
          m.subarray(95, 95 + m.readUInt32LE(91)),
        );
    }
    if (ix.programId === C_SOL && d.subarray(0, 8).equals(disc('receive_message')))
      s = circle(p, 'receive', d.subarray(12, 12 + d.readUInt32LE(8)));
    if (
      ix.programId === C_SOL &&
      d.subarray(0, 8).equals(disc('send_message')) &&
      ix.accounts?.includes(cMessengers.sol) &&
      d.length >= 84
    ) {
      const m = Buffer.alloc(148);
      m.writeUInt32BE(1);
      m.writeUInt32BE(5, 4);
      m.writeUInt32BE(d.readUInt32LE(8), 8);
      bytes('sol', cMessengers.sol).copy(m, 44);
      d.subarray(12, 44).copy(m, 76);
      d.subarray(44, 76).copy(m, 108);
      m.writeUInt32BE(d.readUInt32LE(76), 140);
      s = circle(p, 'send', Buffer.concat([m, d.subarray(84, 84 + d.readUInt32LE(80))]));
    }
    if (s) out.push(s);
  }
  return out;
}
export async function bindCircle(s: Signal): Promise<Signal> {
  if (s.protocol !== 'Circle CCTP V2' || s.side !== 'send') return s;
  const d = await request(
    boundedURL(config.circle, 'v2/messages/' + (s.source === 'eth' ? 0 : 5), {
      transactionHash: s.proof.tx,
    }),
  );
  const matches = (d.messages || [])
    .filter((m: Data) => m.status === 'complete' && /^0x[0-9a-f]+$/i.test(m.message))
    .map((m: Data) => ({
      raw: m,
      signal: circle(s.proof, 'send', Buffer.from(m.message.slice(2), 'hex')),
    }))
    .filter((v: Data) => v.signal?.payload === s.payload);
  if (matches.length !== 1) throw Error('Attestation Circle absente ou ambiguë.');
  const m = matches[0];
  return {
    ...s,
    key: m.signal.key,
    lookup: m.raw.destinationMintTxHash || m.raw.forwardTxHash || undefined,
    proof: {
      ...s.proof,
      raw: { event: s.proof.raw, message: m.raw.message, attestation: m.raw.attestation },
    },
  };
}
export function bridgeMatch(a: Signal, b: Signal) {
  return (
    a.side !== b.side &&
    a.protocol === b.protocol &&
    a.source === b.source &&
    a.destination === b.destination &&
    a.key === b.key &&
    (!a.payload || !b.payload || a.payload === b.payload) &&
    (!a.target || !b.target || a.target === b.target) &&
    !(a.protocol === 'Circle CCTP V2' && /\/0{64}$/.test(a.key))
  );
}
export async function wormCandidate(s: Signal): Promise<string | undefined> {
  const d = await request(boundedURL(config.wormhole, 'api/v1/operations/' + s.key));
  const op = d?.sourceChain || d?.targetChain ? d : d?.data;
  if (!op) return;
  const { sourceChain, targetChain } = op;
  const [chain, emitter, sequence] = s.key.split('/');
  if ((op.id != null && op.id !== s.key) ||
      (op.emitterChain != null && String(op.emitterChain) !== chain) ||
      (op.emitterAddress?.hex != null && op.emitterAddress.hex.toLowerCase() !== emitter) ||
      (op.sequence != null && String(op.sequence) !== sequence) ||
      (sourceChain?.chainId != null && wChains[sourceChain.chainId] !== s.source) ||
      (targetChain?.chainId != null && wChains[targetChain.chainId] !== s.destination)) return;
  const local = s.side === 'send' ? sourceChain : targetChain;
  const remote = s.side === 'send' ? targetChain : sourceChain;
  const normalize = (hash: string, chain: Chain) => chain === 'sol' ? hash : hash.toLowerCase();
  const known = local?.transaction?.txHash;
  if (known != null && (typeof known !== 'string' ||
      normalize(known, s.proof.chain) !== normalize(s.proof.tx, s.proof.chain))) return;
  const candidate = remote?.transaction?.txHash;
  if (typeof candidate !== 'string') return;
  const network = s.side === 'send' ? s.destination : s.source;
  if (network === 'sol') {
    try { if (base58.decode(candidate).length === 64) return candidate; } catch {}
  } else if (/^0x[0-9a-f]{64}$/i.test(candidate)) return candidate.toLowerCase();
}

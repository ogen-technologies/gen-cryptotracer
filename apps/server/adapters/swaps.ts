import { keccak_256 } from '@noble/hashes/sha3.js';
import { base58, hex } from '@scure/base';
import { createHash } from 'node:crypto';
import { baseCheck, tronAddress } from '../../../packages/core/input.ts';
import { relation, vertex, type Evidence, type Relation } from '../../../packages/core/model.ts';
import { creditedAmount } from '../../../packages/core/money.ts';
import type { Data, Decoded } from './base.ts';

const topic = (name: string) => hex.encode(keccak_256(new TextEncoder().encode(name)));
const swap = topic('Swap(address,uint256,uint256,uint256,uint256,address)');
const deposit = topic('Deposit(address,uint256)'),
  withdrawal = topic('Withdrawal(address,uint256)');
const deployments = {
  eth: {
    name: 'Uniswap V2',
    factory: '0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f',
    wrapper: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    token: 'WETH',
    decimals: 18,
  },
  bsc: {
    name: 'PancakeSwap V2',
    factory: '0xca143ce32fe78f1f7019d7d551a6402fc5350c73',
    wrapper: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c',
    token: 'WBNB',
    decimals: 18,
  },
  tron: {
    name: 'SunSwap V2',
    factory: 'TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY',
    wrapper: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR',
    token: 'WTRX',
    decimals: 6,
  },
};
const strip = (s: unknown) => (typeof s === 'string' ? s.replace(/^0x/i, '').toLowerCase() : '');
const num = (e: Relation) =>
  /^log\/\d+$/.test(e.proof.position) ? Number(e.proof.position.slice(4)) : -1;
const uncertain =
  'Échange détecté. La paire ou les deux mouvements ne sont pas établis par le reçu.';
type PairLookup = (factory: string, parameters: string) => Promise<string | undefined>;
function limit(d: Decoded, e: Relation, side: 'input' | 'output') {
  (d.conversionLimits ??= []).push({ event: e.id, side, reason: uncertain });
}
function document(
  d: Decoded,
  protocol: string,
  pool: string,
  proof: Evidence,
  input: Relation,
  output: Relation,
  oneToOne = false,
) {
  if (
    !creditedAmount(input) ||
    !creditedAmount(output) ||
    BigInt(creditedAmount(input)!) === 0n ||
    BigInt(creditedAmount(output)!) === 0n
  )
    return;
  (d.conversions ??= []).push({
    protocol,
    pool,
    position: proof.position,
    proof,
    input: input.id,
    output: output.id,
    oneToOne: oneToOne || undefined,
  });
}
// The named V2 factories register a token pair only once. Authenticate the emitter independently of its logs.
export async function accountSwaps(d: Decoded, logs: Data[], getPair: PairLookup) {
  const chain = d.proof.chain;
  if (chain !== 'eth' && chain !== 'bsc' && chain !== 'tron') return;
  const config = deployments[chain];
  const address = (v: string) => (chain === 'tron' ? tronAddress(v) : '0x' + strip(v));
  const bytes = (v: string) =>
    chain === 'tron' ? hex.encode(baseCheck.decode(v).slice(1)) : strip(v);
  const transfers = d.events.filter(
    (e) => e.kind === 'transfer' && e.asset && e.asset.tokenId === undefined,
  );
  const last = new Map<string, number>(),
    registration = new Map<string, string | undefined>();
  for (const [i, log] of logs.entries()) {
    const sig = strip(log.topics?.[0]);
    if (log.removed || ![swap, deposit, withdrawal].includes(sig)) continue;
    const raw = strip(log.address);
    if (!/^(41)?[a-f0-9]{40}$/.test(raw)) continue;
    const pool = address(raw),
      position = chain === 'tron' ? i : Number(log.logIndex);
    if (!Number.isSafeInteger(position) || position < 0) continue;
    const proof = { ...d.proof, position: 'log/' + position, raw: log };
    const payload = strip(log.data);
    if (sig !== swap) {
      if (
        pool !== config.wrapper ||
        !/^[a-f0-9]{64}$/.test(payload) ||
        log.topics?.length !== 2 ||
        !/^0{24}[a-f0-9]{40}$/.test(strip(log.topics[1]))
      )
        continue;
      const holder = address(strip(log.topics[1]).slice(-40)),
        amount = BigInt('0x' + payload).toString(),
        into = sig === deposit;
      const natives = transfers.filter(
        (e) =>
          e.asset!.id === chain + ':native' &&
          e.from.value === (into ? holder : pool) &&
          e.to.value === (into ? pool : holder) &&
          e.amount === amount,
      );
      for (const e of natives) limit(d, e, into ? 'input' : 'output');
      if (
        natives.length !== 1 ||
        logs.filter(
          (l) =>
            strip(l.address) === raw &&
            strip(l.topics?.[0]) === sig &&
            strip(l.topics?.[1]) === strip(log.topics[1]) &&
            strip(l.data) === payload,
        ).length !== 1
      )
        continue;
      const issuer = vertex(chain, 'émission/' + proof.tx + '/' + proof.position, 'script'),
        owner = vertex(chain, holder);
      const matching = transfers.filter(
        (e) =>
          e.asset!.id === chain + ':' + pool &&
          e.amount === amount &&
          (into ? e.from : e.to).value.startsWith('émission/') &&
          (into ? e.to : e.from).value === holder,
      );
      if (matching.length > 1) continue;
      const wrapped =
        matching[0] ??
        relation(
          proof,
          into ? issuer : owner,
          into ? owner : issuer,
          'transfer',
          { id: chain + ':' + pool, symbol: config.token, decimals: config.decimals },
          amount,
        );
      if (!matching.length) d.events.push(wrapped);
      document(
        d,
        config.token,
        pool,
        proof,
        into ? natives[0] : wrapped,
        into ? wrapped : natives[0],
        true,
      );
      continue;
    }
    const previous = last.get(pool) ?? -1;
    last.set(pool, position);
    const legs = transfers.filter((e) => num(e) > previous && num(e) < position);
    const inputs = legs.filter((e) => e.to.value === pool),
      outputs = legs.filter((e) => e.from.value === pool);
    for (const e of inputs) limit(d, e, 'input');
    for (const e of outputs) limit(d, e, 'output');
    if (
      !/^[a-f0-9]{256}$/.test(payload) ||
      log.topics?.length !== 3 ||
      !/^0{24}[a-f0-9]{40}$/.test(strip(log.topics[2]))
    )
      continue;
    const amounts = payload.match(/.{64}/g)!.map((x) => BigInt('0x' + x));
    const a = amounts[0] > 0n ? 0 : 1,
      b = 1 - a;
    if (!amounts[a] || amounts[b] || !amounts[2 + b] || amounts[2 + a]) continue;
    const recipient = address(strip(log.topics[2]).slice(-40));
    // Multiple funding transfers, flash repayments and ambiguous recipients stay explicit boundaries.
    if (inputs.length !== 1 || outputs.length !== 1) continue;
    const input = inputs[0],
      output = outputs[0];
    if (
      num(input) >= num(output) ||
      creditedAmount(input) !== String(amounts[a]) ||
      output.amount !== String(amounts[2 + b]) ||
      output.to.value !== recipient ||
      !creditedAmount(output)
    )
      continue;
    const tokens = [input, output].map((e) => bytes(e.asset!.id.slice(chain.length + 1)));
    if (
      tokens.some((t) => !/^([0-9a-f]{40})$/.test(t)) ||
      tokens[0] === tokens[1] ||
      tokens[0] < tokens[1] !== (a === 0)
    )
      continue;
    const args = tokens
      .sort()
      .map((t) => t.padStart(64, '0'))
      .join('');
    if (!registration.has(args)) {
      let pair: string | undefined;
      try {
        pair = await getPair(config.factory, args);
      } catch {
        /* Missing historical state leaves the boundary visible. */
      }
      registration.set(args, pair);
    }
    const pair = strip(registration.get(args));
    if (!/^0{24}[0-9a-f]{40}$/.test(pair) || pair.slice(-40) !== bytes(pool)) continue;
    document(
      d,
      config.name,
      pool,
      { ...proof, raw: { log, factory: config.factory, getPair: pair } },
      input,
      output,
    );
  }
}

const raydium = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const discriminators = ['swap_base_input', 'swap_base_output'].map((name) =>
  createHash('sha256')
    .update('global:' + name)
    .digest('hex')
    .slice(0, 16),
);
export interface SolInstruction {
  ix: Data;
  pos: string;
  outer: Data;
  parent?: string;
  parentPos?: string;
}
export function solSwaps(d: Decoded, instructions: SolInstruction[], tokenPrograms: string[]) {
  const moves = new Map(
    d.events.filter((e) => e.kind === 'transfer').map((e) => [e.proof.position, e]),
  );
  for (const { ix, pos } of instructions) {
    if (ix.programId !== raydium || typeof ix.data !== 'string') continue;
    let data: Uint8Array;
    try {
      data = base58.decode(ix.data);
    } catch {
      continue;
    }
    const a = ix.accounts;
    if (
      data.length !== 24 ||
      !discriminators.includes(hex.encode(data.slice(0, 8))) ||
      !Array.isArray(a) ||
      a.length < 13
    )
      continue;
    const children = instructions.filter(
      (child) => child.parentPos === pos && tokenPrograms.includes(child.ix.programId),
    );
    const candidates = children.map((c) => moves.get(c.pos)).filter((e): e is Relation => !!e);
    const leg = (e: Relation, src: string, dst: string, mint: string, program: string) => {
      const raw = e.proof.raw as Data,
        info = raw?.parsed?.info;
      return (
        raw?.programId === program &&
        info?.source === src &&
        info?.destination === dst &&
        e.asset?.id === 'sol:' + mint
      );
    };
    const inputs = candidates.filter((e) => leg(e, a[4], a[6], a[10], a[8]));
    const outputs = candidates.filter((e) => leg(e, a[7], a[5], a[11], a[9]));
    const outer = pos.split('/').slice(0, 2).join('/') + '/';
    for (const c of instructions) {
      if (!c.pos.startsWith(outer)) continue;
      const movement = moves.get(c.pos);
      if (!movement) continue;
      if (leg(movement, a[4], a[6], a[10], a[8])) limit(d, movement, 'input');
      if (leg(movement, a[7], a[5], a[11], a[9])) limit(d, movement, 'output');
    }
    if (
      children.length === 2 &&
      inputs.length === 1 &&
      outputs.length === 1 &&
      children[0].pos === inputs[0].proof.position &&
      children[1].pos === outputs[0].proof.position &&
      a[10] !== a[11]
    )
      document(
        d,
        'Raydium CPMM',
        a[3],
        { ...d.proof, position: pos, raw: ix },
        inputs[0],
        outputs[0],
      );
  }
}

const nativeMint = 'So11111111111111111111111111111111111111112';
export function nativeSolWraps(
  d: Decoded,
  instructions: SolInstruction[],
  tokenProgram: string,
  t: Data,
) {
  const keys: string[] = t.transaction.message.accountKeys.map((k: Data | string) =>
    typeof k === 'string' ? k : k.pubkey,
  );
  const balance = (account: string, phase: 'pre' | 'post') =>
    (t.meta[phase + 'TokenBalances'] ?? []).find(
      (b: Data) =>
        keys[b.accountIndex] === account &&
        b.mint === nativeMint &&
        b.programId !== undefined &&
        b.programId === tokenProgram,
    );
  const lamports = (key: string, phase: 'pre' | 'post') =>
    t.meta[phase + 'Balances']?.[keys.indexOf(key)];
  for (const entry of instructions) {
    const { ix, pos } = entry,
      info = ix.parsed?.info,
      type = ix.parsed?.type;
    if (
      ix.programId !== tokenProgram ||
      !info?.account ||
      !['syncNative', 'closeAccount'].includes(type)
    )
      continue;
    const account = info.account,
      before = balance(account, 'pre'),
      after = balance(account, 'post'),
      into = type === 'syncNative';
    if (!before?.owner || !/^\d+$/.test(before.uiTokenAmount?.amount)) continue;
    const start = BigInt(before.uiTokenAmount.amount),
      owner = vertex('sol', before.owner);
    const proof = { ...d.proof, position: pos, raw: ix },
      issue = vertex('sol', 'émission/' + proof.tx + '/' + pos, 'script');
    const asset = { id: 'sol:' + nativeMint, symbol: 'wSOL', decimals: 9 };
    // A transaction-wide delta can bind a single sync/close only if no other instruction moves these tokens.
    const touched = instructions.filter(
      (other) =>
        other !== entry &&
        other.ix.programId === tokenProgram &&
        (other.ix.accounts?.includes(account) ||
          Object.values(other.ix.parsed?.info ?? {}).includes(account)),
    );
    if (touched.length) continue;
    let native: Relation, amount: string;
    if (into) {
      if (!after || after.owner !== before.owner || !/^\d+$/.test(after.uiTokenAmount?.amount))
        continue;
      amount = String(BigInt(after.uiTokenAmount.amount) - start);
      const deposits = d.events.filter(
        (e) => e.kind === 'transfer' && e.asset?.id === 'sol:native' && e.to.value === account,
      );
      if (
        deposits.length !== 1 ||
        deposits[0].amount !== amount ||
        deposits[0].from.value !== owner.value ||
        (deposits[0].proof.raw as Data).programId !== '11111111111111111111111111111111' ||
        instructions.indexOf(entry) <=
          instructions.findIndex((x) => x.pos === deposits[0].proof.position)
      )
        continue;
      native = deposits[0];
    } else {
      const dest = info.destination,
        pre = lamports(account, 'pre'),
        post = lamports(account, 'post'),
        destPre = lamports(dest, 'pre'),
        destPost = lamports(dest, 'post');
      if (
        !dest ||
        dest === account ||
        after ||
        ![pre, post, destPre, destPost].every((n) => /^\d+$/.test(String(n))) ||
        BigInt(post) !== 0n ||
        BigInt(pre) < start
      )
        continue;
      if (
        d.events.some(
          (e) =>
            e.kind === 'transfer' &&
            (e.from.value === dest ||
              e.to.value === dest ||
              e.from.value === account ||
              e.to.value === account),
        )
      )
        continue;
      const fee = keys[0] === dest ? BigInt(t.meta.fee ?? 0) : 0n;
      if (BigInt(destPost) - BigInt(destPre) + fee !== BigInt(pre)) continue;
      amount = String(start);
      native = relation(
        {
          ...proof,
          position: pos + '/principal',
          raw: { instruction: ix, rentRefund: String(BigInt(pre) - start) },
        },
        vertex('sol', account),
        vertex('sol', dest),
        'transfer',
        { id: 'sol:native', symbol: 'SOL', decimals: 9 },
        amount,
      );
    }
    if (!/^\d+$/.test(amount) || BigInt(amount) === 0n) continue;
    const wrapped = relation(
      proof,
      into ? issue : owner,
      into ? owner : issue,
      'transfer',
      asset,
      amount,
    );
    d.events.push(wrapped);
    if (!into) d.events.push(native);
    document(d, 'wSOL', account, proof, into ? native : wrapped, into ? wrapped : native, true);
  }
}

import { outpoint, createdOutput } from '../../../packages/core/outpoint.ts';
import { hasBlockPosition } from '../../../packages/core/evidence-order.ts';
import { assetPrecision, precisionKey } from '../../../packages/core/money.ts';
import { receiptFee } from './fee.ts';
import {
  vertex,
  type Asset,
  type Evidence,
  type Relation,
  type Vertex,
} from '../../../packages/core/model.ts';
import { evidenceOrder } from '../chronology.ts';
import type { Decoded } from '../adapters/base.ts';
import { usdc } from '../adapters/protocols.ts';
import { bridgeCorridors, bridgeOrigin } from './protocols.ts';
import {
  creditedAmount,
  type Coverage,
  type Scenario,
  type ScenarioStep,
  type TraceDirection,
  type SwapEvidence,
} from '../../../packages/core/simulation.ts';

export type Stamp = Pick<
  Evidence,
  'chain' | 'tx' | 'height' | 'index' | 'position' | 'time' | 'blockHash'
>;
export interface Move {
  id: string;
  from: Vertex;
  to: Vertex;
  asset: Asset;
  amount: string;
  gross?: string;
  debit: string;
  credit: string;
  at: Stamp;
  kind: 'transfer' | 'bridge' | 'fee';
  proofIds: string[];
  pending?: boolean;
  boundary?: string;
  after?: string;
  spentBy?: string;
  uncertainPrecision?: boolean;
  backward?: boolean;
  originBoundary?: string;
  missingTokenSource?: boolean;
  missingTokenDestination?: boolean;
  bridgeNet?: string;
  receivedBy?: Vertex;
  conversion?: { evidence: SwapEvidence; next: Relation };
  originConversion?: Move['conversion'];
  charges?: ScenarioStep['charges'];
}
const clock = ({ chain, tx, height, index, position, time, blockHash }: Evidence): Stamp => ({
  chain,
  tx,
  height,
  index,
  position,
  time,
  blockHash,
});
export const txKey = (s: Pick<Stamp, 'chain' | 'tx'>) => s.chain + '/' + s.tx;
export const walletKey = (asset: Asset, id: string) => JSON.stringify([asset.id, id]);
export function followsMove(a: Move, b: Move) {
  if (a.id === b.id || a.credit !== b.debit) return false;
  if (a.backward) return causes(b, a);
  return causes(a, b);
}
function causes(a: Move, b: Move) {
  if (a.at.chain === b.at.chain && a.at.height === b.at.height && a.at.blockHash !== b.at.blockHash)
    return false;
  if (a.at.chain === b.at.chain && a.at.height > b.at.height) return false;
  if (b.after === a.id || a.spentBy === b.id) return true;
  if (a.at.chain !== b.at.chain) return false;
  if (a.at.tx === b.at.tx && (a.at.blockHash !== b.at.blockHash || b.kind === 'fee'))
    return b.kind === 'fee' && a.at.blockHash === b.at.blockHash && a.to.type === 'transaction';
  return evidenceOrder(a.at, b.at) < 0;
}
export function transfer(e: Relation): Move | undefined {
  if (
    e.kind !== 'transfer' || !hasBlockPosition(e.proof) ||
    !e.asset ||
    e.asset.tokenId !== undefined ||
    !e.amount ||
    !/^\d+$/.test(e.amount) ||
    BigInt(e.amount) === 0n
  )
    return;
  const p = e.proof,
    raw = p.raw as Record<string, any> | null;
  const amount = creditedAmount(e);
  if (!amount || !/^\d+$/.test(amount) || BigInt(amount) <= 0n || BigInt(amount) > BigInt(e.amount))
    return;
  let debit = walletKey(e.asset, e.from.id),
    credit = walletKey(e.asset, e.to.id);
  let missingTokenSource: boolean | undefined, missingTokenDestination: boolean | undefined;
  if (p.chain === 'btc') {
    if (p.position.startsWith('vin/')) {
      const key = outpoint(raw?.txid, raw?.vout);
      if (!key) return;
      debit = key;
    } else if (p.position.startsWith('vout/')) {
      const key = createdOutput(p);
      if (!key) return;
      credit = key;
    } else return;
  }
  if (p.chain === 'sol' && e.asset.id !== 'sol:native') {
    const info = raw?.parsed?.info;
    if (!e.from.value.startsWith('émission/')) {
      const source = info?.source || info?.account;
      if (source) debit = walletKey(e.asset, source);
      else missingTokenSource = true;
    }
    if (!e.to.value.startsWith('émission/')) {
      const destination = info?.destination || info?.account;
      if (destination) credit = walletKey(e.asset, destination);
      else missingTokenDestination = true;
    }
  }
  if (debit === credit) return;
  return {
    id: e.id,
    from: e.from,
    to: e.to,
    asset: e.asset,
    amount,
    gross: amount !== e.amount ? e.amount : undefined,
    debit,
    credit,
    at: clock(p),
    kind: 'transfer',
    proofIds: [e.id],
    pending: e.to.type === 'transaction',
    missingTokenSource,
    missingTokenDestination,
    originBoundary: e.from.value.startsWith('émission/')
      ? 'Émission sans débit d’origine apparié.'
      : missingTokenSource
        ? 'Compte de jetons SPL débité à documenter dans le reçu.'
        : undefined,
    boundary: e.to.value.startsWith('émission/')
      ? 'Destruction de jetons sans réception appariée.'
      : undefined,
  };
}
export class MovementIndex {
  moves = new Map<string, Move>();
  outgoing = new Map<string, Move[]>();
  incoming = new Map<string, Move[]>();
  private assetsById = new Map<string, Asset>();
  charges = new Map<string, NonNullable<ScenarioStep['charges']>>();
  bridges: Relation[] = [];
  bridgeTx = new Set<string>();
  bridgeReceipts = new Map<string, Decoded>();
  issuesByNode = new Map<string, Set<string>>();
  observations: {
    key: string;
    at: Stamp;
    phase: 'before' | 'after';
    amount: string;
    asset: Asset;
  }[] = [];
  complete = false;
  boundaries = new Map<string, string>();
  constructor(events: Relation[] = [], receipts = new Map<string, Decoded>(), coverage?: Coverage) {
    if (coverage) {
      for (const b of coverage.boundaries ?? []) this.boundaries.set(b.node, b.reason);
      const o = coverage.options;
      this.complete =
        !coverage.automatic &&
        !coverage.capture &&
        coverage.status === 'complete' &&
        !coverage.pending &&
        !coverage.gaps &&
        o.direction !== 'in' &&
        o.kinds.includes('transfer') &&
        !o.assets.length &&
        !Object.keys(o.minAmounts).length &&
        !o.stops.length &&
        o.after === null &&
        o.before === null &&
        o.maxDepth === null &&
        o.maxEvents === null &&
        o.maxNodes === null &&
        o.maxSeconds === null;
    }
    for (const e of events) this.add(e);
    for (const [key, d] of receipts) this.receipt(key, d);
    if (events.length || receipts.size) this.finish();
  }
  issue(node: string, message: string) {
    if (!this.issuesByNode.has(node)) this.issuesByNode.set(node, new Set());
    this.issuesByNode.get(node)!.add(message);
  }
  add(e: Relation) {
    if (!hasBlockPosition(e.proof) || (e.counterpart && !hasBlockPosition(e.counterpart))) {
      const gap = 'Ordre non vérifié dans le bloc Solana finalisé.';
      this.issue(e.from.id, gap);
      this.issue(e.to.id, gap);
      return;
    }
    if (e.asset) this.assetsById.set(e.asset.id, e.asset);
    if (e.kind === 'bridge') {
      this.bridges.push(e);
      this.bridgeTx.add(txKey(e.proof));
      if (e.counterpart) this.bridgeTx.add(txKey(e.counterpart));
    } else {
      const m = transfer(e);
      if (m) {
        this.moves.set(m.id, m);
        if (e.credited && BigInt(e.amount!) > BigInt(e.credited)) {
          const id = 'token-fee/' + e.id;
          this.moves.set(id, {
            ...m,
            id,
            gross: undefined,
            kind: 'fee',
            credit: id,
            to: vertex(m.at.chain, 'frais/' + e.id, 'script'),
            amount: String(BigInt(e.amount!) - BigInt(e.credited)),
            proofIds: [e.id],
          });
        }
      } else if (
        e.asset &&
        e.asset.tokenId === undefined &&
        e.amount &&
        /^\d+$/.test(e.amount) &&
        BigInt(e.amount) > 0n
      ) {
        this.issue(e.from.id, 'Crédit net ou compte débité insuffisamment documenté.');
        this.issue(e.to.id, 'Crédit net ou compte débité insuffisamment documenté.');
      }
    }
  }
  receipt(key: string, d: Decoded) {
    if (!hasBlockPosition(d.proof)) return;
    for (const e of d.events)
      if (e.asset && !this.assetsById.has(e.asset.id)) this.assetsById.set(e.asset.id, e.asset);
    for (const v of d.balances ?? []) {
      const asset = this.assetsById.get(v.asset);
      if (asset && /^\d+$/.test(v.amount))
        this.observations.push({
          key: walletKey(asset, v.account),
          at: clock(d.proof),
          phase: v.phase,
          amount: v.amount,
          asset,
        });
    }
    const called = new Set(
      d.events.filter((e) => e.kind === 'call' && e.to.type === 'contract').map((e) => e.to.id),
    );
    if (called.size) {
      const byContract = new Map<string, { inputs: Relation[]; outputs: Relation[] }>();
      for (const e of d.events) {
        if (e.kind !== 'transfer' || !e.asset || e.asset.tokenId !== undefined) continue;
        for (const [party, side] of [
          [e.from.id, 'outputs'],
          [e.to.id, 'inputs'],
        ] as const) {
          if (!called.has(party)) continue;
          const group = byContract.get(party) ?? { inputs: [], outputs: [] };
          group[side].push(e);
          byContract.set(party, group);
        }
      }
      const reason =
        'Le contrat échange plusieurs actifs. La contrepartie de ce mouvement reste à documenter.';
      for (const group of byContract.values()) {
        const inputAssets = new Set(group.inputs.map((e) => e.asset!.id)),
          outputAssets = new Set(group.outputs.map((e) => e.asset!.id));
        for (const [events, assets, field] of [
          [group.inputs, outputAssets, 'boundary'],
          [group.outputs, inputAssets, 'originBoundary'],
        ] as const) {
          for (const e of events)
            if (assets.size > 1 || (assets.size === 1 && !assets.has(e.asset!.id))) {
              const m = this.moves.get(e.id);
              if (m) m[field] = reason;
            }
        }
      }
    }
    for (const limit of d.conversionLimits ?? []) {
      const m = this.moves.get(limit.event);
      if (m) {
        if (limit.side === 'output') m.originBoundary = limit.reason;
        else m.boundary = limit.reason;
      }
    }
    if (d.conversions?.length) {
      const legs = new Map(d.events.map((e) => [e.id, e]));
      const seen = new Set<string>(),
        ambiguous = new Set<string>();
      for (const c of d.conversions)
        for (const key of ['in/' + c.input, 'out/' + c.output]) {
          if (seen.has(key)) ambiguous.add(key);
          seen.add(key);
        }
      for (const c of d.conversions) {
        const input = legs.get(c.input),
          output = legs.get(c.output);
        if (
          !input ||
          !output ||
          input.asset?.id === output.asset?.id ||
          ![input.proof, output.proof, c.proof].every(
            (p) =>
              p.chain === d.proof.chain &&
              p.tx === d.proof.tx &&
              p.height === d.proof.height &&
              p.blockHash === d.proof.blockHash,
          )
        )
          continue;
        const a = this.moves.get(c.input),
          b = this.moves.get(c.output);
        if (!a || !b || ambiguous.has('in/' + a.id) || ambiguous.has('out/' + b.id)) continue;
        a.conversion = { evidence: c, next: output };
        a.boundary = undefined;
        b.originConversion = { evidence: c, next: input };
        b.originBoundary = undefined;
        // A pool is a counterparty. Other customers' same-asset flows cannot spend this lot.
        a.credit = 'conversion/input/' + a.id;
        b.debit = 'conversion/output/' + b.id;
      }
    }
    if (this.bridgeTx.has(key)) this.bridgeReceipts.set(key, d);
    const m = receiptFee(d);
    if (m) this.moves.set(m.id, m);
  }
  finish() {
    // Decimal metadata can improve as a case ages. All receipts for one asset count
    // the same raw units, including older receipts with an unknown display precision.
    const assets = new Map<string, Asset>(),
      conflicts = new Set<string>();
    for (const m of this.moves.values()) {
      const a = m.asset,
        known = assets.get(a.id);
      assets.set(a.id, assetPrecision(known ?? a, a, conflicts));
    }
    for (const [id, a] of assets) {
      if (
        !conflicts.has(precisionKey(a)) &&
        a.decimals === null &&
        (id === 'eth:' + usdc.eth || id === 'sol:' + usdc.sol)
      )
        assets.set(id, { ...a, decimals: 6, symbol: 'USDC' });
    }
    for (const m of this.moves.values()) {
      m.asset = assets.get(m.asset.id)!;
      if (conflicts.has(precisionKey(m.asset))) {
        m.uncertainPrecision = true;
        this.issue(
          m.to.id,
          'Précisions contradictoires pour cet actif. Les quantités sont exprimées en unités brutes.',
        );
      }
    }
    for (const obs of this.observations) obs.asset = assets.get(obs.asset.id) ?? obs.asset;
    const txs = new Map<string, Move[]>();
    for (const m of this.moves.values()) {
      if (m.kind === 'transfer' && bridgeOrigin(m))
        m.originBoundary =
          'Débit du pont ou correspondance avec la réception insuffisamment documentés.';
      const key = txKey(m.at);
      if (this.bridgeTx.has(key) && m.kind === 'transfer') {
        if (!txs.has(key)) txs.set(key, []);
        txs.get(key)!.push(m);
      }
    }
    for (const m of bridgeCorridors(this.bridges, txs, this.bridgeReceipts))
      this.moves.set(m.id, m);
    this.bridges = [];
    this.bridgeReceipts.clear();
    this.bridgeTx.clear();
    const spent = new Map<string, string>();
    for (const m of this.moves.values()) {
      if (this.boundaries.has(m.from.id)) {
        m.originBoundary = this.boundaries.get(m.from.id);
        m.originConversion = undefined;
      }
      if (this.boundaries.has(m.to.id)) {
        m.boundary = this.boundaries.get(m.to.id);
        m.conversion = undefined;
      }
      if (m.kind !== 'fee' && m.missingTokenDestination) {
        this.issue(m.to.id, 'Compte de jetons SPL crédité absent du reçu.');
      } else if (m.kind !== 'fee') {
        const group = this.incoming.get(m.credit);
        if (group) group.push(m);
        else this.incoming.set(m.credit, [m]);
      } else {
        const key = m.id.startsWith('token-fee/')
          ? m.proofIds[0]
          : m.id.startsWith('bridge-fee/')
            ? 'bridge/' + m.after
            : txKey(m.at);
        const charge = { asset: m.asset, amount: m.amount, proofs: m.proofIds };
        const charges = this.charges.get(key);
        if (charges) charges.push(charge);
        else this.charges.set(key, [charge]);
      }
      if (!this.outgoing.has(m.debit)) this.outgoing.set(m.debit, []);
      this.outgoing.get(m.debit)!.push(m);
      if (m.at.chain === 'btc' && m.at.position.startsWith('vin/')) spent.set(m.debit, m.id);
    }
    for (const m of this.moves.values()) m.spentBy = spent.get(m.credit);
    for (const group of this.outgoing.values()) group.sort(localOrder);
  }
  prepare(seedId: string, direction: TraceDirection = 'forward') {
    const seed = this.moves.get(seedId);
    if (!seed) throw Error('Crédit de départ indisponible dans cette version.');
    if (direction === 'backward') return this.prepareBackward(seed);
    const found = new Map<string, Move>([[seed.id, seed]]),
      queue = [seed],
      issues = new Set<string>();
    // An earlier comparable receipt dominates a later receipt for reachability only.
    // Funding constraints are checked again for every concrete support by the solver.
    const visited = new Map<string, Move[]>();
    let seedHistoryComplete = this.complete && !this.issuesByNode.has(seed.to.id);
    for (let i = 0; i < queue.length; i++) {
      const m = queue[i];
      for (const msg of this.issuesByNode.get(m.to.id) ?? []) issues.add(msg);
      if (m.boundary) {
        issues.add(m.boundary);
        continue;
      }
      const prior = visited.get(m.credit) || [];
      if (prior.some((v) => v.at.chain === m.at.chain && evidenceOrder(v.at, m.at) < 0)) continue;
      visited.set(m.credit, [...prior.filter((v) => evidenceOrder(m.at, v.at) >= 0), m]);
      for (const n of this.outgoing.get(m.credit) || []) {
        if (found.has(n.id) || (n.kind === 'fee' && txKey(n.at) === txKey(seed.at))) continue;
        if (followsMove(m, n)) {
          found.set(n.id, n);
          queue.push(n);
        } else if (
          m.at.chain === n.at.chain &&
          m.at.height === n.at.height &&
          !evidenceOrder(m.at, n.at)
        ) {
          issues.add('Ordre de certains mouvements du même bloc indéterminé.');
          if (m.credit === seed.credit) seedHistoryComplete = false;
        }
      }
    }
    const list = causalSort([...found.values()].filter((m) => m.id !== seed.id));
    const precision = Math.max(
      seed.asset.decimals ?? 0,
      ...[...new Set(list.map((m) => m.asset.decimals ?? 0))],
    );
    const keys = new Set([seed.credit, ...list.map((m) => m.credit)]);
    const grouped = new Map<string, { m: Move; i: number }[]>();
    for (const [i, m] of [[-1, seed] as const, ...list.entries()]) {
      if (!grouped.has(m.at.chain)) grouped.set(m.at.chain, []);
      grouped.get(m.at.chain)!.push({ m, i });
    }
    const observations: { key: string; cut: number; amount: string; chain: string }[] = [];
    for (const o of this.observations) {
      const chain = grouped.get(o.at.chain);
      if (!keys.has(o.key) || !chain) continue;
      // Enforce only witnessed transaction boundaries. Comparable neighbouring blocks
      // are sufficient when an intra-block transaction index is unavailable.
      const compare = (m: Move) =>
        m.at.height - o.at.height ||
        (m.at.tx === o.at.tx
          ? 0
          : m.at.index !== null && o.at.index !== null
            ? m.at.index - o.at.index
            : NaN);
      let lo = 0,
        hi = chain.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2),
          n = compare(chain[mid].m);
        if (n < 0 || (n === 0 && o.phase === 'after')) lo = mid + 1;
        else hi = mid;
      }
      if (o.phase === 'before' && (lo >= chain.length || chain[lo].m.at.tx !== o.at.tx)) continue;
      if (o.phase === 'after' && (!lo || chain[lo - 1].m.at.tx !== o.at.tx)) continue;
      const cut = o.phase === 'after' ? chain[lo - 1].i : chain[lo].i - 0.5;
      observations.push({
        key: o.key,
        chain: o.at.chain,
        cut,
        amount: String(BigInt(o.amount) * 10n ** BigInt(precision - (o.asset.decimals ?? 0))),
      });
    }
    if (list.some((m) => m.at.chain !== seed.at.chain))
      issues.add(
        'Seul un passage de pont ordonne deux réseaux. Les mouvements indépendants peuvent se présenter dans plusieurs ordres.',
      );
    return {
      observations,
      seed,
      unit: { ...seed.asset, decimals: seed.asset.decimals === null ? null : precision },
      list,
      complete: seedHistoryComplete,
      issues: [...issues].sort(),
    };
  }
  private prepareBackward(seed: Move) {
    const found = new Set([seed.id]),
      queue = [seed],
      issues = new Set<string>();
    const expanded = new Map<string, Move[]>();
    for (let i = 0; i < queue.length; i++) {
      const expense = queue[i];
      for (const issue of this.issuesByNode.get(expense.from.id) ?? []) issues.add(issue);
      if (expense.originBoundary) {
        issues.add(expense.originBoundary);
        continue;
      }
      const later = expanded.get(expense.debit) ?? [];
      if (later.some((m) => m.at.chain === expense.at.chain && evidenceOrder(expense.at, m.at) < 0))
        continue;
      expanded.set(expense.debit, [
        ...later.filter((m) => evidenceOrder(m.at, expense.at) >= 0),
        expense,
      ]);
      for (const prior of this.incoming.get(expense.debit) ?? []) {
        if (found.has(prior.id)) continue;
        if (followsMove(prior, expense)) {
          found.add(prior.id);
          queue.push(prior);
        } else if (
          expense.at.chain === prior.at.chain &&
          expense.at.height === prior.at.height &&
          !evidenceOrder(prior.at, expense.at)
        )
          issues.add('Ordre de certains crédits du même bloc indéterminé.');
      }
    }
    const project = (m: Move): Move => ({
      ...m,
      backward: true,
      conversion: m.originConversion,
      originConversion: undefined,
      debit: m.credit,
      credit: m.debit,
      from: m === seed ? (m.receivedBy ?? m.to) : m.to,
      to: m.from,
      amount: m === seed ? m.amount : (m.bridgeNet ?? m.amount),
      gross: m.gross ?? (m !== seed && m.bridgeNet ? m.amount : undefined),
      pending: m.from.type === 'transaction',
      boundary: m.originBoundary,
      charges: [
        ...(this.charges.get(txKey(m.at)) ?? []),
        ...(this.charges.get(m.id) ?? []),
        ...(m !== seed ? (this.charges.get('bridge/' + m.id) ?? []) : []),
      ],
    });
    const precision = queue.reduce(
      (n, m) => Math.max(n, m.asset.decimals ?? 0),
      seed.asset.decimals ?? 0,
    );
    const observations: Packed['observations'] = [];
    for (const o of this.observations) {
      if (!expanded.has(o.key)) continue;
      observations.push({
        key: o.key,
        chain: o.at.chain,
        cut: 0,
        at: o.at,
        phase: o.phase,
        amount: String(BigInt(o.amount) * 10n ** BigInt(precision - (o.asset.decimals ?? 0))),
      });
    }
    return {
      seed: project(seed),
      list: causalSort(queue.slice(1)).reverse().map(project),
      unit: { ...seed.asset, decimals: seed.asset.decimals === null ? null : precision },
      observations,
      complete: false,
      issues: [...issues].sort(),
    };
  }
}
function localOrder(a: Move, b: Move) {
  if (a.at.height !== b.at.height) return a.at.height - b.at.height;
  if (a.at.tx !== b.at.tx)
    return (a.at.index ?? -1) - (b.at.index ?? -1) || a.at.tx.localeCompare(b.at.tx);
  if (a.kind !== b.kind && (a.kind === 'fee' || b.kind === 'fee')) return a.kind === 'fee' ? 1 : -1;
  return evidenceOrder(a.at, b.at) || a.id.localeCompare(b.id);
}
// A spent outpoint also orders two transactions in the same block if a legacy receipt lacks the index.
function orderOutpoints(items: Move[]) {
  for (let begin = 0; begin < items.length;) {
    let end = begin + 1;
    while (end < items.length && items[end].at.height === items[begin].at.height) end++;
    if (end - begin > 1 && items.slice(begin, end).some((m) => m.at.index === null)) {
      const txs = new Map<string, Move[]>(),
        byId = new Map<string, Move>(),
        deps = new Map<string, Set<string>>();
      for (let i = begin; i < end; i++) {
        const m = items[i];
        if (!txs.has(m.at.tx)) {
          txs.set(m.at.tx, []);
          deps.set(m.at.tx, new Set());
        }
        txs.get(m.at.tx)!.push(m);
        byId.set(m.id, m);
      }
      let previous: string | undefined;
      for (const [id, rows] of txs) {
        if (rows[0].at.index !== null) {
          if (previous) deps.get(id)!.add(previous);
          previous = id;
        }
        for (const m of rows) {
          const spend = m.spentBy && byId.get(m.spentBy);
          if (spend && spend.at.tx !== id) deps.get(spend.at.tx)!.add(id);
        }
      }
      const done = new Set<string>();
      let pos = begin;
      while (done.size < txs.size) {
        const ready = [...txs.keys()].find(
          (k) => !done.has(k) && [...deps.get(k)!].every((p) => done.has(p)),
        );
        if (!ready) throw Error('Références de sorties Bitcoin contradictoires.');
        for (const m of txs.get(ready)!) items[pos++] = m;
        done.add(ready);
      }
    }
    begin = end;
  }
}
// Merge ordered chain streams, waiting at each redemption for its attested send.
function causalSort(moves: Move[]) {
  const chains = new Map<string, { items: Move[]; pos: number }>();
  for (const m of moves) {
    if (!chains.has(m.at.chain)) chains.set(m.at.chain, { items: [], pos: 0 });
    chains.get(m.at.chain)!.items.push(m);
  }
  for (const c of chains.values()) {
    c.items.sort(localOrder);
    if (c.items[0].at.chain === 'btc') orderOutpoints(c.items);
  }
  const result: Move[] = [],
    waiting = new Set(moves.map((m) => m.id));
  while (result.length < moves.length) {
    let chosen: { items: Move[]; pos: number } | undefined;
    for (const c of chains.values()) {
      const m = c.items[c.pos];
      if (
        m &&
        (!m.after || !waiting.has(m.after)) &&
        (!chosen ||
          m.at.time < chosen.items[chosen.pos].at.time ||
          (m.at.time === chosen.items[chosen.pos].at.time && m.id < chosen.items[chosen.pos].id))
      )
        chosen = c;
    }
    if (!chosen) throw Error('Chronologie contradictoire entre deux preuves de pont.');
    const next = chosen.items[chosen.pos++];
    waiting.delete(next.id);
    result.push(next);
  }
  return result;
}
export interface Packed {
  multichain: boolean;
  observations: {
    key: string;
    cut: number;
    amount: string;
    chain: string;
    at?: Stamp;
    phase?: 'before' | 'after';
  }[];
  complete: boolean;
  successors: Map<string, [number, number]>;
  indices: Uint32Array<SharedArrayBuffer>;
  seed: Move;
  unit: Asset;
  pages: SharedArrayBuffer[];
  offsets: Uint32Array<SharedArrayBuffer>;
  issues: string[];
}
export function pack(data: ReturnType<MovementIndex['prepare']>): Packed {
  const offsets = new Uint32Array(new SharedArrayBuffer(4 * data.list.length)),
    pages: SharedArrayBuffer[] = [];
  for (let i = 0; i < data.list.length; i += 256) {
    const chunks = data.list.slice(i, i + 256).map((m) => Buffer.from(JSON.stringify(m)));
    const page = new SharedArrayBuffer(chunks.reduce((n, b) => n + b.length, 0)),
      buffer = Buffer.from(page);
    let at = 0;
    chunks.forEach((chunk, j) => {
      offsets[i + j] = at;
      chunk.copy(buffer, at);
      at += chunk.length;
    });
    pages.push(page);
  }
  const grouped = new Map<string, number[]>(),
    successors = new Map<string, [number, number]>();
  for (const [i, m] of data.list.entries()) {
    if (!grouped.has(m.debit)) grouped.set(m.debit, []);
    grouped.get(m.debit)!.push(i);
  }
  const indices = new Uint32Array(new SharedArrayBuffer(data.list.length * 4));
  let cursor = 0;
  for (const [key, items] of grouped) {
    indices.set(items, cursor);
    successors.set(key, [cursor, cursor + items.length]);
    cursor += items.length;
  }
  return {
    multichain: data.list.some((m) => m.at.chain !== data.seed.at.chain),
    observations: data.observations,
    successors,
    indices,
    complete: data.complete,
    seed: data.seed,
    unit: data.unit,
    issues: data.issues,
    pages,
    offsets,
  };
}
export class Dataset {
  abort?: Int32Array;
  check() {
    if (this.abort && Atomics.load(this.abort, 0)) throw Error('Calcul suspendu.');
  }
  data: Packed;
  rows = new Map<number, Move>();
  ids = new Map<string, number>();
  balancesByKey = new Map<string, Packed['observations']>();
  constructor(data: Packed) {
    this.data = data;
    for (const balance of data.observations) {
      const entries = this.balancesByKey.get(balance.key);
      if (entries) entries.push(balance);
      else this.balancesByKey.set(balance.key, [balance]);
    }
  }
  get length() {
    return this.data.offsets.length;
  }
  get(i: number) {
    if (i === -1) return this.data.seed;
    if (!Number.isSafeInteger(i) || i < 0 || i >= this.length)
      throw Error('Mouvement absent de la version archivée.');
    let m = this.rows.get(i);
    if (!m) {
      const o = this.data.offsets;
      const page = this.data.pages[Math.floor(i / 256)],
        end = i + 1 === this.length || (i + 1) % 256 === 0 ? page.byteLength : o[i + 1];
      m = JSON.parse(Buffer.from(page, o[i], end - o[i]).toString()) as Move;
      if (this.rows.size >= 4096) this.rows.delete(this.rows.keys().next().value!);
      this.rows.set(i, m);
      this.ids.set(m.id, i);
    }
    return m;
  }
  next(sources: Move[], start: number) {
    let best = this.length;
    const positions = this.data.indices;
    for (const m of sources) {
      if (m.boundary) continue;
      const span = this.data.successors.get(m.credit);
      if (!span) continue;
      let lo = span[0],
        hi = span[1];
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (positions[mid] < start) lo = mid + 1;
        else hi = mid;
      }
      while (lo < span[1] && positions[lo] < best) {
        const pos = positions[lo++];
        if (followsMove(m, this.get(pos))) {
          best = pos;
          break;
        }
      }
    }
    return best;
  }
  locate(id: string) {
    if (id === this.data.seed.id) return -1;
    if (!this.ids.has(id))
      for (let i = 0; i < this.length; i++) {
        if (this.get(i).id === id) return i;
      }
    return this.ids.get(id) ?? -2;
  }
  scale(m: Move) {
    return 10n ** BigInt((this.data.unit.decimals ?? 0) - (m.asset.decimals ?? 0));
  }
}
export interface Parameters {
  principal?: string;
  direction?: TraceDirection;
  recursive?: boolean;
  target?: { node: string; amount: string };
  prefix?: Scenario;
}

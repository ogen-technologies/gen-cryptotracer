import { createHash } from 'node:crypto';
import type {
  Reading,
  Scenario,
  ScenarioStep,
  Holding,
} from '../../../packages/core/simulation.ts';
import { Dataset, followsMove, type Move, type Parameters, type Stamp } from './index.ts';
import { creditedAmount } from '../../../packages/core/money.ts';
import { Network, witness } from './circulation.ts';
import { previewFunding, type FundingPreview } from './funding-preview.ts';

export interface Branch {
  at: number;
  picks: number[];
  cursors?: Record<string, number>;
}
export interface Task {
  reading: Reading;
  stack: Branch[];
  preview?: number;
  fundingPreview?: FundingPreview;
}
export interface Batch {
  tasks: Task[];
  results: Scenario[];
  examined: number;
}
type Lot = {
  m: Move;
  initial: boolean;
  port: number;
  rem: number;
  end: number;
  size: bigint;
  history: [number, number][];
};
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function step(m: Move, quantity: bigint): ScenarioStep {
  return {
    event: m.id,
    at: m.at,
    proofs: m.proofIds,
    from: m.backward ? m.to : m.from,
    to: m.backward ? m.from : m.to,
    charges: m.charges?.length ? m.charges : undefined,
    observed: m.gross ?? m.amount,
    net: m.gross ? m.amount : undefined,
    attributed: String(quantity),
    asset: m.asset,
    kind: m.kind,
  };
}
// Transaction balances are measured around the whole receipt, including unrelated spends.
function atBalance(at: Stamp, boundary: Stamp) {
  if (at.chain !== boundary.chain) return NaN;
  if (at.height !== boundary.height) return at.height - boundary.height;
  if (at.blockHash !== boundary.blockHash) return NaN;
  if (at.tx === boundary.tx) return 0;
  return at.index !== null && boundary.index !== null ? at.index - boundary.index : NaN;
}
function origins(d: Dataset, p: Parameters) {
  if (p.prefix)
    return p.prefix.frontier.map((x) => ({ m: d.get(d.locate(x.move)), size: BigInt(x.amount) }));
  const m = d.data.seed;
  return [{ m, size: BigInt(p.principal ?? m.amount) * d.scale(m) }];
}
function model(
  d: Dataset,
  p: Parameters,
  reading: Reading,
  picks: number[],
  end: number,
  full: boolean,
  target: boolean,
) {
  const net = new Network(() => d.check()),
    source = net.node(),
    sink = net.node(),
    lots: Lot[] = [];
  const initial = origins(d, p),
    budget = initial.reduce((n, x) => n + x.size, 0n);
  const open: number[][] = [],
    steps: { m: Move; edge: number; inputs: { event: string; edge: number }[] }[] = [];
  const byKey = new Map<string, Lot[]>();
  const crossings = new Map<string, { early: Stamp; late: Stamp; edge: number }[]>();
  function addLot(lot: Lot) {
    lots.push(lot);
    const siblings = byKey.get(lot.m.credit);
    if (siblings) siblings.push(lot);
    else byKey.set(lot.m.credit, [lot]);
  }
  for (const { m, size } of initial) {
    const port = net.node(),
      rem = net.edge(source, port, size, size);
    addLot({
      m,
      initial: true,
      port,
      rem,
      end: -1,
      size,
      history: [
        [
          p.prefix?.chainCuts?.[m.at.chain] ?? (d.data.multichain ? -1 : (p.prefix?.cut ?? -1)),
          rem,
        ],
      ],
    });
  }
  const cuts = { ...p.prefix?.chainCuts };
  for (const i of picks) cuts[d.get(i).at.chain] = i;
  const horizon = (chain: string) =>
    d.data.multichain && end < d.length ? (cuts[chain] ?? -1) : end;
  const seedLot = (l: Lot) => l.initial && !(p.recursive && p.prefix);
  const investigating = new Set<string>();
  const pending = (l: Lot) =>
    (seedLot(l) && !l.m.conversion) ||
    l.m.pending ||
    !!l.m.boundary ||
    (!full && investigating.has(l.m.id));
  for (const [j, i] of picks.entries()) {
    d.check();
    const m = d.get(i),
      pay = net.node(),
      port = net.node(),
      q = d.scale(m),
      capacity = BigInt(m.amount) * q;
    if (reading === 'whole' && capacity > budget) return;
    const amount = net.edge(
      pay,
      port,
      reading === 'whole' ? capacity : q,
      capacity < budget ? capacity : budget,
      q,
    );
    let fundable = false;
    const inputs: { event: string; edge: number }[] = [];
    for (const l of byKey.get(m.debit) ?? []) {
      if (l.m.boundary || !followsMove(l.m, m)) continue;
      const keep = net.node();
      const edge = net.edge(l.port, pay, 0n, l.size, d.scale(l.m));
      // Once a support opens an earlier account, its unfunded remainder has unknown provenance.
      if (m.backward) investigating.add(l.m.id);
      if (m.backward && d.balancesByKey.has(m.debit)) {
        const crossing = { early: m.at, late: l.m.at, edge };
        const list = crossings.get(m.debit);
        if (list) list.push(crossing);
        else crossings.set(m.debit, [crossing]);
      }
      if (p.recursive) inputs.push({ event: l.m.id, edge });
      l.rem = net.edge(l.port, keep, 0n, l.size, d.scale(l.m));
      l.port = keep;
      l.history.push([i, l.rem]);
      fundable = true;
    }
    if (!fundable) return;
    addLot({
      m,
      initial: false,
      port,
      rem: amount,
      end: -1,
      size: capacity < budget ? capacity : budget,
      history: [[i, amount]],
    });
    steps.push({ m, edge: amount, inputs });
    if (!p.recursive && (j < picks.length - 1 || !full))
      open.push(lots.filter(pending).map((l) => l.rem));
  }
  // A recursive support can spend newly funded lots after a complete intermediate split.
  // Only an emitted incomplete result requires a positive outstanding lot at the final cut.
  if (p.recursive && !full && target) open.push(lots.filter(pending).map((l) => l.rem));
  const nodes = new Map<string, { vertex: Move['to']; port: number; edge: number }>();
  for (const l of lots) {
    let port = sink,
      cap = l.size;
    if (
      !l.m.backward &&
      l.m.spentBy &&
      d.locate(l.m.spentBy) >= 0 &&
      d.locate(l.m.spentBy) <= horizon(l.m.at.chain)
    )
      cap = 0n;
    if (pending(l)) {
      if (full) cap = 0n;
    } else if (l.m.kind !== 'fee') {
      const id = l.m.to.id;
      if (!nodes.has(id)) nodes.set(id, { vertex: l.m.to, port: net.node(), edge: -1 });
      port = nodes.get(id)!.port;
    }
    l.end = net.edge(l.port, port, 0n, cap, d.scale(l.m));
  }
  if (full && !nodes.size && !steps.some(({ m }) => m.kind === 'fee')) return;
  if (target && p.target && !nodes.has(p.target.node) && BigInt(p.target.amount) > 0n) return;
  const rankAmount = d.data.seed.backward || p.principal !== undefined;
  const resolved = rankAmount ? net.node() : sink;
  const explained = rankAmount ? net.edge(resolved, sink, 0n, budget) : undefined;
  for (const [id, n] of nodes) {
    const fixed =
      target && p.target?.node === id ? BigInt(p.target.amount) * d.scale(d.data.seed) : undefined;
    n.edge = net.edge(n.port, resolved, fixed ?? 0n, fixed ?? budget);
  }
  net.edge(sink, source, budget, budget);
  const ceilings: { edges: number[]; max: bigint }[] = [];
  for (const [key, relatedLots] of byKey) {
    for (const obs of d.balancesByKey.get(key) ?? []) {
      if (obs.at) {
        if (BigInt(obs.amount) >= budget) continue;
        const edges = (crossings.get(key) ?? [])
          .filter(({ early, late }) => {
            const a = atBalance(early, obs.at!),
              b = atBalance(late, obs.at!);
            return obs.phase === 'before' ? a < 0 && b >= 0 : a <= 0 && b > 0;
          })
          .map((x) => x.edge);
        if (edges.length) ceilings.push({ edges, max: BigInt(obs.amount) });
        continue;
      }
      if (
        obs.cut > horizon(obs.chain) ||
        obs.cut <
          (p.prefix?.chainCuts?.[obs.chain] ?? (d.data.multichain ? -1 : (p.prefix?.cut ?? -1))) ||
        BigInt(obs.amount) >= budget
      )
        continue;
      const edges = relatedLots.flatMap((l) => {
        const last = l.history.findLast((x) => x[0] <= obs.cut);
        return last ? [last[1]] : [];
      });
      if (edges.length) ceilings.push({ edges, max: BigInt(obs.amount) });
    }
  }
  function result(f: bigint[]): Scenario {
    const prefix = p.prefix,
      history = prefix
        ? [...prefix.steps]
        : [step(d.data.seed, BigInt(p.principal ?? d.data.seed.amount))];
    if (p.recursive && !prefix) history[0].depth = 0;
    const depths = new Map(history.map((s) => [s.event, s.depth ?? 0]));
    for (const x of steps) {
      const s = step(x.m, f[x.edge] / d.scale(x.m));
      if (p.recursive) {
        s.funding = x.inputs
          .filter((i) => f[i.edge] > 0n)
          .map((i) => ({ event: i.event, amount: String(f[i.edge]) }));
        s.depth = s.funding.reduce(
          (max, source) => Math.max(max, 1 + (depths.get(source.event) ?? 0)),
          0,
        );
        depths.set(s.event, s.depth);
      }
      history.push(s);
    }
    const backward = !!d.data.seed.backward;
    if (backward) {
      const byId = new Map(history.map((s) => [s.event, s]));
      const links = history.map((s) => s.funding ?? []);
      for (const s of history) s.funding = [];
      history.forEach((s, i) => {
        for (const link of links[i])
          byId.get(link.event)!.funding!.push({ event: s.event, amount: link.amount });
      });
    }
    const ends: Holding[] = [],
      frontier: Scenario['frontier'] = [];
    const conversions: NonNullable<Scenario['conversions']> = [];
    const openOrigins: NonNullable<Scenario['openOrigins']> = [];
    let fees = BigInt(prefix?.fees ?? 0),
      unresolved = BigInt(prefix?.unresolved ?? 0),
      local = 0n,
      traced = 0n;
    for (const l of lots) {
      const n = f[l.end];
      if (!n) continue;
      if (l.m.conversion) {
        const { evidence, next } = l.m.conversion,
          counter = BigInt(creditedAmount(next)!),
          assigned = n / d.scale(l.m);
        const exact = evidence.oneToOne
          ? assigned
          : assigned === BigInt(l.m.amount)
            ? counter
            : undefined;
        conversions.push({
          evidence,
          next,
          min: String(exact ?? 0n),
          max: String(exact ?? counter),
        });
      }
      if (l.m.kind === 'fee') fees += n;
      else if (pending(l)) {
        openOrigins.push({
          event: l.m.id,
          node: l.m.to,
          amount: String(n),
          collectable:
            (!l.m.boundary ||
              !!(backward ? l.m.missingTokenSource : l.m.missingTokenDestination)) &&
            !l.m.to.id.startsWith('transit/'),
          reason:
            l.m.boundary ??
            (!backward
              ? 'Dépenses ultérieures à documenter.'
              : l.m.pending
                ? 'Entrées de transaction à documenter.'
                : 'Crédits antérieurs à documenter.'),
        });
        if (seedLot(l) && d.data.complete && !l.m.pending && !l.m.boundary) {
          let capacity = 0n;
          for (
            let i = d.next(
              [l.m],
              (prefix?.chainCuts?.[l.m.at.chain] ??
                (d.data.multichain ? -1 : (prefix?.cut ?? -1))) + 1,
            );
            i <= horizon(l.m.at.chain) && i < d.length;
            i = d.next([l.m], i + 1)
          )
            capacity += BigInt(d.get(i).amount) * d.scale(d.get(i));
          const retained = l.size > capacity ? l.size - capacity : 0n,
            proven = retained < n ? retained : n;
          local += proven;
          unresolved += n - proven;
        } else unresolved += n;
      } else frontier.push({ move: l.m.id, amount: String(n) });
    }
    for (const v of nodes.values())
      if (f[v.edge]) {
        ends.push({ node: v.vertex, amount: String(f[v.edge]) });
        traced += f[v.edge];
      }
    ends.sort((a, b) => a.node.id.localeCompare(b.node.id));
    const principal = prefix?.principal ?? String(budget);
    frontier.sort((a, b) => a.move.localeCompare(b.move));
    const identity = history.map((s) => [
      s.event,
      s.attributed,
      ...(s.funding ? [JSON.stringify(s.funding)] : []),
    ]);
    if (d.data.multichain) identity.sort((a, b) => a[0].localeCompare(b[0]));
    const id = hash(
      JSON.stringify([
        reading,
        ...(backward ? ['backward'] : []),
        identity,
        frontier,
        fees.toString(),
        local.toString(),
        unresolved.toString(),
      ]),
    );
    let structure: Scenario['structure'];
    if (p.recursive) {
      const branches = new Map((backward ? [] : frontier).map((lot) => [lot.move, 1]));
      let depth = 0,
        merges = 0;
      for (const s of history) {
        depth = Math.max(depth, s.depth ?? 0);
        if (s.kind === 'fee') continue;
        if ((s.funding?.length ?? 0) > 1) merges++;
        for (const source of s.funding ?? [])
          branches.set(source.event, (branches.get(source.event) ?? 0) + 1);
      }
      structure = {
        depth,
        splits: [...branches.values()].filter((count) => count > 1).length,
        merges,
      };
    }
    return {
      id,
      direction: backward ? 'backward' : undefined,
      openOrigins:
        (backward || p.principal !== undefined) && openOrigins.length ? openOrigins : undefined,
      conversions: conversions.length ? conversions : undefined,
      reading,
      total: full,
      unit: d.data.unit,
      principal,
      traced: String(traced),
      fees: String(fees),
      local: String(local),
      unresolved: String(unresolved),
      ends,
      steps: history,
      frontier,
      chainCuts: cuts,
      structure,
      cut: picks.at(-1) ?? prefix?.cut ?? -1,
    };
  }
  return { net, open, ceilings, nodes, explained, result };
}
function evaluate(
  d: Dataset,
  p: Parameters,
  reading: Reading,
  picks: number[],
  end: number,
  full: boolean,
  emit: boolean,
) {
  const m = model(d, p, reading, picks, end, full, emit);
  if (!m) return;
  const f = witness(m.net, m.open, m.ceilings);
  if (!f) return;
  if (!emit) return [];
  const out = [m.result(f)];
  if (reading === 'partial' && !full && m.explained !== undefined && m.nodes.size) {
    const best = witness(m.net, m.open, m.ceilings, { edge: m.explained, max: true });
    if (best && best[m.explained] > f[m.explained]) out.push(m.result(best));
  }
  if (reading === 'partial')
    for (const n of m.nodes.values())
      for (const max of [false, true]) {
        const a = m.net.arcs[n.edge];
        if (f[n.edge] === (max ? a.high : a.low)) continue;
        const optimum = witness(m.net, m.open, m.ceilings, { edge: n.edge, max });
        if (optimum && optimum[n.edge] !== f[n.edge]) out.push(m.result(optimum));
      }
  return out;
}
export function initialTask(reading: Reading, prefix?: Scenario): Task {
  return {
    reading,
    stack: [
      {
        at: prefix?.chainCuts ? 0 : (prefix?.cut ?? -1) + 1,
        picks: [],
        cursors: prefix?.chainCuts,
      },
    ],
  };
}
export function search(
  d: Dataset,
  p: Parameters,
  task: Task,
  milliseconds = 55,
  states = 96,
): Batch {
  const until = performance.now() + milliseconds,
    stack = task.stack.slice(),
    results = new Map<string, Scenario>();
  const reading = task.reading,
    initial = origins(d, p);
  const principal = initial.reduce((sum, lot) => sum + lot.size, 0n);
  const save = (items: Scenario[] | undefined) => items?.forEach((r) => results.set(r.id, r));
  let examined = 0;
  if (task.fundingPreview) {
    const batch = previewFunding(d, reading, task.fundingPreview, principal, until, states, (picks) =>
      evaluate(d, p, reading, picks, d.length, true, true) ??
      evaluate(d, p, reading, picks, d.length, false, true) ?? [],
    );
    return {
      examined: batch.examined,
      results: batch.results,
      tasks: batch.next ? [{ reading, stack: [], fundingPreview: batch.next }] : [],
    };
  }
  if (task.preview !== undefined) {
    const sources = initial.map((l) => l.m);
    let i = d.next(sources, task.preview);
    while (i < d.length && examined < states && (!examined || performance.now() < until)) {
      const m = d.get(i),
        capacity = BigInt(m.amount) * d.scale(m);
      if (
        i > (p.prefix?.chainCuts?.[m.at.chain] ?? -1) &&
        !m.pending &&
        !m.boundary &&
        m.kind !== 'fee' &&
        (reading === 'whole' ? capacity === principal : capacity >= principal)
      )
        save(evaluate(d, p, reading, [i], p.recursive ? d.length : i, true, true));
      examined++;
      i = d.next(sources, i + 1);
    }
    return {
      tasks: i < d.length ? [{ reading, stack: [], preview: i }] : [],
      results: [...results.values()],
      examined,
    };
  }
  while (stack.length && examined < states && (examined === 0 || performance.now() < until)) {
    const b = stack.pop()!;
    examined++;
    const selected = b.picks.map((i) => d.get(i));
    let sources = [...initial.map((x) => x.m), ...selected];
    const balance = new Map<string, bigint>();
    if (p.recursive) {
      for (const l of initial) balance.set(l.m.credit, (balance.get(l.m.credit) ?? 0n) + l.size);
      // Exact per-account budgets for whole transfers. Partial transfers use a safe upper
      // bound here; the integral circulation verifies the actual lots, receipts and amounts.
      for (const m of selected) {
        const available = balance.get(m.debit) ?? 0n,
          unit = d.scale(m);
        const cap = BigInt(m.amount) * unit;
        balance.set(m.debit, available - (reading === 'whole' ? cap : unit));
        balance.set(m.credit, (balance.get(m.credit) ?? 0n) + (cap < available ? cap : available));
      }
      sources = sources.filter((m) => (balance.get(m.credit) ?? 0n) > 0n);
    }
    let i = d.next(sources, b.at);
    while (i < d.length) {
      const m = d.get(i);
      if (
        i > (b.cursors?.[m.at.chain] ?? -1) &&
        (!p.recursive ||
          (balance.get(m.debit) ?? 0n) >=
            d.scale(m) * (reading === 'whole' ? BigInt(m.amount) : 1n))
      )
        break;
      d.check();
      i = d.next(sources, i + 1);
    }
    if (i === d.length) {
      if (p.recursive && (b.picks.length || d.data.seed.conversion))
        save(evaluate(d, p, reading, b.picks, d.length, true, true));
      save(evaluate(d, p, reading, b.picks, d.length, false, true));
      continue;
    }
    stack.push({ at: i + 1, picks: b.picks, cursors: b.cursors });
    if (reading === 'whole' && BigInt(d.get(i).amount) * d.scale(d.get(i)) > principal) continue;
    const included = [...b.picks, i];
    if (!p.recursive) save(evaluate(d, p, reading, included, i, true, true));
    else if (
      !p.prefix &&
      d.get(i).debit === d.data.seed.credit &&
      reading === 'whole' &&
      BigInt(d.get(i).amount) * d.scale(d.get(i)) === balance.get(d.data.seed.credit)
    )
      save(evaluate(d, p, reading, included, d.length, true, true));
    // Budgets cheaply reject impossible whole transfers. A leaf still has to satisfy
    // the exact circulation, even when two same-block receipts have ambiguous order.
    const checkPrefix = !p.recursive || reading === 'partial' || d.balancesByKey.size > 0;
    if (!checkPrefix || evaluate(d, p, reading, included, i, false, false)) {
      if (p.recursive) stack.push({ at: i + 1, picks: included, cursors: b.cursors });
      else if (d.data.multichain)
        stack.push({ at: 0, picks: included, cursors: { ...b.cursors, [d.get(i).at.chain]: i } });
      else stack.push({ at: i + 1, picks: included });
    }
  }
  const tasks: Task[] = [];
  // Give idle cores disjoint DFS frontiers. The SQL lease protects the parent-to-child commit.
  if (stack.length > 1)
    tasks.push({ reading, stack: stack.splice(0, Math.ceil(stack.length / 2)) });
  if (stack.length) tasks.push({ reading, stack });
  return { tasks, results: [...results.values()], examined };
}

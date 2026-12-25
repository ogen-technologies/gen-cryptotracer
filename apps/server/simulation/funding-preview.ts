import type { Reading, Scenario } from '../../../packages/core/simulation.ts';
import type { Dataset } from './index.ts';

type Expansion = { picks: number[]; parent: number; amount: string };
type Work = Expansion | { picks: number[] };
export interface FundingPreview {
  queue: Work[];
  seen: string[];
}

// These limits schedule early witnesses only. The independently checkpointed solver still
// searches the full captured dataset, including candidates outside this look-ahead.
const width = 32,
  candidates = 48,
  workLimit = 96;

function combinations(d: Dataset, job: Expansion, reading: Reading) {
  const wanted = BigInt(job.amount),
    parent = d.get(job.parent);
  const used = new Set(job.picks);
  let sums = new Map<bigint, number[]>([[0n, []]]);
  const matches: number[][] = [],
    fractions: number[][] = [];
  let next = d.next([parent], job.parent + 1);
  for (let count = 0; count < candidates && next < d.length; count++) {
    d.check();
    const i = next,
      m = d.get(i);
    next = d.next([parent], i + 1);
    if (used.has(i) || m.kind === 'fee') continue;
    const scale = d.scale(m),
      cap = BigInt(m.amount) * scale;
    const extended = new Map(sums);
    for (const [sum, picks] of sums) {
      if (picks.length + job.picks.length >= 24) continue;
      const total = sum + cap;
      if (total === wanted && matches.length < 8) matches.push([...picks, i]);
      if (
        total > wanted &&
        reading === 'partial' &&
        (wanted - sum) % scale === 0n &&
        fractions.length < 4
      )
        fractions.push([...picks, i]);
      if (total < wanted && !extended.has(total)) extended.set(total, [...picks, i]);
    }
    // Keep room for a recent small credit as well as near matches.
    const ordered = [...extended].sort(([a], [b]) => (a > b ? -1 : a < b ? 1 : 0));
    sums =
      ordered.length <= width
        ? extended
        : new Map([...ordered.slice(0, width - 8), ...ordered.slice(-8)]);
  }
  const best = [...sums].filter(([sum]) => sum > 0n).sort(([a], [b]) => (a > b ? -1 : 1));
  return [...matches, ...fractions, ...best.slice(0, 2).map(([, picks]) => picks)].map((extra) =>
    [...job.picks, ...extra].sort((a, b) => a - b),
  );
}

export function previewFunding(
  d: Dataset,
  reading: Reading,
  state: FundingPreview,
  principal: bigint,
  until: number,
  limit: number,
  evaluate: (picks: number[]) => Scenario[],
) {
  const queue = [...state.queue],
    seen = new Set(state.seen);
  function schedule(job: Work) {
    const key =
      'parent' in job
        ? job.picks.join(',') + '/' + job.parent + '/' + job.amount
        : job.picks.join(',');
    if (seen.size >= workLimit || seen.has(key)) return;
    seen.add(key);
    queue.push(job);
  }
  if (!seen.size) schedule({ picks: [], parent: -1, amount: String(principal) });
  let examined = 0;
  const results: Scenario[] = [];
  while (queue.length && examined < limit && (!examined || performance.now() < until)) {
    d.check();
    const job = queue.shift()!;
    examined++;
    if ('parent' in job) {
      for (const picks of combinations(d, job, reading)) schedule({ picks });
      continue;
    }
    const witnesses = evaluate(job.picks);
    results.push(...witnesses);
    const witness = witnesses[0];
    if (!witness || job.picks.length >= 24) continue;
    // Resolve only selected event indices, including for large packed datasets.
    const indices = new Map(job.picks.map((i) => [d.get(i).id, i]));
    const lots = [...witness.frontier].sort((a, b) => {
      const x = BigInt(a.amount),
        y = BigInt(b.amount);
      return x === y ? a.move.localeCompare(b.move) : x > y ? -1 : 1;
    });
    for (const lot of lots) {
      const parent = indices.get(lot.move);
      if (parent !== undefined && d.data.successors.has(d.get(parent).credit))
        schedule({ picks: job.picks, parent, amount: lot.amount });
    }
  }
  return { results, examined, next: queue.length ? { queue, seen: [...seen] } : undefined };
}

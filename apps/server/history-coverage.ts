import type { Anchor, Chain, Options, Run, Vertex } from '../../packages/core/model.ts';
import {
  SourceError,
  type Adapter,
  type Data,
  type Page,
  type HistoryWindow,
} from './adapters/base.ts';
import type { Job } from './jobs.ts';
import { projectRead, readKey } from './project-reads.ts';
import { PendingReads, waitForRead } from './reads.ts';
import type { Conn, Store } from './sql.ts';

// Roughly one hour of chain progress. Page boundaries use heights, never Bitcoin timestamps.
const overlap: Record<Chain, number> = {
  btc: 6,
  eth: 300,
  etc: 300,
  bsc: 4800,
  tron: 1200,
  sol: 9000,
};
export type HistoryHead = Anchor & { accounts?: string[] };
export const historyScope = (o: Options) =>
  readKey([
    'index-scope',
    o.after,
    o.before,
    o.direction,
    [...o.kinds].sort(),
    [...o.assets].sort(),
    Object.entries(o.minAmounts).sort(),
  ]);

type Checkpoint = { pin: Anchor; cursor: Data; since?: HistoryWindow };
type Scan = { repairAt?: Anchor; since?: HistoryWindow; incomplete?: boolean };
export interface CoverageChange {
  stream: string;
  scope: string;
  fault?: Checkpoint;
  head?: HistoryHead;
  finished?: boolean;
}
export class HistoryFailure extends Error {
  readonly coverage: CoverageChange;
  constructor(message: string, coverage: CoverageChange) {
    super(message);
    this.coverage = coverage;
  }
}
export function overlapWindow(chain: Chain, previous: HistoryHead): HistoryWindow {
  return {
    height: Math.max(0, previous.height - overlap[chain]),
    time: Math.max(0, previous.time - 3_600_000),
    ...(previous.accounts ? { accounts: previous.accounts } : {}),
  };
}
export async function stageCoverage(q: Conn, job: Job, change: CoverageChange) {
  const { stream, scope, head, fault } = change;
  if (!fault && !change.finished) return;
  await q.rows(
    `INSERT INTO branch_coverage(run,node,stream,scope,staged,dirty,repair) VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT(run,node,stream) DO UPDATE SET scope=excluded.scope,staged=excluded.staged,dirty=excluded.dirty,
    repair=CASE WHEN excluded.staged IS NOT NULL THEN NULL ELSE COALESCE(excluded.repair,branch_coverage.repair) END,
    head=CASE WHEN branch_coverage.scope=excluded.scope THEN branch_coverage.head ELSE NULL END`,
    [
      job.run,
      job.node,
      stream,
      scope,
      head ? JSON.stringify(head) : null,
      head ? 0 : 1,
      fault ? JSON.stringify(fault) : null,
    ],
  );
}
export async function confirmCoverage(q: Conn, run: string, node: string) {
  // Last page, all discovered receipts and the optional empty-account check must commit first.
  // An unrelated unavailable index never promotes itself or prevents a healthy index from advancing.
  await q.rows(
    `UPDATE branch_coverage SET head=staged,staged=NULL WHERE run=$1 AND node=$2 AND staged IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM jobs WHERE run=$1 AND node=$2 AND task IN ('index','history','detail','account')
      AND state IN ('ready','leased','held','limited'))
    AND NOT EXISTS (SELECT 1 FROM gaps g JOIN jobs j ON j.run=g.run AND j.id=g.job
      WHERE g.run=$1 AND g.node=$2 AND j.task IN ('account','detail','repair'))`,
    [run, node],
  );
}
/**
 * Repair the first missing page under its original anchor and query parameters, then join
 * the current head. A late/pending receipt never turns an attempted scan into a checkpoint.
 */
export async function readHistoryPage(
  db: Store,
  reads: PendingReads,
  run: Run,
  job: Job,
  node: Vertex,
  head: Anchor,
  adapter: Adapter,
  refreshAt: number,
  full: boolean,
) {
  const { _scan, ...raw } = JSON.parse(job.cursor);
  const scope = historyScope(run.options);
  const stream = String(raw.stream ?? 'history');
  let scan: Scan = _scan ?? {};
  let cursor: Data = raw;
  if (!_scan && refreshAt && !full) {
    const [row] = await db.rows(
      'SELECT head,staged,repair FROM branch_coverage WHERE run=$1 AND node=$2 AND stream=$3 AND scope=$4',
      [job.run, node.id, stream, scope],
    );
    const repair: Checkpoint | undefined = row?.repair ? JSON.parse(row.repair) : undefined;
    // A fully enumerated index can join the next scan while its missing receipts keep
    // independent jobs. Only confirmCoverage publishes that head as covered.
    const enumerated = row?.staged ?? row?.head;
    const join: HistoryHead | undefined =
      repair?.pin ?? (enumerated ? JSON.parse(enumerated) : undefined);
    if (join) {
      const current = await reads.get(
        ['join', run.project ?? run.id, job.chain, head.hash, join.height].join('/'),
        () => adapter.block(join.height),
      );
      if (current.hash !== join.hash) return { fork: true as const };
      scan = repair
        ? { repairAt: repair.pin, since: repair.since }
        : { since: overlapWindow(job.chain, join) };
      if (repair) cursor = repair.cursor;
    }
  }
  const pin = scan.repairAt ?? head;
  const key = readKey([
    'history',
    job.chain,
    node.id,
    pin.hash,
    pin.height,
    scope,
    cursor,
    scan.since,
  ]);
  const fetch = () => adapter.history(node, pin, cursor, run.options, false, scan.since);
  const change: CoverageChange = { stream, scope };
  const checkpoint = { pin, cursor, since: scan.since };
  let page: Page;
  try {
    page = refreshAt
      ? await reads.get('refresh/' + (run.project ?? run.id) + '/' + refreshAt + '/' + key, fetch)
      : run.project
        ? await reads.get(run.project + '/' + key, () =>
            projectRead(
              db,
              run,
              key,
              fetch,
              (p) =>
                !p.gaps?.length && !p.note && JSON.stringify(p.next) !== JSON.stringify(cursor),
            ),
          )
        : await waitForRead(fetch());
    if (page.next && JSON.stringify(page.next) === JSON.stringify(cursor))
      throw new SourceError('Pagination bloquée chez la source.');
  } catch (e) {
    if (e instanceof SourceError && e.retry) throw e;
    const reason = e instanceof Error ? e.message : 'Source indisponible.';
    if (!scan.repairAt)
      throw new HistoryFailure(reason, {
        ...change,
        finished: true,
        fault: scan.incomplete ? undefined : checkpoint,
      });
    page = { ids: [], next: null, gaps: [reason] };
  }
  if (page.gaps?.length && !scan.incomplete) change.fault = checkpoint;
  const incomplete = !!scan.incomplete || !!page.gaps?.length;
  let next: Data | undefined;
  if (page.next) next = { ...page.next, _scan: { ...scan, incomplete } };
  else if (scan.repairAt) {
    const initial = JSON.parse(job.initial);
    next = {
      ...initial,
      _scan: { since: overlapWindow(job.chain, { ...pin, accounts: page.accounts }), incomplete },
    };
  } else {
    change.finished = true;
    if (!incomplete)
      change.head = { ...head, ...(page.accounts ? { accounts: page.accounts } : {}) };
  }
  return {
    ids: page.ids,
    gaps: [...(page.gaps ?? []), ...(page.limitations ?? [])],
    note: page.note,
    next,
    bounded:
      !!scan.since || !!scan.repairAt || run.options.after != null || run.options.before != null,
    history: change,
  };
}

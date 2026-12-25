import { channel } from 'node:diagnostics_channel';
import { manualMode, pendingScope } from './job-scope.ts';
import { probeLifetime } from './storage/status.ts';
import { randomUUID } from 'node:crypto';
import { allChains, type Chain } from '../../packages/core/model.ts';
import type { Conn, Row, Store } from './db.ts';

const dispatchMetrics = channel('cryptotracer.collector.dispatch');
export const leaseMs = 120_000;
export interface Job extends Row {
  run: string;
  id: string;
  node: string;
  chain: Chain;
  task: string;
  cursor: string;
  token: string;
  wake: number;
  depth: number;
  attempt: number;
  priority_root?: string | null;
}
export type Capacity = Record<Chain, number>;
export const capacities = (count: number): Capacity =>
  Object.fromEntries(allChains.map((chain) => [chain, count])) as Capacity;
export type BlockedTasks = Partial<Record<Chain, string[]>>;

// Bind only real restrictions. Joining every candidate to runs for two
// usually-null retry keys makes PostgreSQL underestimate rows and sort the queue.
function eligibleJobs(chains: Chain[], blocked: BlockedTasks, run: Row, now: number) {
  const args: string[] = [];
  const bind = (value: string) => '$' + (2 + args.push(value));
  const conditions = [
    'NOT EXISTS(SELECT 1 FROM branch_nodes mask WHERE mask.run=j.run AND mask.node=j.node)',
  ];
  if (run.retry_node) conditions.push('j.node=' + bind(run.retry_node));
  if (run.retry_job) conditions.push('j.id=' + bind(run.retry_job));
  if (chains.length < allChains.length)
    conditions.push('j.chain IN (' + chains.map(bind).join(',') + ')');
  // A time limit must still close its case while the source waits for quota.
  const seconds = JSON.parse(run.settings).maxSeconds;
  if (
    seconds == null ||
    run.active_since == null ||
    run.active_since + 1000 * seconds - run.used_ms > now
  ) {
    for (const chain of chains) {
      const tasks = blocked[chain];
      if (tasks?.length)
        conditions.push(
          'NOT (j.chain=' + bind(chain) + ' AND j.task IN (' + tasks.map(bind).join(',') + '))',
        );
    }
  }
  return { args, sql: conditions.join(' AND ') };
}

function availableRun(now: string) {
  return `r.status='running' AND NOT EXISTS(SELECT 1 FROM storage_scan)
    AND NOT EXISTS(SELECT 1 FROM storage_policy WHERE probe_required=1
      AND (db_free IS NULL OR measured+${probeLifetime}<${now}))
    AND NOT EXISTS(SELECT 1 FROM storage_cases c WHERE c.blocked<>'' AND
      (c.run=r.id OR c.run=r.project OR (r.role='primary' AND c.run='map-'||r.project)))`;
}

type Candidate = {
  id: string;
  chain: Chain;
  priority_root: string | null;
  asset?: string;
  asset_turn?: number;
};

type Selection = {
  manual: boolean;
  ranked: boolean;
  rotating: boolean;
  share: number;
  turn: number;
  candidates: Candidate[];
};

// Read only IDs and scheduling keys, without holding a lock on the run. The two
// ordered lanes have separate indexes, even when almost every job is preferred.
async function selectBatch(
  db: Store,
  run: string,
  share: number,
  slots: Capacity,
  blocked: BlockedTasks,
) {
  const available = allChains.filter((chain) => slots[chain] > 0);
  return db.snapshot(async (q): Promise<Selection | undefined> => {
    const [r] = await q.rows(
      `SELECT ${manualMode(q)} AS manual,dispatch_turn,priority_turn,settings,active_since,used_ms,retry_node,retry_job,
       EXISTS(SELECT 1 FROM exploration_assets WHERE run=r.id) AS ranked
       FROM runs r WHERE r.id=$1 AND ${availableRun('$2')}`,
      [run, Date.now()],
    );
    if (!r) return;
    const manual = !!r.manual,
      ranked = !!r.ranked;
    const turn = Number(ranked ? r.dispatch_turn : r.priority_turn);
    const now = Date.now(),
      filter = eligibleJobs(available, blocked, r, now);
    const args = [run, now, ...filter.args, share];
    const limit = '$' + args.length;
    const source = (
      rankable = false,
    ) => `FROM jobs j${rankable && db.dialect === 'sqlite' ? ' INDEXED BY jobs_rankable' : ''} WHERE j.run=$1
      AND ${pendingScope(manual)} AND j.wake<=$2 AND ${filter.sql}`;
    const fields = 'j.id,j.chain,j.priority_root';
    const oldest = (priority: boolean) =>
      q.rows<Candidate>(
        `SELECT ${fields} ${source()} AND j.priority_root IS ${priority ? 'NOT ' : ''}NULL
       ORDER BY j.turn,j.depth,j.id LIMIT ${limit}`,
        args,
      );
    const preferred = await oldest(true);
    // Without a rotation counter, workers can share the run lock and skip
    // one another's jobs. Keep a small reserve of IDs for concurrent claims.
    const rotating = ranked || preferred.length > 0;
    if (!rotating) args[args.length - 1] = share + 8;
    const ordinary = await oldest(false);
    if (!preferred.length && !ordinary.length) return;
    if (!rotating) return { manual, ranked, rotating, turn, share, candidates: ordinary };
    let rankedRows: Candidate[] = [];
    if (ranked) {
      // Only history and transaction jobs can have a monetary rank. Materialize
      // this small indexed subset before joining, never the pending receipts.
      // Keep at most one batch per asset and lane, plus any oldest candidates
      // whose asset turn also has to advance on the fairness turn.
      const oldestIds = [...preferred, ...ordinary].map((item) => '$' + args.push(item.id));
      rankedRows = await q.rows<Candidate>(
        `WITH eligible AS MATERIALIZED (
           SELECT ${fields},j.node,j.turn,j.depth ${source(true)} AND j.task IN ('history','transaction')
         ), ordered AS (
           SELECT e.id,e.chain,e.priority_root,k.asset,s.turn AS asset_turn,
             ROW_NUMBER() OVER (PARTITION BY k.asset,(e.priority_root IS NULL)
               ORDER BY length(k.amount) DESC,k.amount DESC,e.turn,e.depth,e.id) AS pos
           FROM eligible e JOIN exploration_ranks k ON k.run=$1 AND k.node=e.node
           JOIN exploration_assets s ON s.run=k.run AND s.asset=k.asset
         ) SELECT * FROM ordered WHERE pos<=${limit} OR id IN (${oldestIds.join(',')})
           ORDER BY asset_turn,asset,pos`,
        args,
      );
    }
    const candidates: Candidate[] = [];
    const selected = new Set<string>(),
      budget = { ...slots };
    const turns = new Map<string, number>();
    const allowed = (item: Candidate) => !selected.has(item.id) && budget[item.chain] > 0;
    const rotation = (item: Candidate) => turns.get(item.asset!) ?? item.asset_turn!;
    while (candidates.length < share) {
      const oldestTurn = (turn + candidates.length) % 4 === 3;
      let next: Candidate | undefined;
      for (const lane of oldestTurn ? [ordinary, preferred] : [preferred, ordinary]) {
        const first = lane.find(allowed);
        if (!first && lane.length < share) continue;
        // A chain reached its quota. Refill from the index with the reduced
        // channel list before falling back to the other lane.
        if (!first) break;
        if (!oldestTurn) {
          for (const item of rankedRows) {
            if ((item.priority_root === null) !== (first.priority_root === null) || !allowed(item))
              continue;
            if (!next || rotation(item) < rotation(next)) next = item;
          }
        }
        next ??= rankedRows.find((item) => item.id === first.id) ?? first;
        break;
      }
      if (!next) break;
      candidates.push(next);
      selected.add(next.id);
      budget[next.chain]--;
      if (next.asset) turns.set(next.asset, turn + candidates.length);
    }
    return { manual, ranked, rotating, share, turn, candidates };
  });
}

// Revalidate all gates after locking the point. Commands can freely change the
// mode or pause it during selection. A competing collector wins the entire turn.
async function reserveBatch(
  db: Store,
  run: string,
  batch: Selection,
  slots: Capacity,
  blocked: BlockedTasks,
  token: string,
) {
  return db.atomic(async (q) => {
    const pg = db.dialect === 'pg';
    const lock = batch.rotating ? ' FOR UPDATE OF r SKIP LOCKED' : ' FOR SHARE OF r SKIP LOCKED';
    const counter = batch.ranked ? 'dispatch_turn' : 'priority_turn';
    const [current] = await q.rows(
      `SELECT ${manualMode(q)} AS manual, ${counter} AS turn,settings,active_since,used_ms,retry_node,retry_job,
       EXISTS(SELECT 1 FROM exploration_assets WHERE run=r.id) AS ranked
       FROM runs r WHERE r.id=$1 AND ${availableRun('$2')}` + (pg ? lock : ''),
      [run, Date.now()],
    );
    if (
      !current ||
      !!current.manual !== batch.manual ||
      !!current.ranked !== batch.ranked ||
      Number(current.turn) !== batch.turn
    )
      return [];
    const now = Date.now(),
      filter = eligibleJobs(
        allChains.filter((chain) => slots[chain] > 0),
        blocked,
        current,
        now,
      );
    const args = [run, now, ...filter.args];
    const keys = batch.candidates.map((item) => '$' + args.push(item.id));
    const order = batch.rotating
      ? ''
      : ' ORDER BY j.turn,j.depth,j.id LIMIT $' + args.push(batch.share);
    const rows = await q.rows<Job>(
      `SELECT j.* FROM jobs j WHERE j.run=$1 AND j.id IN (${keys.join(',')})
       AND ${pendingScope(batch.manual)} AND j.wake<=$2 AND ${filter.sql}${order}` +
        (pg ? ' FOR UPDATE OF j SKIP LOCKED' : ''),
      args,
    );
    const records = new Map(rows.map((row) => [row.id, row]));
    const leased: Job[] = [];
    const turns = new Map<string, number>();
    const wake = Date.now() + leaseMs,
      budget = { ...slots };
    for (const candidate of batch.candidates) {
      const job = records.get(candidate.id);
      if (
        !job ||
        job.priority_root !== candidate.priority_root ||
        job.chain !== candidate.chain ||
        !budget[job.chain]
      ) {
        if (batch.rotating) break;
        continue;
      }
      budget[job.chain]--;
      leased.push({
        ...job,
        run_start: current.active_since,
        token,
        wake,
        ranked_asset: candidate.asset,
      });
      if (candidate.asset) turns.set(candidate.asset, batch.turn + leased.length);
    }
    if (!leased.length) return [];
    await q.rows(
      `UPDATE jobs SET state='leased',token=$2,wake=$3 WHERE run=$1
       AND id IN (${leased.map((_, i) => '$' + (i + 4)).join(',')})`,
      [run, token, wake, ...leased.map((job) => job.id)],
    );
    if (turns.size) {
      const params: (string | number)[] = [run];
      const values = Array.from(turns, ([asset, value]) => {
        const n = params.push(asset, value);
        return `(CAST($${n - 1} AS TEXT),CAST($${n} AS BIGINT))`;
      });
      await q.rows(
        `WITH turns(asset,value) AS (VALUES ${values.join(',')})
         UPDATE exploration_assets AS s SET turn=t.value FROM turns t WHERE s.run=$1 AND s.asset=t.asset`,
        params,
      );
    }
    if (batch.rotating)
      await q.rows(`UPDATE runs SET ${counter}=$2 WHERE id=$1`, [
        run,
        batch.ranked ? batch.turn + leased.length : (batch.turn + leased.length) % 4,
      ]);
    return leased;
  });
}

export async function releaseClaims(db: Store, token: string) {
  await db.rows(
    "UPDATE jobs SET state='ready',wake=0,token=NULL WHERE state='leased' AND token=$1",
    [token],
  );
}

/** Rotate points, then reserve short independent batches with a shared cancellation token. */
export async function claimJobs(
  db: Store,
  limit: number,
  available: Capacity,
  afterRun = '',
  blocked: BlockedTasks = {},
): Promise<Job[]> {
  const slots = { ...available };
  const eligible = () => allChains.some((chain) => slots[chain] > 0);
  if (limit <= 0 || !eligible()) return [];
  const started = performance.now(),
    token = randomUUID();
  const leased: Job[] = [];
  let reservationMs = 0;
  try {
    const runs = await db.rows<{ id: string }>(
      `SELECT r.id FROM runs r WHERE ${availableRun('$1')}
       ORDER BY CASE WHEN r.id>$2 THEN 0 ELSE 1 END,r.id`,
      [Date.now(), afterRun],
    );
    const active = runs.map((r) => r.id);
    while (leased.length < limit && active.length && eligible()) {
      for (let i = 0; i < active.length && leased.length < limit && eligible();) {
        const run = active[i];
        const share = Math.ceil((limit - leased.length) / (active.length - i));
        let jobs: Job[] = [];
        // A different collector may advance the rotation between the two
        // transactions. Re-read once, without waiting behind a user command.
        for (let attempt = 0; attempt < 2 && !jobs.length; attempt++) {
          const batch = await selectBatch(db, run, share, slots, blocked);
          if (!batch?.candidates.length) break;
          const start = performance.now();
          jobs = await reserveBatch(db, run, batch, slots, blocked, token);
          reservationMs += performance.now() - start;
        }
        if (!jobs.length) {
          active.splice(i, 1);
          continue;
        }
        for (const job of jobs) slots[job.chain]--;
        leased.push(...jobs);
        i++;
      }
    }
    return leased;
  } catch (error) {
    // Previously committed points must not wait for lease expiry on a later failure.
    if (leased.length) await releaseClaims(db, token);
    throw error;
  } finally {
    if (dispatchMetrics.hasSubscribers)
      dispatchMetrics.publish({
        durationMs: performance.now() - started,
        reservationMs,
        count: leased.length,
      });
  }
}

/** Each index page may contain hundreds of transactions. Insert a page in bounded SQL batches. */
export async function queueDetails(q: Conn, job: Job, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))],
    turn = Date.now();
  for (let i = 0; i < unique.length; i += 200) {
    const args: unknown[] = [job.run, job.node, job.depth, turn, job.priority_root ?? null];
    const values = unique.slice(i, i + 200).map((hash) => {
      args.push('detail/' + job.node + '/' + hash, JSON.stringify({ tx: hash }));
      const key = '$' + (args.length - 1),
        cursor = '$' + args.length;
      return '($1,' + key + ",$2,'detail'," + cursor + ',' + cursor + ',$3,$4,$5)';
    });
    await q.rows(
      'INSERT INTO jobs(run,id,node,task,cursor,initial,depth,turn,priority_root) VALUES ' +
        values.join(',') +
        " ON CONFLICT(run,id) DO UPDATE SET depth=excluded.depth,cursor=excluded.cursor,initial=excluded.initial,state='ready',wake=0,token=NULL,turn=excluded.turn,priority_root=COALESCE(jobs.priority_root,excluded.priority_root) WHERE jobs.depth>excluded.depth",
      args,
    );
  }
}

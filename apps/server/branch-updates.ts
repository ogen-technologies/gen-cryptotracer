import { manualMode, manualScope, openStates, pendingScope } from './job-scope.ts';
import { updateAtlasAnchor } from './atlas-storage.ts';
import { atlasId } from '../../packages/core/projects.ts';
import type { FastifyInstance } from 'fastify';
import { getRun } from './case-store.ts';
import { jsonText, type Conn, type Store } from './sql.ts';
import type { Anchor, Chain, Run } from '../../packages/core/model.ts';
import { isRefreshMode, replayPauseReason, type RefreshMode } from '../../packages/core/supervision.ts';
import { freezePending } from './simulation/archive.ts';
import { ensureAvailable } from './storage/capacity.ts';

const fail = (statusCode: number, message: string) => Object.assign(Error(message), { statusCode });
const intervals = [0, 15, 60, 360, 1440];
const reading = "('history','transaction','index','account','detail')";
async function lockRun(q: Conn, db: Store, id: string) {
  await q.rows('SELECT id FROM runs WHERE id=$1' + (db.dialect === 'pg' ? ' FOR UPDATE' : ''), [
    id,
  ]);
  const run = await getRun(q, id, false);
  if (!run || run.example) throw fail(409, 'Ce point ne permet pas de réexploration.');
  return run;
}

async function enqueue(
  q: Conn,
  run: Run,
  node: string,
  neighbors: boolean,
  now: number,
  mode: RefreshMode = 'incremental',
) {
  if (
    run.reason === replayPauseReason ||
    (await q.rows('SELECT 1 FROM replay_holds WHERE run=$1 AND expires>$2 LIMIT 1', [run.id, now]))
      .length
  )
    throw fail(409, 'Quittez la relecture avant de reprendre l’exploration.');
  if (
    (
      await q.rows(
        'SELECT 1 FROM runs WHERE id=$1 AND (retry_node IS NOT NULL OR retry_job IS NOT NULL)',
        [run.id],
      )
    ).length
  )
    throw fail(409, 'Une autre branche est déjà en reprise.');
  await ensureAvailable(q, run.id);
  const [selected] = await q.rows(
    'SELECT n.* FROM nodes n WHERE n.run=$1 AND n.id=$2 AND NOT EXISTS (SELECT 1 FROM branch_nodes x WHERE x.run=n.run AND x.node=n.id)',
    [run.id, node],
  );
  if (!selected) throw fail(404, 'Branche inconnue ou exclue.');
  const { maxDepth, stops, maxSeconds } = run.options;
  if ((maxDepth !== null && selected.depth >= maxDepth) || stops.includes(node))
    throw fail(409, 'Profondeur ou adresse d’arrêt atteinte.');
  if (maxSeconds !== null) {
    const [clock] = await q.rows('SELECT used_ms,active_since FROM runs WHERE id=$1', [run.id]);
    if (
      clock.used_ms + (clock.active_since == null ? 0 : now - clock.active_since) >=
      maxSeconds * 1000
    )
      throw fail(409, 'Durée maximale atteinte.');
  }
  const args: unknown[] = [run.id, node, now];
  const gates = [
    'n.run=$1',
    'NOT EXISTS (SELECT 1 FROM branch_nodes x WHERE x.run=n.run AND x.node=n.id)',
  ];
  if (maxDepth !== null) gates.push('n.depth<$' + args.push(maxDepth));
  if (stops.length)
    gates.push('n.id NOT IN (' + stops.map((s) => '$' + args.push(s)).join(',') + ')');
  const members = ['SELECT id FROM nodes WHERE run=$1 AND id=$2'];
  if (neighbors) {
    members.push(
      'SELECT b FROM collection_events WHERE run=$1 AND a=$2',
      'SELECT a FROM collection_events WHERE run=$1 AND b=$2',
      'SELECT id FROM nodes WHERE run=$1 AND parent=$2',
      'SELECT parent FROM nodes WHERE run=$1 AND id=$2',
    );
    if (selected.type === 'transaction') {
      const tx = '$' + args.push(selected.value),
        chain = '$' + args.push(selected.chain + ':%');
      for (const end of ['a', 'b'])
        members.push(`SELECT ${end} FROM collection_events WHERE run=$1 AND tx=${tx} AND a LIKE ${chain}`);
    }
  }
  const idle =
    run.status === 'running'
      ? ` AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.run=branch_updates.run AND j.node=branch_updates.node
      AND j.task IN ${reading} AND ${pendingScope(run.options.explorationMode === 'manual')} AND branch_updates.started>0)`
      : '';
  const modeParam = '$' + args.push(mode);
  const targets = await q.rows(
    `INSERT INTO branch_updates(run,node,requested,mode)
    SELECT $1,n.id,$3,${modeParam} FROM nodes n WHERE n.id IN (${members.join(' UNION ALL ')}) AND ${gates.join(' AND ')}
    ON CONFLICT(run,node) DO UPDATE SET mode=excluded.mode,requested=CASE WHEN excluded.requested<=branch_updates.started THEN branch_updates.started+1 ELSE excluded.requested END
    WHERE (branch_updates.requested=branch_updates.started${idle})
      OR (branch_updates.requested>branch_updates.started AND branch_updates.mode='incremental' AND excluded.mode='full')
    RETURNING node`,
    args,
  );
  const queuedNetwork = await queueRefreshHeads(q, run.id);
  if (queuedNetwork) {
    await q.rows(
      "UPDATE runs SET status='running',reason='',active_since=COALESCE(active_since,$2),last_activity=$2,revision=revision+1 WHERE id=$1",
      [run.id, now],
    );
  }
  return { queued: targets.length };
}

export async function queueRefreshHeads(q: Conn, run: string) {
  const groups = await q.rows(
    `SELECT n.chain,MIN(n.id) AS node FROM branch_updates u JOIN nodes n ON n.run=u.run AND n.id=u.node
    WHERE u.run=$1 AND u.requested>u.started AND NOT EXISTS (SELECT 1 FROM branch_nodes x WHERE x.run=n.run AND x.node=n.id) GROUP BY n.chain`,
    [run],
  );
  for (const group of groups) {
    await q.rows(
      `INSERT INTO jobs(run,id,node,task,depth,cursor,initial,turn,priority_root)
      VALUES($1,$2,$3,'refresh',0,'{}','{}',0,$3)
      ON CONFLICT(run,id) DO UPDATE SET node=excluded.node,state='ready',wake=0,token=NULL,attempt=0,reason='',turn=0,priority_root=excluded.node
      WHERE jobs.state NOT IN ('ready','leased') OR (jobs.state='ready' AND NOT EXISTS
        (SELECT 1 FROM nodes n WHERE n.run=jobs.run AND n.id=jobs.node AND NOT EXISTS
          (SELECT 1 FROM branch_nodes x WHERE x.run=n.run AND x.node=n.id)))`,
      [run, 'refresh/' + group.chain, group.node],
    );
  }
  return groups.length > 0;
}

// A single collector job advances a network watermark for all requests batched on this point.
export async function activateRefresh(
  q: Conn,
  d: Store['dialect'],
  run: Run,
  chain: Chain,
  at: number,
  head: Anchor,
) {
  await freezePending(q, run.id);
  const targets =
    'SELECT u.node FROM branch_updates u JOIN nodes n ON n.run=u.run AND n.id=u.node WHERE u.run=$1 AND n.chain=$2 AND u.requested>u.started AND u.requested<=$3';
  const args = [run.id, chain, at];
  if (head.hash !== run.anchors[chain]?.hash) {
    // In-flight pages and pagination cursors belong to the previous confirmed head.
    await q.rows(
      `UPDATE jobs SET state=CASE WHEN state='leased' THEN 'ready' ELSE state END,
      cursor=CASE WHEN task IN ('history','index','bridge') THEN initial ELSE cursor END,
      token=NULL,wake=CASE WHEN state='leased' THEN 0 ELSE wake END
      WHERE run=$1 AND ((chain=$2 AND task<>'refresh') OR task='verify')
        AND (state='leased' OR (state IN ('ready','held') AND task IN ('history','index','bridge') AND cursor<>initial))`,
      [run.id, chain],
    );
  }
  if(run.role==='primary' && run.project) await updateAtlasAnchor(q,atlasId(run.project),chain,head);
  await q.rows(
    'UPDATE runs SET anchors=$2,anchor_at=CASE WHEN anchor_at<$3 THEN $3 ELSE anchor_at END,revision=revision+1 WHERE id=$1',
    [run.id, JSON.stringify({ ...run.anchors, [chain]: head }), at],
  );
  if (run.options.explorationMode === 'manual') {
    await q.rows(
      `INSERT INTO exploration_frontier(run,node,remaining) SELECT $1,n.id,1 FROM nodes n WHERE n.run=$1 AND n.id IN (${targets})
      ON CONFLICT(run,node) DO UPDATE SET remaining=1 WHERE exploration_frontier.remaining<1`,
      args,
    );
  }
  const task = "CASE WHEN n.type='transaction' THEN 'transaction' ELSE 'history' END";
  await q.rows(
    `INSERT INTO jobs(run,id,node,task,cursor,initial,depth,turn)
    SELECT $1,${task}||'/'||n.id,n.id,${task},'{}','{}',n.depth,0 FROM nodes n WHERE n.run=$1 AND n.id IN (${targets}) ON CONFLICT DO NOTHING`,
    args,
  );
  const backoff = "state IN ('ready','held') AND attempt>0 AND wake>$3";
  const receiptTx = jsonText(d, 'jobs.initial', 'tx');
  // An empty-account check belongs to the result of all three TRON indexes.
  // The last index schedules a fresh check when the new unbounded scan is empty.
  await q.rows(`DELETE FROM jobs WHERE run=$1 AND node IN (${targets}) AND task='account'`, args);
  const invalidSol =
    chain === 'sol'
      ? ` OR EXISTS (SELECT 1 FROM collection_receipt_records rr WHERE rr.run=jobs.run AND rr.chain='sol'
    AND rr.tx=${receiptTx} AND COALESCE(CAST(${jsonText(d, 'rr.data', 'proof', 'index')} AS BIGINT),-1)<0)`
      : '';
  await q.rows(
    `UPDATE jobs SET state='ready',cursor=initial,token=NULL,turn=0,
      attempt=CASE WHEN ${backoff} THEN attempt ELSE 0 END,
      wake=CASE WHEN ${backoff} THEN wake ELSE 0 END,reason=CASE WHEN ${backoff} THEN reason ELSE '' END
    WHERE run=$1 AND node IN (${targets}) AND (task IN ('history','index','transaction')
      OR (task IN ('detail','repair','bridge') AND (state='gap' OR EXISTS (SELECT 1 FROM gaps g WHERE g.run=jobs.run AND g.job=jobs.id)))
      OR (task='detail' AND (NOT EXISTS (SELECT 1 FROM collection_receipts r WHERE r.run=jobs.run AND r.chain=jobs.chain AND r.tx=${receiptTx})${invalidSol})))`,
    args,
  );
  await q.rows(
    `UPDATE branch_updates SET started=requested WHERE run=$1 AND node IN (${targets})`,
    args,
  );
  const pending = await q.rows(
    `SELECT n.id FROM branch_updates u JOIN nodes n ON n.run=u.run AND n.id=u.node
    WHERE u.run=$1 AND n.chain=$2 AND u.requested>u.started LIMIT 1`,
    [run.id, chain],
  );
  await q.rows(
    "UPDATE jobs SET state=$3,node=COALESCE($4,node),token=NULL,wake=0,reason='',attempt=0 WHERE run=$1 AND id=$2",
    [run.id, 'refresh/' + chain, pending.length ? 'ready' : 'done', pending[0]?.id ?? null],
  );
  await q.rows('DELETE FROM gaps WHERE run=$1 AND job=$2', [run.id, 'refresh/' + chain]);
}

export async function dispatchWatch(db: Store, now = Date.now()) {
  const [due] = await db.rows(
    `SELECT w.run,w.node FROM branch_updates w JOIN runs r ON r.id=w.run
    WHERE NOT EXISTS(SELECT 1 FROM primary_nodes p WHERE p.run=w.run AND p.enabled=0) AND w.minutes>0 AND w.due<=$1 AND r.status IN ('running','waiting','complete','partial')
    AND NOT EXISTS (SELECT 1 FROM branch_nodes x WHERE x.run=w.run AND x.node=w.node)
    AND r.retry_node IS NULL AND r.retry_job IS NULL AND NOT EXISTS (SELECT 1 FROM replay_holds h WHERE h.run=r.id AND h.expires>$1)
    ORDER BY w.due,w.run,w.node LIMIT 1`,
    [now],
  );
  if (!due) return;
  await db
    .atomic(async (q) => {
      const run = await lockRun(q, db, due.run);
      if (!['running', 'waiting', 'complete', 'partial'].includes(run.status)) return;
      const [watch] = await q.rows(
        'UPDATE branch_updates SET due=$3+60000*minutes WHERE run=$1 AND node=$2 AND minutes>0 AND due<=$3 RETURNING neighbors',
        [run.id, due.node, now],
      );
      if (!watch) return;
      await enqueue(q, run, due.node, !!watch.neighbors, now);
    })
    .catch(async (error) => {
      if (!(error as { statusCode?: number }).statusCode) throw error;
      // A changed scope or storage limit must not spin the worker on an overdue watch.
      await db.rows(
        'UPDATE branch_updates SET due=$3+60000*minutes WHERE run=$1 AND node=$2 AND minutes>0 AND due<=$3',
        [due.run, due.node, now],
      );
    });
}

export function branchUpdateRoutes(api: FastifyInstance, db: Store, base: string) {
  type R = {
    Params: { id: string };
    Querystring: { node: string };
    Body: { node: string; neighbors?: boolean; minutes?: number; mode?: 'incremental' | 'full' };
  };
  const path = base + '/branches/refresh';
  api.get<R>(path, async ({ params, query }) => {
    const [row] = await db.rows(
      `SELECT u.*,CASE WHEN u.started>0 AND EXISTS (SELECT 1 FROM jobs j WHERE j.run=u.run AND j.node=u.node AND j.task IN ${reading} AND j.state IN ${openStates}
      AND (NOT COALESCE(${manualMode(db)},FALSE) OR ${manualScope()})) THEN 1 ELSE 0 END AS busy,
      (SELECT reason FROM jobs j JOIN nodes n ON n.run=j.run AND n.id=u.node WHERE j.run=u.run AND j.id='refresh/'||n.chain AND j.state='gap') AS error
      FROM branch_updates u JOIN runs r ON r.id=u.run WHERE u.run=$1 AND u.node=$2`,
      [params.id, query.node],
    );
    const coverage = await db.rows(
      'SELECT stream,head,dirty,staged IS NOT NULL AS awaiting FROM branch_coverage WHERE run=$1 AND node=$2 ORDER BY stream',
      [params.id, query.node],
    );
    return {
      ...(row ?? { requested: 0, started: 0, minutes: 0, neighbors: 0, due: 0, busy: 0 }),
      coverage: coverage.map((c) => ({
        stream: c.stream,
        height: c.head ? JSON.parse(c.head).height : null,
        incomplete: !!c.dirty,
        awaiting: !!c.awaiting,
      })),
    };
  });
  api.post<R>(path, async (req, reply) => {
    const { node, neighbors = false, minutes, mode = 'incremental' } = req.body ?? {};
    if (
      typeof node !== 'string' ||
      typeof neighbors !== 'boolean' ||
      !isRefreshMode(mode) ||
      (minutes !== undefined && (!intervals.includes(minutes) || mode !== 'incremental'))
    )
      throw fail(400, 'Paramètres de réexploration invalides.');
    const status = await db.atomic(async (q) => {
      const run = await lockRun(q, db, req.params.id);
      if (!(await q.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [run.id, node])).length) {
        if (minutes === 0) {
          const stopped = await q.rows(
            'UPDATE branch_pending_choices SET minutes=0,neighbors=0 WHERE run=$1 AND node=$2 RETURNING color',
            [run.id, node],
          );
          if (stopped.length) {
            if (!stopped[0].color)
              await q.rows('DELETE FROM branch_pending_choices WHERE run=$1 AND node=$2', [
                run.id,
                node,
              ]);
            return { minutes: 0 };
          }
        }
        throw fail(404, 'Branche inconnue.');
      }
      const now = Date.now();
      if (minutes === undefined) return enqueue(q, run, node, neighbors, now, mode);
      await q.rows(
        `INSERT INTO branch_updates(run,node,minutes,neighbors,due) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(run,node) DO UPDATE SET minutes=excluded.minutes,neighbors=excluded.neighbors,due=excluded.due`,
        [run.id, node, minutes, Number(neighbors), minutes ? now + 60000 * minutes : 0],
      );
      return { minutes };
    });
    return reply.code(minutes === undefined ? 202 : 200).send(status);
  });
}

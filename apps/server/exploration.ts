import { hasPending, openStates } from './job-scope.ts';
import {
  type ExplorationMode,
  type Relation,
  type Run,
  type Vertex,
} from '../../packages/core/model.ts';
import { creditedAmount } from '../../packages/core/money.ts';
import { resolveInput } from '../../packages/core/input.ts';
import type { Conn } from './sql.ts';
import { insertNode, queue, setStatus } from './store.ts';
import { ensureAvailable } from './storage/capacity.ts';
import { freezePending } from './simulation/archive.ts';

const fail = (message: string) => Object.assign(Error(message), { statusCode: 400 });
export function validateDepth(value: number, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1))
    throw fail('Profondeur d’extension invalide.');
}
export function rememberSeed(q: Conn, id: string, n: Vertex, active: boolean) {
  return q.rows(
    'INSERT INTO exploration_seeds(run,node,vertex,active) VALUES($1,$2,$3,$4) ON CONFLICT(run,node) DO UPDATE SET active=excluded.active WHERE exploration_seeds.active<excluded.active RETURNING node',
    [id, n.id, JSON.stringify(n), Number(active)],
  );
}

export async function wake(q: Conn, run: Run) {
  if (['waiting', 'complete', 'partial'].includes(run.status)) {
    await freezePending(q, run.id, false);
    await q.rows(
      "UPDATE runs SET status='running',reason='',active_since=$2,revision=revision+1 WHERE id=$1 AND status<>'deleting'",
      [run.id, Date.now()],
    );
  }
}

// Propagate only an increased distance budget. Cycles, overlapping requests and retries converge.
export function extendKnown(q: Conn, run: Run, node: string, remaining: number) {
  return extendMany(q, run, [{ node, depth: remaining }]);
}

type Grant = { node: string; depth: number };
async function extendMany(q: Conn, run: Run, grants: Grant[]) {
  const todo = new Map<string, number>(),
    visited = new Map<string, number>();
  const stops = new Set(run.options.stops);
  function offer(node: string, budget: number) {
    if (budget > Math.max(visited.get(node) ?? 0, todo.get(node) ?? 0) && !stops.has(node))
      todo.set(node, budget);
  }
  for (const grant of grants) offer(grant.node, grant.depth);
  while (todo.size) {
    // Share each wave across overlapping grants. Keep the parameter count below
    // SQLite's limit and return only nodes whose exploration budget increased.
    const args: (string | number)[] = [run.id];
    const values: string[] = [];
    for (const [node, budget] of todo) {
      todo.delete(node);
      visited.set(node, budget);
      const n = args.push(node, budget);
      values.push(`(CAST($${n - 1} AS TEXT),CAST($${n} AS BIGINT))`);
      if (values.length === 128) break;
    }
    const ceiling =
      run.options.maxDepth === null ? '' : ' AND n.depth<$' + args.push(run.options.maxDepth);
    const granted = await q.rows<{ node: string; remaining: number }>(
      `WITH wanted(node,budget) AS (VALUES ${values.join(',')})
       INSERT INTO exploration_frontier(run,node,remaining)
       SELECT $1,n.id,w.budget FROM wanted w JOIN nodes n ON n.run=$1 AND n.id=w.node
       WHERE (n.type<>'script' OR (n.chain='btc' AND n.value NOT LIKE '6a%'))${ceiling}
       ON CONFLICT(run,node) DO UPDATE SET remaining=excluded.remaining
       WHERE exploration_frontier.remaining<excluded.remaining RETURNING node,remaining`,
      args,
    );
    if (!granted.length) continue;
    const ids = granted.map((g) => g.node);
    const slots = ids.map((_, i) => '$' + (i + 2)).join(',');
    const task = "CASE WHEN n.type='transaction' THEN 'transaction' ELSE 'history' END";
    await q.rows(
      `INSERT INTO jobs(run,id,node,task,cursor,initial,depth,turn)
       SELECT $1,${task}||'/'||n.id,n.id,${task},'{}','{}',n.depth,$${ids.length + 2}
       FROM nodes n WHERE n.run=$1 AND n.id IN (${slots})
       ON CONFLICT(run,id) DO UPDATE SET depth=excluded.depth,initial=excluded.initial,cursor=excluded.cursor,
       state='ready',wake=0,token=NULL,turn=excluded.turn WHERE jobs.depth>excluded.depth`,
      [run.id, ...ids, Date.now()],
    );
    // A receipt can contain accounts that already had a different discovery parent.
    const neighbors = await q.rows(
      `WITH parents AS (SELECT id,depth,chain,type,value FROM nodes WHERE run=$1 AND id IN (${slots})),
       adjacent(parent,id,via) AS (
         SELECT a,b,id FROM collection_events WHERE run=$1 AND a IN (${slots}) AND $${ids.length + 2}<>'in'
         UNION ALL SELECT b,a,id FROM collection_events WHERE run=$1 AND b IN (${slots}) AND $${ids.length + 2}<>'out'
         UNION ALL SELECT parent,id,CAST(NULL AS TEXT) FROM nodes WHERE run=$1 AND parent IN (${slots}) AND via IS NULL
         ${['a', 'b']
           .map(
             (endpoint) => `UNION ALL SELECT p.id,e.${endpoint},CAST(NULL AS TEXT)
           FROM parents p JOIN collection_events e ON e.run=$1 AND e.tx=p.value AND e.a LIKE p.chain||':%'
           WHERE p.type='transaction' AND p.chain<>'btc' AND e.kind<>'bridge'`,
           )
           .join(' ')}
       )
       SELECT p.id AS parent,p.depth AS origin,v.id,v.type,v.chain,v.depth,MIN(a.via) AS via
       FROM adjacent a JOIN parents p ON p.id=a.parent JOIN nodes v ON v.run=$1 AND v.id=a.id
       GROUP BY p.id,p.depth,v.id,v.type,v.chain,v.depth ORDER BY p.depth,p.id,v.id`,
      [run.id, ...ids, run.options.direction],
    );
    const remaining = new Map(granted.map((g) => [g.node, g.remaining]));
    const shortened = new Set<string>();
    for (const other of neighbors) {
      const cost = other.chain === 'btc' && other.type === 'transaction' ? 0 : 1;
      const depth = Number(other.origin) + cost;
      if (depth < other.depth && !shortened.has(other.id)) {
        shortened.add(other.id);
        await q.rows('UPDATE nodes SET depth=$3,parent=$4,via=$5 WHERE run=$1 AND id=$2', [
          run.id,
          other.id,
          depth,
          other.parent,
          other.via,
        ]);
        await q.rows(
          `UPDATE jobs SET depth=$3 WHERE run=$1 AND node=$2 AND state IN ${openStates}`,
          [run.id, other.id, depth],
        );
      }
      offer(other.id, remaining.get(other.parent)! - cost);
    }
    if (shortened.size)
      await q.rows(
        'UPDATE runs SET graph_revision=graph_revision+1,structure_revision=structure_revision+1 WHERE id=$1',
        [run.id],
      );
  }
}

export async function grantExpansion(q: Conn, run: Run, node: string, depth: number) {
  validateDepth(depth);
  await q.rows(
    'INSERT INTO exploration_requests(run,node,depth) VALUES($1,$2,$3) ON CONFLICT(run,node) DO UPDATE SET depth=excluded.depth WHERE exploration_requests.depth<excluded.depth',
    [run.id, node, depth],
  );
  await q.rows('UPDATE exploration_seeds SET active=1 WHERE run=$1 AND node=$2', [run.id, node]);
  await extendKnown(q, run, node, depth);
  if (await hasPending(q, run.id, true)) await wake(q, run);
  else if (run.status === 'running') await setStatus(q, run.id, 'waiting');
}

export async function rebuildManualFrontier(q: Conn, run: Run) {
  // Zero preserves a page which was already being read when the mode changed.
  await q.rows('DELETE FROM exploration_frontier WHERE run=$1 AND remaining>0', [run.id]);
  const grants = await q.rows<Grant>(
    'SELECT node,depth FROM exploration_requests WHERE run=$1 ORDER BY node',
    [run.id],
  );
  await extendMany(q, run, grants);
}

export async function settleManual(q: Conn, id: string) {
  if (await hasPending(q, id, true)) return true;
  const [r] = await q.rows('SELECT status FROM runs WHERE id=$1', [id]);
  if (r?.status === 'running' || r?.status === 'complete') await setStatus(q, id, 'waiting');
  return false;
}

export async function switchMode(q: Conn, run: Run, mode: ExplorationMode) {
  if (mode !== 'auto' && mode !== 'manual') throw fail('Mode d’exploration invalide.');
  if (run.example) throw fail('Ce dossier de démonstration est figé.');
  if ((run.options.explorationMode ?? 'auto') === mode) return;
  await ensureAvailable(q, run.id);
  await freezePending(q, run.id, false);
  await q.rows('UPDATE runs SET settings=$2,revision=revision+1 WHERE id=$1', [
    run.id,
    JSON.stringify({ ...run.options, explorationMode: mode }),
  ]);
  if (mode === 'manual') {
    await q.rows('DELETE FROM exploration_frontier WHERE run=$1', [run.id]);
    await q.rows(
      `INSERT INTO exploration_frontier(run,node,remaining) SELECT DISTINCT run,node,0 FROM jobs
      WHERE run=$1 AND state='leased' AND token IS NOT NULL AND wake>$2 AND task NOT IN ('verify','repair')`,
      [run.id, Date.now()],
    );
    await rebuildManualFrontier(q, { ...run, options: { ...run.options, explorationMode: mode } });
    if (await settleManual(q, run.id)) await wake(q, run);
  } else {
    await rememberSeed(q, run.id, run.root, true);
    await queue(
      q,
      run.id,
      run.root.id,
      run.root.type === 'transaction' ? 'transaction' : 'history',
      0,
    );
    if (await hasPending(q, run.id, false)) await wake(q, run);
    else if (run.status === 'waiting' || run.status === 'paused') {
      // A manual queue can be exhausted before the user pauses. In that case
      // prepare the final verification now, but keep the explicit pause.
      await wake(q, run);
      await q.rows("DELETE FROM jobs WHERE run=$1 AND id='verify/anchors' AND state='done'", [
        run.id,
      ]);
      await queue(q, run.id, run.root.id, 'verify', 0, {}, 'verify/anchors');
    }
  }
}

export async function addSeed(q: Conn, run: Run, input: string, candidate: string, depth: number) {
  if (run.example) throw fail('Ce dossier de démonstration est figé.');
  validateDepth(depth, true);
  if (
    (await q.rows('SELECT 1 FROM branch_nodes WHERE run=$1 AND node=$2', [run.id, candidate]))
      .length
  )
    throw fail('Cette branche est exclue.');
  const n =
    typeof input === 'string' && resolveInput(input).find((c) => c.node.id === candidate)?.node;
  if (!n) throw fail('Choisir un format et un réseau valides.');
  if (
    run.options.maxNodes !== null &&
    run.nodes >= run.options.maxNodes &&
    !(await q.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [run.id, n.id])).length
  )
    throw fail('Nombre maximal de nœuds atteint.');
  await ensureAvailable(q, run.id);
  await freezePending(q, run.id, false);
  if (
    !(
      await q.rows('SELECT 1 FROM exploration_seeds WHERE run=$1 AND node=$2', [
        run.id,
        run.root.id,
      ])
    ).length
  )
    await rememberSeed(q, run.id, run.root, true);
  await rememberSeed(q, run.id, n, depth > 0);
  await insertNode(q, run.id, n, 0);
  const promoted = await q.rows(
    'UPDATE nodes SET parent=NULL,via=NULL WHERE run=$1 AND id=$2 AND parent IS NOT NULL RETURNING id',
    [run.id, n.id],
  );
  if (promoted.length)
    await q.rows(
      'UPDATE runs SET graph_revision=graph_revision+1,structure_revision=structure_revision+1 WHERE id=$1',
      [run.id],
    );
  if (depth && run.options.explorationMode === 'manual') await grantExpansion(q, run, n.id, depth);
  else if (depth) {
    await queue(q, run.id, n.id, n.type === 'transaction' ? 'transaction' : 'history', 0);
    if (await hasPending(q, run.id, false)) await wake(q, run);
  }
  await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [run.id]);
  return n;
}

export async function rankNeighbor(q: Conn, id: string, node: string, e: Relation) {
  const amount = e.to.id === node ? creditedAmount(e) : e.amount;
  if (
    e.kind !== 'transfer' ||
    !e.asset ||
    e.asset.tokenId !== undefined ||
    !amount ||
    !/^\d+$/.test(amount)
  )
    return;
  const units = amount.replace(/^0+/, '');
  if (!units) return;
  await q.rows(
    `INSERT INTO exploration_ranks(run,node,asset,amount) VALUES($1,$2,$3,$4)
    ON CONFLICT(run,node,asset) DO UPDATE SET amount=excluded.amount
    WHERE (length(excluded.amount),excluded.amount)>(length(exploration_ranks.amount),exploration_ranks.amount)`,
    [id, node, e.asset.id, units],
  );
  await q.rows(
    'INSERT INTO exploration_assets(run,asset,turn) VALUES($1,$2,0) ON CONFLICT DO NOTHING',
    [id, e.asset.id],
  );
}

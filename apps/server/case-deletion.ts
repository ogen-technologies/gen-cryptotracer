import { retirePrimary } from './project-folders.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { CaseDeletion } from '../../packages/core/case-deletion.ts';
import { checkActiveLeases } from './job-leases.ts';
import type { Conn, Store } from './sql.ts';
import { meters, type Meter } from './storage/schema.ts';

// Drain children before their parents. Otherwise deleting one version or node could
// cascade to an unbounded number of rows within one transaction.
const parents = ['nodes', 'gaps', 'sim_investigations', 'simulations', 'sim_versions'];
const tables = [
  'storage_branch_cleanup',
  'storage_purges',
  'project_history',
  ...meters.map((m) => m.name).filter((name) => name !== 'case_exports' && !parents.includes(name)),
  'atlas_dirty',
  'atlas_buckets',
  'atlas_refs',
  'atlas_counts',
  'atlas_shared',
  ...parents,
];
const versions = '(SELECT id FROM sim_versions WHERE run=$1)';
const simulations = '(SELECT id FROM simulations WHERE version IN ' + versions + ')';
const tableKeys = new Map<string, Pick<Meter, 'owner' | 'keys'>>(meters.map(m => [m.name, m]));
for (const [table, keys] of Object.entries({
  project_history: 'key',
  storage_branch_cleanup: 'batch',
  storage_purges: 'sim',
  atlas_dirty: 'a b',
  atlas_buckets: 'a b kind meta',
  atlas_refs: 'a b kind txkey',
  atlas_counts: 'a b kind',
  atlas_shared: 'txkey a b kind',
}))
  tableKeys.set(table, { owner: 'run', keys: keys.split(' ') });
const maxAttempts = 4;
const lock = (db: Store) => db.dialect === 'pg' ? ' FOR UPDATE' : '';

export async function requestDeletion(db: Store, id: string) {
  const found = await db.atomic(async q => {
    // Take the ticket first on a retry, in the same lock order as final cleanup.
    const [existing] = await q.rows('SELECT attempts FROM case_deletions WHERE run=$1' + lock(db), [id]);
    if (existing) {
      if (existing.attempts >= maxAttempts)
        await q.rows('UPDATE case_deletions SET attempts=0,wake=0 WHERE run=$1', [id]);
      return true;
    }
    const [run] = await q.rows('SELECT id,example,role FROM runs WHERE id=$1' + lock(db), [id]);
    if (!run) return false;
    if (run.role==='atlas') throw Object.assign(Error('Utilisez le stockage du projet.'),{statusCode:409});
    if (run.role==='primary') { await retirePrimary(q,id); return false; }
    const inserted = await q.rows(
      'INSERT INTO case_deletions(run,turn) VALUES($1,$2) ON CONFLICT(run) DO NOTHING RETURNING run',
      [id, Date.now()],
    );
    if (!inserted.length) return true;
    if (run.example)
      await q.rows('INSERT INTO seeded_examples(id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
    await q.rows("UPDATE runs SET status='deleting',active_since=NULL,revision=revision+1 WHERE id=$1", [id]);
    // Collectors, profile readers and scenario workers already observe this per-case gate.
    await q.rows("UPDATE storage_cases SET blocked='deleting' WHERE run=$1", [id]);
    return true;
  });
  if (found) checkActiveLeases(db);
  return found;
}

function deletionPhase(stage: string, attempts: number): CaseDeletion['phase'] {
  if (attempts >= maxAttempts) return 'failed';
  if (attempts) return 'retrying';
  if (stage === 'prepare') return 'queued';
  if (stage === 'files' || stage === 'jobs' || stage === 'nodes') return stage;
  if (stage === 'events' || stage === 'receipts') return 'evidence';
  if (stage.startsWith('sim')) return 'scenarios';
  if (stage.startsWith('atlas_')) return 'map';
  return 'data';
}

export async function listDeletions(db: Store): Promise<CaseDeletion[]> {
  const rows = await db.rows(
    'SELECT d.*,r.project,r.name,r.example FROM case_deletions d JOIN runs r ON r.id=d.run ORDER BY r.created DESC,r.id',
  );
  return rows.map(({ run, project, name, example, removed, attempts, stage, cursor }) => {
    const position: Cursor = JSON.parse(cursor);
    return {
      id: run,
      ...(project ? { project } : {}),
      name,
      example: !!example,
      removed: Number(removed),
      phase: deletionPhase(stage, attempts),
      ...(stage === 'sim_results' ? { section: 'results' as const } : {}),
      ...(stage === 'sim_examples' ? { section: 'examples' as const } : {}),
      ...('block' in position && position.end > 0
        ? { tablePercent: Math.floor((100 * position.block) / position.end) }
        : {}),
    };
  });
}

async function reserveUntilDeleted(q: Conn, db: Store, id: string) {
  // Keep the entire logical charge until final commit, without updating the same
  // global quota row on every single receipt, node and edge removed.
  if (db.dialect === 'pg') await q.rows('SELECT id FROM storage_policy WHERE id=1 FOR UPDATE');
  await q.rows('DELETE FROM storage_scan WHERE run=$1', [id]);
  const [reservation] = await q.rows(
    'SELECT COALESCE(SUM(bytes),0) AS bytes FROM storage_units WHERE run=$1',
    [id],
  );
  await q.rows('DELETE FROM storage_units WHERE run=$1', [id]);
  await q.rows("INSERT INTO storage_units(kind,owner,run,bytes) VALUES('case_deletion',$1,$1,$2)", [
    id,
    reservation.bytes,
  ]);
}

type Cursor = string[] | { keys: string[] } | { block: number; end: number };
type Page = { count: number; cursor: Cursor; finished: boolean };

function ownerScope(owner: Meter['owner'], field: string, indexProbe = false) {
  if (owner === 'run') return field + '=$1';
  const owners = owner === 'version' ? versions : simulations;
  return indexProbe ? field + '=ANY(ARRAY' + owners + ')' : field + ' IN ' + owners;
}

// Wide receipts, scenario results and their examples can occupy GiB of TOAST
// storage. Sample about 64 heap pages once per large table. For a dense case,
// visiting neighboring rows also keeps the payload reads local. A final indexed
// pass catches any rows moved by concurrent compaction.
async function chooseWindow(q: Conn, name: string, owner: Meter['owner'], run: string) {
  const [size] = await q.rows("SELECT pg_relation_size($1::regclass)/current_setting('block_size')::int AS blocks", [name]);
  if (size.blocks < 1024) return;
  const [sample] = await q.rows(`SELECT COUNT(*) AS total,
    COUNT(*) FILTER (WHERE ${ownerScope(owner, 'r.' + owner)}) AS owned
    FROM ${name} AS r TABLESAMPLE SYSTEM($2) REPEATABLE(17)`, [run, 6400 / size.blocks]);
  return sample.owned >= 32 && sample.owned >= sample.total / 4
    ? { block: 0, end: Number(size.blocks) } : undefined;
}

async function drainWindow(q: Conn, name: string, owner: Meter['owner'], run: string, limit: number, window: { block: number; end: number }): Promise<Page> {
  const upper = Math.min(window.end, window.block + 64);
  const [row] = await q.rows(`WITH nearby AS MATERIALIZED (
      SELECT ctid AS loc,${owner} AS owner_id FROM ${name} WHERE ctid >= $2::tid AND ctid < $3::tid
    ), erased AS (
      DELETE FROM ${name} WHERE ctid=ANY(ARRAY(
        SELECT n.loc FROM nearby n WHERE ${ownerScope(owner, 'n.owner_id')} LIMIT $4
      )) RETURNING 1
    ) SELECT COUNT(*) AS n FROM erased`, [run, '(' + window.block + ',0)', '(' + upper + ',0)', limit]);
  const block = row.n === limit ? window.block : upper;
  return { count: row.n, cursor: block < window.end ? { block, end: window.end } : { keys: [] }, finished: false };
}

async function drainTable(q: Conn, db: Store, name: string, id: string, limit: number, cursor: Cursor): Promise<Page> {
  const { owner, keys } = tableKeys.get(name)!;
  if (db.dialect === 'sqlite') {
    const page = 'SELECT rowid FROM ' + name + ' WHERE ' + ownerScope(owner, owner) + ' LIMIT $2';
    const rows = await q.rows('DELETE FROM ' + name + ' WHERE rowid IN (' + page + ') RETURNING 1', [id, limit]);
    return { count: rows.length, cursor: [], finished: rows.length < limit };
  }
  const window = Array.isArray(cursor) ? await chooseWindow(q, name, owner, id) : 'block' in cursor ? cursor : undefined;
  if (window) return drainWindow(q, name, owner, id, limit, window);
  // An IN semi-join may walk millions of another case's scenario results for each
  // page. Give PostgreSQL the case's owner IDs as index probes and seek after the
  // committed logical key. Physical locators never survive this statement.
  const scope = ownerScope(owner, owner, true);
  const order = owner === 'run' ? keys : [owner, ...keys];
  const columns = order.join(',');
  const boundary = Array.isArray(cursor) ? cursor : 'keys' in cursor ? cursor.keys : [];
  const after = boundary.length
    ? ' AND (' + columns + ')>(' + boundary.map((_, i) => '$' + (i + 3)).join(',') + ')' : '';
  const [last] = await q.rows<{ n: number; boundary: string[] }>(
    `WITH page AS MATERIALIZED (
      SELECT ctid AS loc,${columns} FROM ${name} WHERE ${scope}${after} ORDER BY ${columns} LIMIT $2
    ), erased AS (
      DELETE FROM ${name} WHERE ctid=ANY(ARRAY(SELECT loc FROM page)) RETURNING 1
    )
    SELECT (SELECT COUNT(*) FROM erased) AS n, ARRAY[${columns}] AS boundary FROM page
    ORDER BY ${order.map(key => key + ' DESC').join(',')} LIMIT 1`,
    [id, limit, ...boundary],
  );
  const count = last?.n ?? 0;
  return { count, cursor: { keys: last?.boundary ?? [] }, finished: count < limit };
}

type ClearExports = (ids: string[]) => Promise<void>;
export async function deletionPage(db: Store, id: string, clearExports: ClearExports) {
  const files = await db.atomic(async q => {
    const [job] = await q.rows('SELECT stage,cursor FROM case_deletions WHERE run=$1' + lock(db), [id]);
    if (!job) return;
    const [run] = await q.rows('SELECT role FROM runs WHERE id=$1',[id]);
    const stages = run.role === 'folder' ? tables.filter(t=>t.startsWith('sim_') || ['simulations','storage_purges','notes','highlights','node_tags'].includes(t)) : tables;
    let stage: string = job.stage;
    if (stage === 'files') {
      const files = await q.rows('SELECT id FROM case_exports WHERE run=$1 ORDER BY updated LIMIT 8', [id]);
      if (files.length) return files.map(row => String(row.id));
      // The parent cascade now has only metadata to remove. It releases the charge
      // and the deletion ticket together. A restart can never report a partial success.
      await q.rows(
        "UPDATE storage_cases SET used=used-COALESCE((SELECT bytes FROM storage_units WHERE run=$1 AND kind='case_deletion'),0) WHERE run=(SELECT project FROM runs WHERE id=$1)",
        [id],
      );
      await q.rows("DELETE FROM storage_units WHERE run=$1 AND kind='case_deletion'", [id]);
      await q.rows('DELETE FROM runs WHERE id=$1', [id]);
      return;
    }
    // Data and cursor commit together. A lost intermediate batch can be replayed.
    // Let PostgreSQL group its WAL flushes on large cases; acceptance and the
    // final removal still use the normal durable commit.
    if (db.dialect === 'pg') await q.rows('SET LOCAL synchronous_commit TO off');
    let removed = 0;
    let cursor: Cursor = JSON.parse(job.cursor);
    if (stage === 'prepare') {
      await reserveUntilDeleted(q, db, id);
      stage = stages[0];
    } else {
      let index = stages.indexOf(stage);
      if (index < 0) throw Error('Unknown case deletion stage: ' + stage);
      const limit = db.dialect === 'pg' ? 768 : 256;
      for (let scanned = 0; scanned < 6 && index < stages.length; scanned++) {
        const page = await drainTable(q, db, stages[index], id, limit, cursor);
        removed = page.count;
        cursor = page.cursor;
        if (!page.finished) break;
        index++;
        cursor = [];
        if (removed) break;
      }
      stage = stages[index] ?? 'files';
    }
    await q.rows('UPDATE case_deletions SET stage=$2,removed=removed+$3,turn=$4,cursor=$5,attempts=0,wake=0 WHERE run=$1',
      [id, stage, removed, Date.now(), JSON.stringify(cursor)]);
  });
  if (!files) return;
  // Keep the file IDs durable until unlink and quota release both succeed.
  await clearExports(files);
  await db.atomic(async q => {
    await q.rows('DELETE FROM case_exports WHERE run=$1 AND id IN (' + files.map((_, i) => '$' + (i + 2)).join(',') + ')', [id, ...files]);
    await q.rows('UPDATE case_deletions SET attempts=0,wake=0,turn=$2 WHERE run=$1', [id, Date.now()]);
  });
}

export function caseDeletionRoutes(api: FastifyInstance, db: Store, route: string,
  exports: { abortRun: (id: string) => void; clear: ClearExports }) {
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let working: Promise<void> | undefined;
  function schedule(ms = 0) {
    if (stopping || working) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      let next = 2500;
      working = (async () => {
        const [job] = await db.rows('SELECT run FROM case_deletions WHERE attempts<$1 AND wake<=$2 ORDER BY turn,run LIMIT 1', [maxAttempts, Date.now()]);
        if (!job) return;
        next = 5;
        try {
          await deletionPage(db, job.run, exports.clear);
        } catch (e) {
          api.log.error(e, 'Case cleanup');
          await db.rows('UPDATE case_deletions SET attempts=attempts+1,wake=$2 WHERE run=$1', [job.run, Date.now() + 2000]);
        }
      })().catch(e => api.log.error(e, 'Case deletion queue')).finally(() => {
        working = undefined;
        schedule(next);
      });
    }, ms);
    timer.unref();
  }
  api.addHook('onReady', async () => { schedule(); });
  api.addHook('onClose', async () => {
    stopping = true;
    clearTimeout(timer);
    await working;
  });
  api.get('/api/v1/case-deletions', () => listDeletions(db));
  api.delete<{ Params: { id: string }; Querystring: { background?: string } }>(route, async (req, reply) => {
    const id = req.params.id;
    if (!(await requestDeletion(db, id))) return reply.code(204).send();
    exports.abortRun(id);
    schedule();
    if (req.query.background === '1' || req.headers.prefer === 'respond-async')
      return reply.code(202).header('Location', '/api/v1/case-deletions').send({ id });
    // Existing API clients expect 204 to mean that both data and files are gone.
    for (;;) {
      const [job] = await db.rows('SELECT attempts FROM case_deletions WHERE run=$1', [id]);
      if (!job) return reply.code(204).send();
      if (job.attempts >= maxAttempts) throw Object.assign(Error('Nettoyage interrompu. Réessayez la suppression.'), { statusCode: 503 });
      await delay(50);
    }
  });
}

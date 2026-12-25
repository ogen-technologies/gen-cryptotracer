import { jobStage, openStates, pendingScope } from './job-scope.ts';
import type { FastifyInstance } from 'fastify';
import type {
  BranchAction,
  CollectionActivity,
  MapSubject,
} from '../../packages/core/supervision.ts';
import type { ExplorationMode, Run } from '../../packages/core/model.ts';
import { defaultBookmarkColor, isBookmarkColor } from '../../packages/core/bookmarks.ts';
import { readBookmarks } from './bookmarks.ts';
import { saveAnnotation } from './project-annotations.ts';
import { isNodeTag, type NodeTag } from '../../packages/core/node-tags.ts';
import { addSeed, grantExpansion, switchMode, validateDepth, wake } from './exploration.ts';
import { getRun, runWithStorage } from './case-store.ts';
import { ensureAvailable } from './storage/capacity.ts';
import { readStorageStatus, storageFields, storageJoins } from './storage/status.ts';
import { storageLabel } from '../../packages/core/storage.ts';
import { queue } from './store.ts';
import { http } from './case-reads.ts';
import { applyAccountNames } from './profile-names.ts';
import type { Conn, Store } from './sql.ts';

type ActiveJob = MapSubject & { point: string; task: string; count: number };
async function activeJobs(q: Conn, id: string, project: boolean) {
  return q.rows<ActiveJob>(`SELECT j.run AS point,n.id,n.value,n.label,n.chain,n.type,n.depth,j.task,COUNT(*) AS count
    FROM jobs j JOIN nodes n ON n.run=j.run AND n.id=j.node JOIN runs r ON r.id=j.run
    WHERE ${project ? 'r.project' : 'j.run'}=$1 AND r.status='running' AND j.state='leased' AND j.token IS NOT NULL AND j.wake>$2
    GROUP BY j.run,n.id,n.value,n.label,n.chain,n.type,n.depth,j.task ORDER BY n.id,n.depth,j.run,j.task`, [id, Date.now()]);
}
function summarizeJobs(rows: ActiveJob[], project: boolean): CollectionActivity {
  const subjects = new Map<string, CollectionActivity['nodes'][number]>();
  let verifying = 0;
  for (const {point, task, count, ...node} of rows) {
    if (task === 'verify') { verifying += Number(count); continue; }
    let entry = subjects.get(node.id);
    if (!entry) {
      entry = { ...node, ...(project ? {homePoint: point} : {}), tasks: [] };
      subjects.set(node.id, entry);
    }
    const job = entry.tasks.find(j => j.task === task);
    if (job) job.count += Number(count);
    else entry.tasks.push({task, count: Number(count)});
  }
  return {nodes: [...subjects.values()], verifying};
}
export async function collectionActivity(q: Conn, run: string) {
  return summarizeJobs(await activeJobs(q, run, false), false);
}
export async function projectCollectionActivity(q: Conn, project: string) {
  const rows = await activeJobs(q, project, true);
  const perPoint = new Map<string, ActiveJob[]>();
  for (const row of rows) {
    const jobs = perPoint.get(row.point);
    if (jobs) jobs.push(row);
    else perPoint.set(row.point,[row]);
  }
  return { ...summarizeJobs(rows,true), points: Object.fromEntries([...perPoint].map(([id,jobs])=>[id,summarizeJobs(jobs,false)])) };
}

const priority: BranchAction = { state: 'priority', reason: 'Branche déjà prioritaire.', canWithdraw: true };
const openJobs = `state IN ${openStates} AND task NOT IN ('verify','repair')`;
async function branch(
  q: Conn,
  run: Run,
  node: string,
  write: boolean,
  depth = 1,
): Promise<BranchAction> {
  const [n] = await q.rows('SELECT depth,type,chain,value FROM nodes WHERE run=$1 AND id=$2', [
    run.id,
    node,
  ]);
  if (!n) throw http(404, 'Nœud absent du dossier.');
  const blocked = (reason: string): BranchAction => ({ state: 'blocked', reason });
  if (run.example) return blocked('Ce dossier de démonstration est figé.');
  if (run.options.explorationMode !== 'manual' &&
    (await q.rows("SELECT 1 FROM jobs WHERE run=$1 AND priority_root=$2 AND state IN ('ready','leased','held','limited') LIMIT 1", [run.id, node])).length)
    return priority;
  if (write) await ensureAvailable(q, run.id);
  else {
    const [storage] = await q.rows(
      `SELECT ${storageFields} FROM runs r ${storageJoins} WHERE r.id=$1`, [run.id],
    );
    if (storage) {
      const { storageIssue, storageScope } = readStorageStatus(storage);
      if (storageIssue) return blocked(storageLabel(storageIssue, storageScope));
    }
  }
  if (run.options.stops.includes(node)) return blocked('Adresse d’arrêt définie dans le dossier.');
  if (run.options.maxDepth !== null && n.depth >= run.options.maxDepth)
    return blocked('Profondeur maximale atteinte depuis la racine.');
  if (n.type === 'script' && (n.chain !== 'btc' || n.value.startsWith('6a')))
    return blocked('Ce script ne possède pas d’historique explorable.');
  if (run.status === 'limited')
    return blocked(run.reason + ' Vérifiez les limites avant la reprise.');
  const covered: BranchAction = {
    state: 'covered',
    reason: 'Branche couverte au bloc de référence du dossier.',
  };
  if (run.options.explorationMode === 'manual') {
    const [existing] = await q.rows(
      'SELECT depth FROM exploration_requests WHERE run=$1 AND node=$2',
      [run.id, node],
    );
    if (!write)
      return {
        state: 'available',
        reason: 'Choisir la profondeur depuis ce nœud.',
        grantedDepth: existing?.depth ?? 0,
      };
    validateDepth(depth);
    if (existing && existing.depth >= depth)
      return { state: 'priority', reason: 'Extension enregistrée.', grantedDepth: existing.depth };
    await grantExpansion(q, run, node, depth);
    await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [run.id]);
    return { state: 'priority', reason: 'Extension enregistrée.', grantedDepth: depth };
  }
  if (write) {
    const activated = await q.rows(
      'UPDATE exploration_seeds SET active=1 WHERE run=$1 AND node=$2 AND active=0 RETURNING node',
      [run.id, node],
    );
    if (activated.length) {
      await queue(q, run.id, node, n.type === 'transaction' ? 'transaction' : 'history', n.depth);
      await wake(q, run);
      run = (await getRun(q, run.id, false))!;
    }
  } else if (
    await q
      .rows('SELECT 1 FROM exploration_seeds WHERE run=$1 AND node=$2 AND active=0', [run.id, node])
      .then((rows) => rows.length)
  )
    return { state: 'available', reason: 'Explorer ce point de départ.' };
  if (run.status === 'complete') return covered;
  if (run.options.maxSeconds !== null) {
    const [clock] = await q.rows('SELECT used_ms,active_since FROM runs WHERE id=$1', [run.id]);
    const elapsed =
      clock.used_ms + (clock.active_since == null ? 0 : Date.now() - clock.active_since);
    if (elapsed >= run.options.maxSeconds * 1000)
      return blocked('Durée maximale atteinte. Ajustez la limite avant la reprise.');
  }
  const whole = node === run.root.id && run.options.maxDepth === null && !run.options.stops.length;
  const args: (string | number)[] = whole ? [run.id] : [run.id, node];
  const bind = (value: string | number) => '$' + args.push(value);
  const ceiling = run.options.maxDepth === null ? '' : bind(run.options.maxDepth);
  const stops = run.options.stops.map(bind);
  const traversable =
    [ceiling && 'n.depth<' + ceiling, stops.length && 'n.id NOT IN (' + stops.join(',') + ')']
      .filter(Boolean)
      .join(' AND ') || 'TRUE';
  // Keep the boundary in the tree to explain stops, but never promote work beyond it.
  const tree = whole
    ? ''
    : `WITH RECURSIVE tree(id,allowed) AS (
    SELECT id,TRUE FROM nodes WHERE run=$1 AND id=$2 UNION
    SELECT n.id,${traversable} FROM nodes n JOIN tree t ON n.parent=t.id WHERE n.run=$1 AND t.allowed) `;
  const scope = whole ? '' : ' AND node IN (SELECT id FROM tree WHERE allowed)';
  const anyMember = whole ? '' : ' AND node IN (SELECT id FROM tree)';
  const pending = 'run=$1 AND ' + openJobs + scope + (ceiling ? ' AND depth<' + ceiling : '');
  const ownArgs: (string | number)[] = [run.id, node];
  const ownDepth =
    run.options.maxDepth === null ? '' : ' AND depth<$' + ownArgs.push(run.options.maxDepth);
  const [own] = await q.rows(
    `SELECT EXISTS(SELECT 1 FROM jobs WHERE run=$1 AND node=$2 AND task NOT IN ('verify','repair')) AS visited,
      EXISTS(SELECT 1 FROM jobs WHERE run=$1 AND node=$2 AND ${openJobs}${ownDepth} AND priority_root IS NULL) AS ready`,
    ownArgs,
  );
  // A completed parent can have unfinished children. Reuse one subtree for all diagnoses.
  if (own.visited && !own.ready) {
    const boundary = whole
      ? ''
      : ` OR (state IN ${openStates} AND node IN (SELECT id FROM tree WHERE NOT allowed))`;
    const [remaining] = await q.rows(
      tree +
        `SELECT
      EXISTS(SELECT 1 FROM jobs WHERE ${pending} AND priority_root IS NULL) AS available,
      EXISTS(SELECT 1 FROM jobs WHERE ${pending} AND priority_root IS NOT NULL) AS promoted,
      EXISTS(SELECT 1 FROM gaps WHERE run=$1${anyMember}) AS gaps,
      EXISTS(SELECT 1 FROM jobs WHERE run=$1${anyMember} AND (state='limited'${boundary})) AS limited`,
      args,
    );
    if (!remaining.available) {
      if (remaining.promoted) return { state: 'priority', reason: 'Ces travaux sont déjà prioritaires sur une autre branche.' };
      if (remaining.gaps)
        return blocked('Une lacune reste à réparer dans la couverture de l’enquête.');
      if (remaining.limited)
        return blocked('Un arrêt ou une limite du dossier bloque la suite de cette branche.');
      return covered;
    }
  }
  if (!write)
    return {
      state: 'available',
      reason:
        run.status === 'running'
          ? 'Donner la priorité aux travaux restants de cette branche.'
          : 'Préparer cette branche pour la prochaine reprise.',
    };
  // Older dossiers can contain a discovered node with no collection job yet.
  if (!own.visited)
    await queue(
      q,
      run.id,
      node,
      n.type === 'transaction' ? 'transaction' : 'history',
      n.depth,
      {},
      undefined,
      node,
    );
  const origin = whole ? bind(node) : '$2';
  await q.rows(
    tree +
      'UPDATE jobs SET priority_root=' +
      origin +
      ' WHERE ' +
      pending +
      ' AND priority_root IS NULL',
    args,
  );
  await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [run.id]);
  return {
    state: 'priority',
    canWithdraw: true,
    reason:
      run.status === 'running'
        ? 'Branche prioritaire dans la file.'
        : 'Branche préparée pour la reprise.',
  };
}

export function supervisionRoutes(api: FastifyInstance, db: Store, path: string) {
  type Req = {
    Params: { id: string };
    Body: {
      node: string;
      enabled?: boolean;
      color?: string;
      tag?: unknown;
      expectedMode?: ExplorationMode;
      depth?: number;
      mode: ExplorationMode;
      input: string;
      candidate: string;
    };
    Querystring: { node?: string; offset?: string; monitoring?: string };
  };
  const requireNode = (node: unknown) => {
    if (typeof node !== 'string' || !node || node.length > 8192)
      throw http(400, 'Identifiant de nœud invalide.');
    return node;
  };
  async function dossier(q: Conn, id: string, lock: boolean) {
    if (lock && db.dialect === 'pg')
      await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [id]);
    const run = await getRun(q, id, false);
    if (!run) throw http(404, 'Dossier inconnu.');
    return run;
  }
  api.get<Req>(path + '/branches', (req) =>
    db.snapshot(async (q) => {
      const run = await dossier(q, req.params.id, false);
      const offset = Number(req.query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw http(400, 'Pagination invalide.');
      const watches = 'SELECT node FROM branch_updates WHERE run=$1 AND minutes>0';
      const [monitoring] = await q.rows('SELECT COUNT(*) AS n FROM (' + watches + ' UNION ALL SELECT node FROM branch_pending_choices WHERE run=$1 AND minutes>0) w', [run.id]);
      const chosen = req.query.monitoring === '1' ? watches :
        'SELECT node FROM exploration_seeds WHERE run=$1 UNION SELECT node FROM exploration_requests WHERE run=$1 UNION ' + watches;
      const manual = run.options.explorationMode === 'manual';
      const stage = jobStage(manual);
      const rows = await q.rows<MapSubject & {active: number | null; granted: number | null}>(
        `WITH chosen AS (${chosen}), branches AS (
      SELECT n.id,n.chain,n.type,n.depth,n.value,n.label,s.active,r.depth AS granted,w.minutes AS "watchMinutes",NULL AS color,n.map_order AS ord,
      (SELECT COUNT(*) FROM jobs j WHERE j.run=$1 AND j.node=n.id AND ${pendingScope(manual)}) AS pending,
      (SELECT ${stage} FROM jobs j WHERE j.run=$1 AND j.node=n.id ORDER BY CASE ${stage} WHEN 'leased' THEN 0 WHEN 'ready' THEN 1 WHEN 'limited' THEN 2 WHEN 'gap' THEN 3 WHEN 'held' THEN 4 ELSE 5 END LIMIT 1) AS stage
      FROM chosen c JOIN nodes n ON n.run=$1 AND n.id=c.node
      LEFT JOIN exploration_seeds s ON s.run=$1 AND s.node=c.node LEFT JOIN exploration_requests r ON r.run=$1 AND r.node=c.node
      LEFT JOIN branch_updates w ON w.run=n.run AND w.node=n.id AND w.minutes>0
      UNION ALL SELECT node,chain,type,0,value,NULL,NULL,NULL,minutes,color,NULL,0,'rediscovery'
      FROM branch_pending_choices WHERE run=$1 ${req.query.monitoring === '1' ? 'AND minutes>0' : ''})
      SELECT * FROM branches ORDER BY CASE WHEN ord IS NULL THEN 1 ELSE 0 END,ord,id LIMIT 26 OFFSET $2`,
        [run.id, offset],
      );
      await applyAccountNames(q, db.dialect, run.id, rows);
      return {
        monitored: Number(monitoring.n),
        items: rows
          .slice(0, 25)
          .map(({ active, granted, ...node }) => ({
            ...node,
            seed: active != null,
            active: !!active,
            grantedDepth: granted,
          })),
        next: rows.length > 25 ? offset + 25 : null,
      };
    }),
  );
  api.get<Req>(path + '/branches/eligibility', (req) =>
    db.snapshot(async (q) =>
      branch(q, await dossier(q, req.params.id, false), requireNode(req.query.node), false),
    ),
  );
  api.post<Req>(path + '/branches/explore', async (req, reply) => {
    const result = await db.atomic(async (q) => {
      const run = await dossier(q, req.params.id, true);
      if (
        req.body?.expectedMode &&
        req.body.expectedMode !== (run.options.explorationMode ?? 'auto')
      )
        throw http(409, 'Le mode a changé. Vérifiez la commande.');
      return branch(q, run, requireNode(req.body?.node), true, req.body?.depth);
    });
    return reply
      .code(result.state === 'priority' ? 202 : 409)
      .send(result.state === 'priority' ? result : { error: result.reason });
  });
  api.delete<Req>(path + '/branches/priority', req => db.atomic(async q => {
    const run = await dossier(q, req.params.id, true);
    if (run.example || run.options.explorationMode === 'manual') throw http(409, 'Le mode a changé. Vérifiez la commande.');
    const node = requireNode(req.query.node);
    if (!(await q.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [run.id, node])).length)
      throw http(404, 'Nœud absent du dossier.');
    // Leased jobs finish normally. Their worker rereads this flag under the same run lock before enqueuing children.
    if ((await q.rows('SELECT 1 FROM jobs WHERE run=$1 AND priority_root=$2 LIMIT 1', [run.id, node])).length) {
      await q.rows('UPDATE jobs SET priority_root=NULL WHERE run=$1 AND priority_root=$2', [run.id, node]);
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [run.id]);
    }
    return { ...(await branch(q, run, node, false)), reason: 'Priorité retirée. Les travaux suivent la file normale.' };
  }));
  api.post<Req>(path + '/mode', async (req, reply) => {
    const start = performance.now();
    let lockMs = 0;
    try {
      await db.atomic(async (q) => {
        if (db.dialect === 'pg') await q.rows("SET LOCAL lock_timeout='1500ms'");
        const beforeLock = performance.now();
        const run = await dossier(q, req.params.id, true).finally(() => {
          lockMs = performance.now() - beforeLock;
        });
        if (run.role === 'primary' && !(await q.rows(
          'SELECT 1 FROM primary_nodes WHERE run=$1 AND enabled=1', [run.id])).length)
          throw http(409, 'Le statut principal a été retiré.');
        const actual = run.options.explorationMode ?? 'auto';
        const { expectedMode, mode } = req.body ?? {};
        if (expectedMode !== undefined && !['manual', 'auto'].includes(expectedMode))
          throw http(400, 'Mode d’exploration invalide.');
        // A lost response can be replayed safely even with the original expected mode.
        if (actual !== mode && expectedMode && actual !== expectedMode)
          throw http(409, 'Le mode a changé. Vérifiez la commande.');
        await switchMode(q, run, mode);
      });
      // Never hold the collector lock while counting the whole visible queue.
      const current = await runWithStorage(db, req.params.id);
      if (!current) throw http(404, 'Dossier inconnu.');
      return current;
    } catch (error) {
      if ((error as { code?: string }).code === '55P03') {
        reply.header('Retry-After', '1');
        throw http(503, 'Ce nœud est occupé. Réessayez dans un instant.');
      }
      throw error;
    } finally {
      reply.header('Server-Timing', `lock;dur=${lockMs.toFixed(1)}, mode;dur=${(performance.now() - start).toFixed(1)}`);
    }
  });
  api.post<Req>(path + '/seeds', (req) =>
    db.atomic(async (q) => {
      const run = await dossier(q, req.params.id, true);
      return addSeed(q, run, req.body?.input, req.body?.candidate, req.body?.depth ?? 0);
    }),
  );
  async function setTag(id: string, node: string, value: NodeTag | null) {
    return db.atomic(async q => {
      const run = await dossier(q, id, true);
      if (run.example) throw http(403, 'Ce dossier de démonstration est figé.');
      if (!(await q.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, node])).length)
        throw http(404, 'Nœud absent du dossier.');
      const {tag, changed} = await saveAnnotation(q,id,node,{kind:'tag',value});
      return { tag: tag && { ...tag, point: id, node }, marksRevision: (run.marksRevision ?? 0) + changed };
    });
  }
  api.put<Req>(path + '/tags', req => {
    const node = requireNode(req.body?.node);
    if (!isNodeTag(req.body.tag)) throw http(400, 'Titre ou couleurs de l’étiquette invalides.');
    return setTag(req.params.id, node, req.body.tag);
  });
  api.delete<Req>(path + '/tags', req => setTag(req.params.id, requireNode(req.query.node), null));
  api.put<Req>(path + '/highlights', async (req) => {
    const node = requireNode(req.body?.node),
      id = req.params.id,
      enabled = req.body.enabled;
    if (typeof enabled !== 'boolean') throw http(400, 'État du repère invalide.');
    const color = req.body.color;
    if (color !== undefined && !isBookmarkColor(color)) throw http(400, 'Couleur de repère invalide.');
    return db.atomic(async (q) => {
      const run = await dossier(q, id, true);
      if (!(await q.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, node])).length)
        throw http(404, 'Nœud absent du dossier.');
      const {changed} = await saveAnnotation(q,id,node,{kind:'mark', value: enabled ? color ?? defaultBookmarkColor : null},color === undefined);
      return { enabled, marksRevision: (run.marksRevision ?? 0) + changed,
        mark: enabled ? (await readBookmarks(q, db.dialect, id, true, node))[0] : undefined };
    });
  });
}

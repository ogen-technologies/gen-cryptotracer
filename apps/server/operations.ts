import { jobStage, manualMode, pendingScope } from './job-scope.ts';
import { branchUpdateRoutes } from './branch-updates.ts';
import { diagnoseExploration, replayPauseReason, type OperationsOverview } from '../../packages/core/supervision.ts';
import { ensureAvailable } from './storage/capacity.ts';
import { readStorageStatus, storageFields, storageJoins } from './storage/status.ts';
import { randomUUID } from 'node:crypto';
import { readReceipt, matchesBlock } from './receipt-data.ts';
import type { FastifyInstance } from 'fastify';
import type { Store } from './sql.ts';
import { getRun, queue } from './store.ts';
import { freezePending } from './simulation/archive.ts';
import { listEnrichments } from './simulation/reads.ts';
import { http } from './case-reads.ts';
import type { Relation } from '../../packages/core/model.ts';

export function pulse(db: Store, service: string, capacity: number) {
  const instance = randomUUID();
  let pending: Promise<unknown> | undefined;
  const update = () => {
    if (!pending)
      pending = db
        .rows(
          'INSERT INTO service_workers(id,service,seen,capacity) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET seen=excluded.seen,capacity=excluded.capacity',
          [instance, service, Date.now(), capacity],
        )
        .catch(() => {})
        .finally(() => {
          pending = undefined;
        });
  };
  void db
    .rows('DELETE FROM service_workers WHERE seen<$1', [Date.now() - 604800000])
    .catch(() => {});
  update();
  const timer = setInterval(update, 5000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
    await db.rows('UPDATE service_workers SET capacity=0 WHERE id=$1', [instance]);
  };
}
export function operationRoutes(api: FastifyInstance, db: Store, path: string) {
  branchUpdateRoutes(api,db,path);
  type Request = {
    Params: { id: string };
    Querystring: { view?: string };
    Body: { node?: string; event?: string; chain?: string; tx?: string };
  };
  api.get<Request>(path + '/operations', async (req) =>
    db.snapshot(async (q) => {
      const id = req.params.id,
        now = Date.now();
      const [r] = await q.rows(
        `SELECT EXISTS(SELECT 1 FROM branch_updates u WHERE u.run=r.id AND u.started>0) AS branch_refresh,
          r.status,r.reason,r.revision,r.example,r.event_count,c.scenario_used,
          r.created,r.last_activity,r.retry_node,${manualMode(q)} AS manual,${storageFields}
         FROM runs r ${storageJoins} WHERE r.id=$1`,
        [id],
      );
      if (!r) throw http(404, 'Dossier inconnu.');
      const services = await q.rows<OperationsOverview['services'][number]>(
        'SELECT service,MAX(seen) AS seen,COUNT(*) FILTER(WHERE seen>$1 AND capacity>0) AS workers,COALESCE(SUM(capacity) FILTER(WHERE seen>$1),0) AS capacity FROM service_workers GROUP BY service',
        [now - 20000],
      );
      const summary = req.query.view === 'summary' || req.query.view === 'overview';
      const pending = pendingScope(!!r.manual);
      const jobs =
        summary || req.query.view === 'queue'
          ? []
          : await q.rows(`SELECT ${jobStage(!!r.manual)} AS state,COUNT(*) AS n FROM jobs j WHERE j.run=$1 GROUP BY 1`, [id]);
      const waits = await q.rows<OperationsOverview['waits'][number]>(
        `SELECT chain,provider,MIN(wake) AS wake,COUNT(*) AS n FROM jobs j WHERE j.run=$1 AND ${pending} AND state<>'leased' AND attempt>0 AND wake>$2 GROUP BY chain,provider ORDER BY wake LIMIT 30`,
        [id, now],
      );
      const [frontier] = await q.rows(
        `SELECT COUNT(*) FILTER(WHERE state<>'leased' AND wake>$2) AS waiting,COUNT(*) FILTER(WHERE state='leased' AND wake>$2) AS leased,
          COUNT(*) FILTER(WHERE wake<=$2) AS ready
         FROM jobs j WHERE j.run=$1 AND ${pending}`,
        [id, now],
      );
      const priorities = summary
        ? []
        : await q.rows(
            `SELECT priority_root AS node,COUNT(*) AS count FROM jobs j WHERE j.run=$1 AND priority_root IS NOT NULL AND ${pending} GROUP BY priority_root ORDER BY priority_root`,
            [id],
          );
      const enrichments = req.query.view === 'summary' ? undefined : await listEnrichments(q, id);
      const capacity = readStorageStatus(r);
      const overview = {
        branchRefresh: !!r.branch_refresh,
        revision: r.revision,
        diagnosis: diagnoseExploration(
          { status: r.status, reason: r.reason, example: !!r.example, events: r.event_count },
          {
            ...capacity,
            services,
            ready: frontier.ready,
            leased: frontier.leased,
            waits,
          },
        ),
        storage: {
          used: r.used,
          limit: r.case_limit,
          ...(r.atlas_id && { atlasUsed: r.atlas_used, atlasLimit: r.atlas_limit }),
          ...(r.budget_id && { projectUsed: r.project_used, projectLimit: r.project_limit }),
          scenarioUsed: r.scenario_used,
          scenarioLimit: Math.floor(r.case_limit / 2),
        },
        ...capacity,
        services,
        waits,
        enrichments,
        ...frontier,
        lastActivity: r.last_activity || r.created,
        hasActivity: r.last_activity != null,
      };
      if (summary) return overview;
      const [sim] = await q.rows(
        'SELECT COUNT(*) AS n,MAX(s.turn) AS seen FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run=$1',
        [id],
      );
      const [work] = await q.rows(
        'SELECT COUNT(*) AS n,COUNT(*) FILTER(WHERE w.token IS NOT NULL AND w.wake>$2) AS active FROM sim_work w JOIN simulations s ON s.id=w.sim JOIN sim_versions v ON v.id=s.version WHERE v.run=$1',
        [id, now],
      );
      return {
        ...overview,
        queue: Object.fromEntries(jobs.map((x) => [x.state, Number(x.n)])),
        priorities,
        branch: r.retry_node,
        simulation: {
          count: Number(sim.n),
          seen: sim.seen,
          pending: Number(work.n),
          active: Number(work.active),
        },
      };
    }),
  );
  api.post<Request>(path + '/branches/retry', async (req, reply) => {
    const id = req.params.id,
      v = req.body ?? {};
    await db.atomic(async (q) => {
      const [current] = await q.rows(
        'SELECT retry_node,retry_job FROM runs WHERE id=$1' +
          (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
        [id],
      );
      const run = await getRun(q, id, false);
      if (!run || run.example) throw http(409, 'Ce dossier ne permet pas de reprise.');
      if (run.status === 'paused' && run.reason === replayPauseReason)
        throw http(409, 'Quittez la relecture avant de reprendre l’exploration.');
      await ensureAvailable(q, id);
      let node = v.node,
        repair: string | null = null;
      if (v.event) {
        const [row] = await q.rows('SELECT payload FROM event_records WHERE run=$1 AND id=$2', [
          id,
          v.event,
        ]);
        if (!row) throw http(404, 'Preuve inconnue.');
        const e: Relation = JSON.parse(row.payload),
          proof = [e.proof, e.counterpart].find((p) => p && p.chain === v.chain && p.tx === v.tx);
        if (!proof) throw http(400, 'La transaction doit appartenir à cette preuve.');
        node = proof === e.proof ? e.from.id : e.to.id;
        const [n] = await q.rows('SELECT depth FROM nodes WHERE run=$1 AND id=$2', [id, node]);
        if (!n) throw http(404, 'Branche inconnue.');
        const [r] = await q.rows('SELECT data FROM receipt_records WHERE run=$1 AND chain=$2 AND tx=$3', [
          id,
          proof.chain,
          proof.tx,
        ]);
        const cached = readReceipt(r?.data, proof.chain, proof.tx);
        if (cached && !cached.gaps?.length && matchesBlock(cached.proof, proof))
          throw http(409, 'Le reçu est déjà disponible.');
        const key = 'repair/' + proof.chain + '/' + proof.tx;
        repair = key;
        await queue(
          q,
          id,
          node,
          'repair',
          n.depth,
          { tx: proof.tx, height: proof.height, blockHash: proof.blockHash },
          key,
        );
        await q.rows(
          "UPDATE jobs SET state='ready',wake=0,attempt=0 WHERE run=$1 AND id=$2 AND state IN ('gap','done','limited')",
          [id, key],
        );
      } else {
        if (typeof node !== 'string') throw http(400, 'Indiquez la branche.');
        const rows = await q.rows(
          "UPDATE jobs SET state='ready',wake=0,attempt=0,reason='',cursor=initial,token=NULL WHERE run=$1 AND node=$2 AND (state IN ('gap','limited') OR (state<>'leased' AND id IN (SELECT job FROM gaps WHERE run=$1 AND node=$2))) RETURNING id",
          [id, node],
        );
        if (!rows.length) throw http(409, 'Aucun travail incomplet à relancer sur cette branche.');
      }
      if (current.retry_node && (current.retry_node !== node || current.retry_job !== repair))
        throw http(409, 'Une autre branche est déjà en reprise.');
      await freezePending(q, id, false);
      if (run.status !== 'running')
        await q.rows(
          "UPDATE runs SET status='running',retry_node=$2,retry_job=$4,active_since=$3,reason='',revision=revision+1 WHERE id=$1",
          [id, node, Date.now(), repair],
        );
    });
    return reply.code(202).send({ scheduled: true });
  });
}

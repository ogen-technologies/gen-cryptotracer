import type { FastifyInstance } from 'fastify';
import type { Store } from '../sql.ts';
import { verifyCapacity } from './capacity.ts';
import { stats, storageError, pauseCapacity } from './usage.ts';
import { branchImpact, applyBranch, editExclusion } from './branches.ts';
import { calculationImpact, queuePurge } from './maintenance.ts';
import { MiB } from './schema.ts';
export function storageRoutes(api: FastifyInstance, db: Store, path: string) {
  type R = {
    Params: { id: string; key: string };
    Body: { mode: string; selection: string[]; digest: string; limitMiB: number; scope?: string };
  };
  const base = path + '/storage';
  async function calculationOwner(run:string,key:string) {
    const [row]=await db.rows(`SELECT v.run FROM runs owner JOIN simulations s ON s.id=$2 JOIN sim_versions v ON v.id=s.version
      JOIN runs folder ON folder.id=v.run WHERE owner.id=$1 AND folder.status<>'deleting'
      AND (owner.id=folder.id OR (owner.role='atlas' AND folder.role='folder' AND owner.project=folder.project))`,[run,key]);
    if(!row) throw storageError('Calcul introuvable.',404);
    return String(row.run);
  }
  api.get<R>(base, (req) => stats(db, req.params.id));
  api.post<R>(base + '/limit', async (req) => {
    const size = req.body?.limitMiB;
    const scope = req.body?.scope ?? 'case';
    if (scope !== 'project' && scope !== 'case') throw storageError('Quota invalide.', 400);
    if (!Number.isSafeInteger(size) || size <= 0 || size > Number.MAX_SAFE_INTEGER / MiB)
      throw storageError('Quota invalide.', 400);
    await db.atomic(async (q) => {
      const target =
        scope === 'project'
          ? (await q.rows('SELECT project FROM runs WHERE id=$1', [req.params.id]))[0]?.project
          : req.params.id;
      if (!target) throw storageError('Projet introuvable.', 404);
      const rows = await q.rows('UPDATE storage_cases SET cap=$2 WHERE run=$1 RETURNING used', [
        target,
        size * MiB,
      ]);
      if (!rows.length) throw storageError('Dossier introuvable.', 404);
      if (rows[0].used >= size * MiB) await pauseCapacity(q, target);
      else await verifyCapacity(q, req.params.id, scope);
    });
    return { ok: true };
  });
  api.post<R>(base + '/resume', async (req) => {
    await db.atomic((q) => verifyCapacity(q, req.params.id));
    return { ok: true };
  });
  api.post<R>(base + '/branches/preview', (req) =>
    db
      .snapshot((q) => branchImpact(q, req.params.id, req.body?.selection, db.dialect))
      .then(({ nodes, ...rest }) => ({ ...rest, count: nodes.length, sample: nodes.slice(0, 40) })),
  );
  api.post<R>(base + '/branches', (req) =>
    applyBranch(db, req.params.id, req.body?.selection, req.body?.digest, req.body?.mode),
  );
  api.post<R>(base + '/branches/:key', async (req) => {
    if (!['restore', 'purge'].includes(req.body?.mode)) throw storageError('Action invalide.', 400);
    await editExclusion(db, req.params.id, req.params.key, req.body.mode === 'purge');
    return { ok: true };
  });
  api.get<R>(base + '/calculations/:key', async req=>{
    const owner=await calculationOwner(req.params.id,req.params.key);
    return db.snapshot(q=>calculationImpact(q,owner,req.params.key));
  });
  api.post<R>(base + '/calculations/:key', async (req, reply) => {
    await queuePurge(db, await calculationOwner(req.params.id,req.params.key), req.params.key, req.body?.digest);
    return reply.code(202).send({ ok: true });
  });
}

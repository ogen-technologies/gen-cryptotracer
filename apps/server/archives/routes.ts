import { projectExportBytes, projectPreview, selectProject, type ExportScope } from './project-selection.ts';
import { atlasId } from '../../../packages/core/projects.ts';
import { authorizedScope } from '../projects.ts';
import { excludedScenarios, selectionBytes } from './selection.ts';
import { exportDir, reserveFile, finishFile } from '../storage/usage.ts';
import { MiB } from '../storage/schema.ts';
import type { FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { Readable } from 'node:stream';
import { prepare, type Work } from './prepare.ts';
import { receiveBackup } from './container.ts';
import { restoreSnapshot } from './snapshot.ts';
import { http } from '../case-reads.ts';
import { getRun } from '../case-store.ts';
import type { Store } from '../sql.ts';
import type { ExportJob, ArchiveKind } from '../../../packages/core/archive.ts';

type Route = {
  Params: { id: string; job: string };
  Body: ExportScope & { points?: string[]; kind: ArchiveKind; notes?: boolean; view?: unknown };
};
export function archiveRoutes(api: FastifyInstance, db: Store, dist: string) {
  const spool = exportDir(db);
  const active = new Map<string, { job: ExportJob; stop: AbortController }>();
  let queue = Promise.resolve();
  const directory = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw http(404, 'Export inconnu.');
    return join(spool, id);
  };
  async function save(j: ExportJob) {
    await db.rows(
      'UPDATE case_exports SET data=$2,updated=$3 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=case_exports.run)',
      [j.id, JSON.stringify(j), Date.now()],
    );
  }
  async function load(run: string, id: string): Promise<ExportJob> {
    const item = active.get(id);
    if (item?.job.run === run) return item.job;
    const [row] = await db.rows('SELECT data,updated FROM case_exports WHERE run=$1 AND id=$2', [
      run,
      id,
    ]);
    if (!row) throw http(404, 'Export introuvable.');
    const j: ExportJob = JSON.parse(row.data);
    if (
      (j.state === 'preparing' && Date.now() - Number(row.updated) > 60_000) ||
      (j.state === 'ready' && !(await stat(join(directory(id), 'download')).catch(() => null)))
    ) {
      j.state = 'failed';
      j.error = 'Préparation interrompue. Relancez un export.';
      await save(j);
    }
    return j;
  }
  async function execute(j: ExportJob, work: Work, signal: AbortSignal) {
    signal.throwIfAborted();
    const ids = work.points ?? [j.run];
    const estimate=work.selection ? await db.snapshot(async q=>projectExportBytes(q,db.dialect,await selectProject(q,(await getRun(q,j.run,false))!.project!,work.selection!))) : await selectionBytes(db,ids);
    work.maxSnapshot = Math.ceil(estimate * 2) + 2 * MiB;
    const templateBytes = work.kind === 'backup' ? 0 : (await stat(work.template)).size;
    const peak = work.maxSnapshot + Math.ceil((work.maxSnapshot * 4) / 3) + templateBytes + MiB;
    work.maxOutput = peak - work.maxSnapshot;
    await reserveFile(db, j.id, j.run, peak, spool);
    await mkdir(work.dir, { mode: 0o700 });
    const progress = (phase: string, rows: number, bytes: number) =>
      Object.assign(j, { phase, rows, bytes });
    if (!db.source) return prepare(db, work, signal, progress);
    return background<Pick<ExportJob, 'name' | 'sha256' | 'bytes'>>(
      { type: 'case-export', work },
      signal,
      progress,
    );
  }
  async function background<T>(
    operation: { type: 'case-export'; work: Work } | { type: 'case-restore'; file: string },
    signal: AbortSignal,
    progress?: (phase: string, rows: number, bytes: number) => void,
  ) {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { ...operation, source: db.source },
    });
    const cancel = () => worker.postMessage('cancel');
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await new Promise<T>((ok, no) => {
        worker.on('message', (m) => {
          if (m.error) no(Object.assign(Error(m.error), { statusCode: m.statusCode }));
          else if (m.result) ok(m.result);
          else progress?.(m.phase, m.rows, m.bytes);
        });
        worker.once('error', no);
        worker.once('exit', () => no(Error('La préparation du dossier a été interrompue.')));
      });
    } finally {
      signal.removeEventListener('abort', cancel);
      await worker.terminate();
    }
  }
  const route = '/api/v1/runs/:id/exports';
  api.get<{ Params: { id: string }; Querystring: { points: string } }>(
    route + '/selection',
    async (req) => {
      const run = await getRun(db, req.params.id, false);
      const scope = await authorizedScope(db, run?.project ?? '', req.query.points?.split(','));
      return excludedScenarios(db, scope.ids);
    },
  );
  const projectPath='/api/v1/projects/:id/exports';
  api.get<{Params:{id:string};Querystring:{folders?:string;wholeMap?:string}}>(projectPath+'/selection',req=>db.snapshot(async q=>{
    const chosen=await selectProject(q,req.params.id,{folders:req.query.folders===undefined?undefined:req.query.folders.split(',').filter(Boolean),wholeMap:req.query.wholeMap==='1'});
    return projectPreview(q,db.dialect,chosen);
  }));
  for (const resource of [route,projectPath]) {
    const projectRoute=resource===projectPath;
    const partition=(id:string)=>projectRoute?atlasId(id):id;
  api.post<Route>(resource, async (req, reply) => {
    if (!['transmission', 'backup'].includes(req.body?.kind))
      throw http(400, 'Choisissez le type de fichier.');
    const owner = await getRun(db, partition(req.params.id), false);
    if (!owner) throw http(404, 'Dossier introuvable.');
    if (!projectRoute && owner.role) throw http(400, 'Choisissez les dossiers ou la carte entière.');
    const selected=projectRoute ? {folders:req.body.folders,wholeMap:req.body.wholeMap} : undefined;
    if(selected) await selectProject(db,req.params.id,selected);
    const scope =
      !projectRoute && (owner.project || req.body.points)
        ? await authorizedScope(db, owner.project ?? '', req.body.points ?? [owner.id])
        : undefined;
    await mkdir(spool, { recursive: true, mode: 0o700 });
    const j: ExportJob = {
      id: randomUUID(),
      run: partition(req.params.id),
      kind: req.body.kind,
      points: scope?.ids,
      state: 'preparing',
      phase: 'En attente',
      rows: 0,
      bytes: 0,
    };
    const stop = new AbortController(),
      work: Work = {
        run: scope?.active ?? j.run, selection:selected,
        points: scope?.ids,
        kind: j.kind,
        notes: req.body.notes === true,
        view: req.body.view,
        template: join(dist, 'portable.html'),
        dir: directory(j.id),
      };
    await db.rows('INSERT INTO case_exports(id,run,data,updated) VALUES($1,$2,$3,$4)', [
      j.id,
      j.run,
      JSON.stringify(j),
      Date.now(),
    ]);
    active.set(j.id, { job: j, stop });
    const heartbeat = setInterval(() => {
      void save(j).catch(() => {});
    }, 15000);
    heartbeat.unref();
    queue = queue
      .then(async () => {
        try {
          const result = await execute(j, work, stop.signal);
          stop.signal.throwIfAborted();
          Object.assign(j, result, { state: 'ready', phase: 'Prêt' });
        } catch (e) {
          j.state = stop.signal.aborted ? 'cancelled' : 'failed';
          j.error = stop.signal.aborted ? 'Préparation annulée.' : (e as Error).message;
        } finally {
          clearInterval(heartbeat);
          await rm(join(work.dir, 'capture.sqlite'), { force: true });
          if (j.state !== 'ready') await rm(work.dir, { force: true, recursive: true });
          await finishFile(db, j.id, j.state === 'ready' ? j.bytes : 0);
          await save(j);
          active.delete(j.id);
        }
      })
      .catch(() => {
        clearInterval(heartbeat);
        active.delete(j.id);
      });
    return reply.code(202).send({ ...j });
  });
  api.get<Route>(resource, async (req) => {
    const rows = await db.rows(
      'SELECT id FROM case_exports WHERE run=$1 ORDER BY updated DESC LIMIT 10',
      [partition(req.params.id)],
    );
    return Promise.all(rows.map((r) => load(partition(req.params.id), r.id)));
  });
  api.get<Route>(resource + '/:job', (req) => load(partition(req.params.id), req.params.job));
  api.delete<Route>(resource + '/:job', async (req) => {
    const j = await load(partition(req.params.id), req.params.job);
    if (j.state === 'preparing') active.get(j.id)?.stop.abort();
    else {
      await rm(directory(j.id), { recursive: true, force: true });
      await db.rows('DELETE FROM case_exports WHERE id=$1 AND run=$2', [j.id, j.run]);
      await finishFile(db, j.id);
    }
    return j;
  });
  api.get<Route>(resource + '/:job/sha256', async (req, reply) => {
    const j = await load(partition(req.params.id), req.params.job);
    if (j.state !== 'ready' || !j.sha256 || !j.name) throw http(409, 'Empreinte indisponible.');
    return reply
      .type('text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="' + j.name + '.sha256"')
      .send(j.sha256 + '  ' + j.name + '\n');
  });
  api.get<Route>(resource + '/:job/download', async (req, reply) => {
    const j = await load(partition(req.params.id), req.params.job);
    if (j.state !== 'ready' || !j.name) throw http(409, 'Export indisponible.');
    reply
      .header('Content-Disposition', 'attachment; filename="' + j.name + '"')
      .header('Content-Length', j.bytes);
    return reply
      .type(
        j.name.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : j.name.endsWith('.zip')
            ? 'application/zip'
            : 'application/octet-stream',
      )
      .send(createReadStream(join(directory(j.id), 'download')));
  });
  }
  api.addContentTypeParser('application/vnd.cryptotracer.backup', (_req, stream, done) =>
    done(null, stream),
  );
  api.post<{ Body: Readable }>('/api/v1/restore', async (req, reply) => {
    if (req.headers['content-type'] !== 'application/vnd.cryptotracer.backup')
      throw http(415, 'Fichier de sauvegarde attendu.');
    await mkdir(spool, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(spool, 'restore-')),
      stop = new AbortController();
    const cancel = () => stop.abort();
    req.raw.once('aborted', cancel);
    try {
      const file = join(dir, 'case.sqlite');
      let reserved = 0;
      await receiveBackup(req.body, file, stop.signal, async (bytes) => {
        if (bytes > reserved) {
          reserved = Math.ceil(bytes / MiB) * MiB;
          await reserveFile(db, dir, null, reserved, spool);
        }
      });
      const result = db.source
        ? await background<{ id: string }>({ type: 'case-restore', file }, stop.signal)
        : await restoreSnapshot(db, file, stop.signal);
      return reply.code(201).send(result);
    } catch (e) {
      throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
    } finally {
      req.raw.off('aborted', cancel);
      await rm(dir, { recursive: true, force: true });
      await finishFile(db, dir);
    }
  });
  api.addHook('onClose', async () => {
    for (const x of active.values()) x.stop.abort();
    await queue;
  });
  return {
    abortRun(run: string) {
      for (const item of active.values()) if (item.job.run === run) item.stop.abort();
    },
    async clear(ids: string[]) {
      for (const id of ids) {
        active.get(id)?.stop.abort();
        await rm(directory(id), { force: true, recursive: true });
        await finishFile(db, id);
      }
    },
  };
}

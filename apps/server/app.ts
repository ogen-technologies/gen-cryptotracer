import { restartPrimary } from './store.ts';
import { runWithStorage, selectedRuns } from './case-store.ts';
import { csvEvent,csvHeader } from './archives/event-csv.ts';
import { writeProjectTable } from './archives/project-table.ts';
import { projectExportBytes, selectProject } from './archives/project-selection.ts';
import { annotationPredicate } from './archives/selection.ts';
import { saveAnnotation } from './project-annotations.ts';
import { ProjectScope } from '../../packages/core/projects.ts';
import { positionPages } from './project-layout.ts';
import {
  getProject,
  projectRoutes,
  authorizedScope,
  projectViewRoute,
  atlasScope,
  type ViewRequest,
} from './projects.ts';
import { projectConnection, projectView } from './project-view.ts';
import {
  reserveFile,
  finishFile,
  capacityMessage,
  storageError,
  exportDir,
} from './storage/usage.ts';
import { MiB } from './storage/schema.ts';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { captureReplay, readFlowRequest, readReplayAsset, replayWindow } from './flow-timeline.ts';
import { capturePairExport, readPoints } from './pair-investigation.ts';
import { replayHoldRoutes } from './replay-holds.ts';
import { mapReader } from './map-reader.ts';
import { open, mkdtemp, rm, mkdir } from 'node:fs/promises';
import { sharedStreams } from './streams.ts';
import { collectionActivity, supervisionRoutes } from './supervision.ts';
import { idleActivity } from '../../packages/core/supervision.ts';
import { caseDeletionRoutes } from './case-deletion.ts';
import { operationRoutes } from './operations.ts';
import { creditedAmount, withheldAmount } from '../../packages/core/money.ts';
import { archiveRoutes } from './archives/routes.ts';
import { selectionBytes } from './archives/selection.ts';
import { caseReads, isRecordRead } from './case-reads.ts';
import { requestAccount } from './profile-worker.ts';
import type { ProfilePart } from '../../packages/core/account-profile.ts';
import Fastify from 'fastify';
import { atlasId } from '../../packages/core/projects.ts';
import { storageRoutes } from './storage/routes.ts';
import { simulationRoutes } from './simulation/routes.ts';
import { createReadStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { registerWebAssets } from './web-assets.ts';
import type { PublicLabel } from '../../packages/core/labels.ts';
import { applyAccountNames } from './profile-names.ts';
import { resolveInput } from '../../packages/core/input.ts';
import { caseNameLimit, type Options, type Relation } from '../../packages/core/model.ts';
import { createRun, control, getRun, listRuns } from './store.ts';
import { sources } from './adapters/base.ts';
import type { Store, Row } from './db.ts';
function http(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}
export function app(db: Store, dist = resolve('dist/web')) {
  const api = Fastify({ logger: false, bodyLimit: 64000, routerOptions: { maxParamLength: 8192 } });
  api.addHook('onRequest', async (req, reply) => {
    const hostname = req.hostname.replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1'].includes(hostname))
      throw http(403, 'Hôte local requis.');
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host)
      throw http(403, 'Origine non autorisée.');
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Frame-Options', 'DENY');
  });
  api.setErrorHandler((err, req, reply) => {
    const e = err as Error & { statusCode?: number };
    const status = e.statusCode || 500;
    if (status === 500) req.log.error({ message: e.message }, 'Erreur locale');
    reply.status(status).send({ error: status === 500 ? 'Erreur du service local.' : e.message });
  });
  const base = '/api/v1',
    route = base + '/runs/:id';
  api.addHook('preHandler', async (req) => {
    const path = req.routeOptions.url;
    if (!path?.startsWith(route + '/') || path === route + '/stream') return;
    const { id } = req.params as { id: string };
    const source = req.method === 'GET' && isRecordRead(path.slice(route.length), req.query as Row) ? db.inspection ?? db : db;
    if (!['GET', 'HEAD'].includes(req.method)) {
      const suffix = path.slice(route.length);
      const [owner] = await source.rows('SELECT r.role,p.enabled FROM runs r LEFT JOIN primary_nodes p ON p.run=r.id WHERE r.id=$1', [id]);
      const storageControl = suffix === '/storage/limit' || suffix === '/storage/resume';
      if (owner?.role === 'primary') {
        if (owner.enabled === 0 && !storageControl && !suffix.startsWith('/replay-holds/')) throw http(409, 'Le statut principal a été retiré.');
        if (['/tags', '/note', '/highlights'].includes(suffix)) throw http(409, 'Choisissez un dossier d’enquête.');
      }
      if ((owner?.role === 'atlas' && !suffix.startsWith('/storage/')) ||
          (owner?.role === 'folder' && !storageControl && !suffix.startsWith('/simulations') && suffix !== '/name'))
        throw http(409, 'Choisissez la commande du projet.');
    }
    if ((await source.rows('SELECT 1 FROM case_deletions WHERE run=$1', [id])).length)
      throw http(404, 'Dossier introuvable.');
  });
  const reader = db.dialect === 'sqlite' && db.source ? mapReader(db.source.file) : undefined;
  if (reader) api.addHook('onClose', () => reader.close());
  const inspector = reader && db.source ? mapReader(db.source.file) : undefined;
  if (inspector) api.addHook('onClose', () => inspector.close());
  projectRoutes(api, db, reader, inspector);
  replayHoldRoutes(api, db, route);
  operationRoutes(api, db, route);
  supervisionRoutes(api, db, route);
  simulationRoutes(api, db, route);
  storageRoutes(api, db, route);
  api.register(async projectStorage=>{
    projectStorage.addHook('preHandler',async req=>{
      const params=req.params as {id:string};
      params.id=atlasId(params.id);
      if(!(await db.rows("SELECT 1 FROM runs WHERE id=$1 AND role='atlas'",[params.id])).length) throw http(404,'Atlas introuvable.');
    });
    storageRoutes(projectStorage,db,'/api/v1/projects/:id/atlas');
  });
  caseDeletionRoutes(api, db, route, archiveRoutes(api, db, dist));
  async function must(id: string, countPending = true) {
    const run = await runWithStorage(db, id, countPending);
    if (!run) throw http(404, 'Dossier introuvable.');
    return run;
  }
  api.get(base + '/health', async () => {
    await db.rows('SELECT 1');
    return { service: 'gen-cryptotracer', status: 'ok', database: db.dialect };
  });
  api.get(base + '/sources', async () => sources(db));
  api.get(base + '/runs', () => listRuns(db));
  api.post<{
    Body: {
      input: string;
      candidate: string;
      name?: string;
      depth?: number;
      options?: Partial<Options>;
    };
  }>(base + '/runs', async (req, reply) => {
    const v = req.body;
    if (typeof v?.input !== 'string') throw http(400, 'Identifiant public requis.');
    const candidates = resolveInput(v.input),
      c = candidates.find((x) => x.node.id === v.candidate);
    if (!c) throw http(400, 'Choisir un format et un réseau valides.');
    try {
      const id = await createRun(db, c.node, v.options, v.name, false, v.depth);
      reply.status(201);
      return await must(id);
    } catch (e) {
      throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
    }
  });
  api.post<{ Params: { id: string }; Body: { options?: Partial<Options>; name?: string } }>(
    route + '/fork',
    async (req, reply) => {
      const source = await must(req.params.id, false);
      try {
        const id = source.role==='primary' ? await restartPrimary(db,source.id,req.body?.options ?? {},req.body?.name) : await createRun(
          db,
          source.root,
          { ...source.options, ...req.body?.options },
          req.body?.name,
          false,
          1,
          source.project,
        );
        return reply.code(201).send(await must(id));
      } catch (e) {
        throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
      }
    },
  );
  api.get<{ Params: { id: string } }>(route, (req) => must(req.params.id));
  api.put<{ Params: { id: string }; Body: { name: string } }>(route + '/name', async (req) => {
    const id = req.params.id,
      value = req.body?.name;
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > caseNameLimit || /[\u0000-\u001f\u007f]/.test(name))
      throw http(400, 'Indiquez un nom de dossier de 1 à 120 caractères sur une ligne.');
    return db.atomic(async (q) => {
      await q.rows(
        "UPDATE runs SET name=$2,revision=revision+1 WHERE id=$1 AND name<>$2 AND example=0 AND status<>'deleting'",
        [id, name],
      );
      const run = await runWithStorage(q, id);
      if (!run) throw http(404, 'Dossier introuvable.');
      if (run.example) throw http(403, 'Le nom du dossier d’exemple est réservé.');
      return run;
    });
  });
  api.post<{ Params: { id: string; action: string }; Body: { options?: Partial<Options> } }>(
    route + '/actions/:action',
    async (req) => {
      const { id, action } = req.params;
      await must(id, false);
      if (action !== 'pause' && action !== 'resume' && action !== 'recheck' && action !== 'limits')
        throw http(400, 'Action inconnue.');
      try {
        const updated = req.body?.options;
        await control(db, id, action, updated);
        return await must(id);
      } catch (e) {
        throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
      }
    },
  );
  async function flowStream(
    pair: boolean,
    dbView: Store,
    id: string,
    query: Row,
    reply: import('fastify').FastifyReply,
    scope?: import('../../packages/core/projects.ts').ProjectScope,
  ) {
    const request = readFlowRequest(query);
    if (pair) readPoints(query);
    else {
      replayWindow(request, query.startAt);
      readReplayAsset(query);
    }
    const out = new PassThrough({ highWaterMark: 131072 }),
      cancel = new AbortController();
    const disconnect = () => {
      cancel.abort();
      out.destroy();
    };
    reply.raw.once('close', disconnect);
    out.once('close', () => {
      cancel.abort();
      reply.raw.off('close', disconnect);
    });
    const line = async (json: string) => {
      cancel.signal.throwIfAborted();
      if (!out.write(json + '\n')) await once(out, 'drain', { signal: cancel.signal });
    };
    const capture = reader
      ? reader.stream(
          pair,
          { id, project: scope?.project, points: scope?.ids, whole:scope?.whole },
          query,
          line,
          cancel.signal,
        )
      : (pair ? capturePairExport : captureReplay)(dbView, id, query, chunk => line(JSON.stringify(chunk)));
    void capture.then(
      () => out.end(),
      (e) => out.destroy(e),
    );
    return reply.type('application/x-ndjson').header('Cache-Control', 'no-store').send(out);
  }
  for (const suffix of ['/flows/replay', '/flows/pair/export']) {
    const pair = suffix === '/flows/pair/export';
    api.get<{ Params: { id: string }; Querystring: Row }>(route + suffix, (req, reply) =>
      flowStream(pair, db, req.params.id, req.query, reply));
    api.get<ViewRequest>('/api/v1/projects/:project/atlas' + suffix, async (req, reply) => {
      const points = req.query.capturePoints;
      const current = await atlasScope(db, req.params.project);
      const captured = current.active !== atlasId(current.project) && typeof points === 'string'
        ? await authorizedScope(db, req.params.project, points.split(',')) : undefined;
      const scope = captured ? new ProjectScope(captured.project, captured.active, captured.ids, true) : current;
      return flowStream(pair, projectView(db, scope), scope.active, req.query, reply, scope);
    });
    api.get<ViewRequest>(projectViewRoute + suffix, async (req, reply) => {
      const scope = await authorizedScope(db, req.params.project, req.params.points.split(','));
      return flowStream(pair, projectView(db, scope), scope.active, req.query, reply, scope);
    });
  }
  const recordReads = db.inspection && caseReads(db.inspection);
  for (const [suffix, read] of caseReads(db))
    api.get<{ Params: { id: string }; Querystring: Row }>(route + suffix, async (req, reply) => {
      const nodeRead = isRecordRead(suffix, req.query);
      const worker = nodeRead ? inspector : reader;
      if (
        worker && (nodeRead ||
        [
          '/graph',
          '/graph/dates',
          '/flows',
          '/flows/pair',
          '/flows/pair/activity',
          '/flows/pair/common',
          '/flows/time',
          '/flows/timeline',
          '/connections',
        ].includes(suffix))
      )
        return reply
          .type('application/json')
          .send(await worker.read(suffix, req.params, req.query));
      return (nodeRead && recordReads ? recordReads.get(suffix)! : read)(req);
    });
  api.post<{
    Params: { id: string };
    Body: { node: string; part: ProfilePart; refresh?: boolean };
  }>(route + '/profile', async (req, reply) => {
    const body = req.body;
    if (
      !body ||
      typeof body.node !== 'string' ||
      !['identity', 'assets'].includes(body.part) ||
      (body.refresh !== undefined && typeof body.refresh !== 'boolean')
    )
      throw http(400, 'Demande de fiche invalide.');
    await requestAccount(db, req.params.id, body.node, body.part, body.refresh === true);
    return reply.code(202).send({ accepted: true });
  });
  api.put<{ Params: { id: string }; Body: { node: string; body: string } }>(
    route + '/note',
    async (req) => {
      const v = req.body,
        id = req.params.id;
      if (typeof v?.node !== 'string' || typeof v.body !== 'string' || v.body.length > 12000)
        throw http(400, 'Note invalide.');
      await db.atomic(async (q) => {
        if (!(await q.rows('SELECT id FROM nodes WHERE run=$1 AND id=$2', [id, v.node])).length)
          throw http(404, 'Adresse inconnue.');
        await saveAnnotation(q,id,v.node,{kind:'note',value:v.body});
      });
      return { saved: true };
    },
  );
  const runStream = sharedStreams(api, 400);
  api.get<{ Params: { id: string } }>(route + '/stream', (req, reply) => {
    const id = req.params.id;
    let cached: Awaited<ReturnType<typeof getRun>>;
    return runStream(id, reply, () =>
      db.snapshot(async (q) => {
        const [row] = await q.rows("SELECT revision FROM runs WHERE id=$1 AND status<>'deleting'", [
          id,
        ]);
        if (!row) return;
        if (cached?.revision !== row.revision) cached = await runWithStorage(q, id);
        if (!cached) return;
        const activity =
          cached.status === 'running' ? await collectionActivity(q, id) : idleActivity;
        if (activity.nodes.length) await applyAccountNames(q, db.dialect, id, activity.nodes);
        return {
          key: String(cached.revision),
          id: cached.revision,
          data: cached,
          activity: { key: JSON.stringify(activity), data: activity },
        };
      }),
    );
  });
  for (const projectTable of [false,true]) api.get<{
    Params: { id: string; format: string };
    Querystring: { points?: string; notes?: string; wholeMap?:string; folders?:string };
  }>(projectTable ? '/api/v1/projects/:id/exports/table/:format' : route + '/export/:format', async (req, reply) => {
    const owner = await must(projectTable?atlasId(req.params.id):req.params.id);
    if (!projectTable && owner.role) throw http(400, 'Choisissez les dossiers ou la carte entière.');
    const scope =
      req.query.points !== undefined
        ? await authorizedScope(db, owner.project ?? '', req.query.points?.split(',') ?? [owner.id])
        : undefined;
    const r = scope ? await must(scope.active) : owner,
      format = req.params.format;
    if (!['json', 'csv'].includes(format)) throw http(400, 'Format inconnu.');
    const spool = exportDir(db);
    await mkdir(spool, { recursive: true });
    const dir = await mkdtemp(join(spool, 'atlas-table-')),
      file = join(dir, 'download');
    reply
      .header(
        'Content-Disposition',
        'attachment; filename="cryptotracer-' + r.id + '.' + format + '"',
      )
      .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json');
    try {
      const ids = scope?.ids ?? [r.id];
      const bytes=projectTable ? await db.snapshot(async q=>projectExportBytes(q,db.dialect,await selectProject(q,req.params.id,{folders:req.query.folders?.split(',').filter(Boolean),wholeMap:req.query.wholeMap==='1'}))) : await selectionBytes(db,ids);
      const maximum = bytes * 4 + MiB;
      await reserveFile(db, dir, r.id, maximum, dir);
      let written = 0;
      const handle = await open(file, 'wx', 0o600);
      const pieces: string[] = [];
      let length = 0;
      const flush = async () => {
        if (pieces.length) {
          const part = pieces.join('');
          written += Buffer.byteLength(part);
          if (written > maximum) throw storageError(capacityMessage);
          await handle.writeFile(part);
          pieces.length = 0;
          length = 0;
        }
      };
      const push = async (chunk: string) => {
        if (reply.raw.destroyed) throw Error('Export fermé.');
        pieces.push(chunk);
        length += chunk.length;
        if (length >= 131072) await flush();
      };
      try {
        await (db.isolatedSnapshot ?? db.snapshot)(async (source) => {
          if(projectTable) {
            const chosen=await selectProject(source,req.params.id,{folders:req.query.folders?.split(',').filter(Boolean),wholeMap:req.query.wholeMap==='1'});
            return writeProjectTable(source,db.dialect,chosen,format,req.query.notes==='1',push);
          }
          if (scope) await authorizedScope(source, scope.project, scope.ids);
          const q = scope ? projectConnection(source, db.dialect, scope) : source;
          const fixed = await getRun(q, r.id);
          if (format === 'json') {
            if (scope) {
              const project = await getProject(source, scope.project);
              const points = await selectedRuns(source, scope.ids, false);
              await push(
                '{"schema":2,"project":' +
                  JSON.stringify(project) +
                  ',"points":' +
                  JSON.stringify(points) +
                  ',"run":' +
                  JSON.stringify(fixed),
              );
              await push(',"positions":[');
              let firstPosition=true;
              for await(const rows of positionPages(source,project.id,scope.ids)) {
                await push((firstPosition?'':',')+rows.map(row=>JSON.stringify(row)).join(','));
                firstPosition=false;
              }
              await push(']');
              await push(',"layers":[');
              for (const [index, id] of scope.ids.entries()) {
                await push((index ? ',' : '') + '{"point":' + JSON.stringify(id));
                for (const [key, cols, table] of [
                  ['nodes', 'id,depth,parent,via', 'nodes'],
                  ...(req.query.notes === '1'
                    ? [
                        ['notes', 'node AS id,body', 'notes'],
                        ['highlights', 'node AS id,color', 'highlights'],
                        ['tags', 'node AS id,title,foreground,background', 'node_tags'],
                      ]
                    : []),
                ]) {
                  await push(',"' + key + '":[');
                  let cursor = '';
                  for (;;) {
                    const column = key === 'nodes' ? 'id' : 'node';
                    const rows = await source.rows(
                      'SELECT ' +
                        cols +
                        ' FROM ' +
                        table +
                        ' WHERE run=$1 AND ' +
                        column +
                        '>$2' + annotationPredicate(table,scope.ids.map((_,i)=>'$'+(i+3)).join(',')) + ' ORDER BY ' +
                        column +
                        ' LIMIT 512',
                      key === 'nodes' ? [id,cursor] : [id,cursor,...scope.ids],
                    );
                    if (!rows.length) break;
                    for (const row of rows) {
                      await push((cursor ? ',' : '') + JSON.stringify(row));
                      cursor = row.id;
                    }
                  }
                  await push(']');
                }
                await push('}');
              }
              await push(']');
            } else await push('{"schema":1,"run":' + JSON.stringify(fixed));
            const parts = [
              { name: 'nodes', table: 'node_records', keys: ['id'] },
              { name: 'profileSnapshots', table: 'profile_snapshots', keys: ['node', 'part'] },
              { name: 'holdings', table: 'profile_assets', keys: ['node', 'id'] },
              { name: 'notes', table: 'notes', keys: ['node'] },
              { name: 'highlights', table: 'highlights', keys: ['node'] },
              ...(!scope && (req.query.notes === '1' || (!r.project && req.query.notes !== '0'))
                ? [{ name: 'tags', table: 'node_tag_records', keys: ['node'] }] : []),
              { name: 'gaps', table: 'gaps', keys: ['job', 'reason'] },
              { name: 'events', table: 'event_records', keys: ['id'] },
              { name: 'frontier', table: 'jobs', keys: ['id'] },
            ];
            for (const part of parts) {
              if (scope && ['notes', 'highlights'].includes(part.name)) continue;
              const columns = part.name === 'frontier' ? 'id,node,task,depth,state,reason'
                : part.name === 'tags' ? 'node,title,foreground,background' : '*';
              const condition = part.name === 'frontier' ? " AND state<>'done'" : '';
              const order = part.keys.join(',');
              await push(',"' + part.name + '":[');
              let cursor: string[] = [];
              let first = true;
              while (true) {
                const boundary = cursor.length
                  ? ' AND (' +
                    order +
                    ')>(' +
                    part.keys.map((_, i) => '$' + (i + 2)).join(',') +
                    ')'
                  : '';
                const rows = await q.rows<Row & { id: string }>(
                  'SELECT ' +
                    columns +
                    ' FROM ' +
                    part.table +
                    ' WHERE run=$1' +
                    condition +
                    boundary +
                    ' ORDER BY ' +
                    order +
                    ' LIMIT 1000',
                  [r.id, ...cursor],
                );
                if (!rows.length) break;
                const attributions = part.name === 'nodes' ? new Map<string, PublicLabel>() : undefined;
                if (attributions)
                  await applyAccountNames(q, db.dialect, r.id, rows, true, {
                    pageBounds: [rows[0].id, rows.at(-1)!.id], attributions,
                  });
                for (const row of rows) {
                  const { run: _, ...fields } = row;
                  if (part.name === 'nodes') {
                    const label = attributions?.get(row.id);
                    if (label) {
                      fields.publicLabel = label;
                      fields.label ||= label.name;
                    }
                  }
                  await push(
                    (first ? '' : ',') +
                      JSON.stringify(
                        part.name === 'events'
                          ? {
                              ...JSON.parse(row.payload),
                              ...(scope ? { pointIds: row.point_ids?.split(',') ?? [r.id] } : {}),
                            }
                          : part.name === 'holdings' || part.name === 'profileSnapshots'
                            ? { node: row.node, part: row.part, ...JSON.parse(row.data) }
                            : fields,
                      ),
                  );
                  first = false;
                }
                cursor = part.keys.map((k) => rows.at(-1)![k]);
              }
              await push(']');
            }
            await push('}');
          } else {
            await push(
              csvHeader(!!scope),
            );
            let key = '';
            while (true) {
              const rows = await q.rows(
                'SELECT ' +
                  (scope && scope.ids.length > 1 ? 'point_ids,' : '') +
                  'id,payload FROM event_records WHERE run=$1 AND id>$2 ORDER BY id LIMIT 1000',
                [r.id, key],
              );
              if (!rows.length) break;
              for (const row of rows) {
                const e: Relation = JSON.parse(row.payload);
                await push(csvEvent(e,scope ? row.point_ids ?? r.id : undefined));
                key = row.id;
              }
            }
          }
        });
        await flush();
      } finally {
        await handle.close();
      }
      const stream = createReadStream(file);
      stream.once(
        'close',
        () =>
          void rm(dir, { recursive: true, force: true })
            .then(() => finishFile(db, dir))
            .catch(() => {}),
      );
      return reply.send(stream);
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      await finishFile(db, dir);
      throw e;
    }
  });
  registerWebAssets(api, dist);
  return api;
}

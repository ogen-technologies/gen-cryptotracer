import { storageFields, storageJoins, readStorageStatus } from './storage/status.ts';
import { createAtlas } from './atlas-storage.ts';
import { atlasId } from '../../packages/core/projects.ts';
import { folderRoutes, folderList, validName } from './project-folders.ts';
import { requestAccount } from './profile-worker.ts';
import type { ProfilePart } from '../../packages/core/account-profile.ts';
import { sharedStreams } from './streams.ts';
import { projectCollectionActivity } from './supervision.ts';
import { idleActivity } from '../../packages/core/supervision.ts';
import { nodeAnnotations, editAnnotations } from './project-annotations.ts';
import { readPositions, writePositions } from './project-layout.ts';
import type { LayoutEdit } from '../../packages/core/project-layout.ts';
import { seedChoices } from './simulation/seeds.ts';
import { archived, folderScenario } from './simulation/reads.ts';
import { suggestions } from './simulation/suggestions.ts';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { caseNameLimit, type Options, type Vertex } from '../../packages/core/model.ts';
import { resolveInput } from '../../packages/core/input.ts';
import { ProjectScope, type Project, type ProjectDetail } from '../../packages/core/projects.ts';
import { pendingJobs } from './job-scope.ts';
import { getRun, runFromRow, runWithStorage } from './case-store.ts';
import { caseReads, http, isRecordRead } from './case-reads.ts';
import { createRun } from './store.ts';
import { projectView } from './project-view.ts';
import type { Conn, Row, Store } from './sql.ts';

export async function getProject(
  q: Conn,
  id: string,
): Promise<Project & Pick<ProjectDetail, 'layoutRevision' | 'membershipRevision'>> {
  const [project] = await q.rows<ProjectDetail>(
    'SELECT id,name,created,layout_revision AS "layoutRevision",membership_revision AS "membershipRevision" FROM projects WHERE id=$1',
    [id],
  );
  if (!project) throw http(404, 'Projet introuvable.');
  return project;
}
export async function getPoints(q: Conn, project: string) {
  return (
    await q.rows(
      `SELECT r.*,${pendingJobs(q)} AS pending,${storageFields} FROM runs r ${storageJoins} WHERE r.project=$1 AND r.status<>'deleting' AND r.role IN ('legacy','primary') AND NOT EXISTS(SELECT 1 FROM primary_nodes n WHERE n.run=r.id AND n.enabled=0) ORDER BY r.created,r.id`,
      [project],
    )
  ).map(runFromRow);
}
export async function authorizedScope(q: Conn, project: string, ids: unknown) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string'))
    throw http(400, 'Sélection de points invalide.');
  let scope: ProjectScope;
  try {
    scope = new ProjectScope(project, ids[0], ids);
  } catch {
    throw http(400, 'Sélection de points invalide.');
  }
  const slots = scope.ids.map((_, i) => '$' + (i + 2));
  if (
    (
      await q.rows(
        `SELECT id FROM runs WHERE project=$1 AND status<>'deleting' AND id IN (${slots})`,
        [project, ...scope.ids],
      )
    ).length !== scope.ids.length
  )
    throw http(404, 'Point absent du projet.');
  return scope;
}
export async function atlasScope(q: Conn, project: string) {
  if ((await q.rows("SELECT 1 FROM runs WHERE project=$1 AND id=$2 AND role='atlas'",[project,atlasId(project)])).length)
    return new ProjectScope(project,atlasId(project),[],true);
  const ids = (
    await q.rows(
      "SELECT id FROM runs WHERE project=$1 AND status<>'deleting' ORDER BY created,id",
      [project],
    )
  ).map((p) => String(p.id));
  if (!ids.length) throw http(404, 'Le projet ne contient aucun point.');
  return new ProjectScope(project, ids[0], ids, true);
}
export const projectViewRoute = '/api/v1/projects/:project/views/:points';
export type ViewRequest = { Params: { project: string; points: string }; Querystring: Row };
export function projectRoutes(
  api: FastifyInstance,
  db: Store,
  reader?: ReturnType<typeof import('./map-reader.ts').mapReader>,
  inspector?: typeof reader,
) {
  const handlers = new Map<string, ReturnType<typeof caseReads>>();
  const base = '/api/v1/projects';
  folderRoutes(api,db,base);
  async function detail(q: Conn, project: string): Promise<ProjectDetail> {
    const info = await getProject(q, project);
    const points = await getPoints(q, project);
    const atlas = await runWithStorage(q, atlasId(project), false);
    if (!atlas) return { ...info, points };
    const retired = await q.rows(
      'SELECT r.id,r.name,r.root FROM primary_nodes p JOIN runs r ON r.id=p.run WHERE p.project=$1 AND p.enabled=0 ORDER BY r.created,r.id',
      [project],
    );
    return {
      ...info, points, atlas, primaryNodes: points, folders: await folderList(q, project),
      retiredNodes: retired.map((r) => ({ id: r.id, name: r.name, root: JSON.parse(r.root) })),
    };
  }
  type P = { Params: { project: string } };
  api.get(base, () =>
    db.rows(`SELECT p.id,p.name,p.created,COUNT(r.id) AS points FROM projects p
    LEFT JOIN runs r ON r.project=p.id AND r.status<>'deleting' AND r.role IN ('primary','legacy') AND NOT EXISTS(SELECT 1 FROM primary_nodes n WHERE n.run=r.id AND n.enabled=0) GROUP BY p.id,p.name,p.created ORDER BY p.created DESC,p.id`),
  );
  api.post<{ Body: { name: string } }>(base, async (req, reply) => {
    const project = { id: randomUUID(), name: validName(req.body?.name), created: Date.now() };
    const result=await db.atomic(async q=>{
      await q.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,$3)',[project.id,project.name,project.created]);
      await createAtlas(q,project.id);
      return detail(q,project.id);
    });
    return reply.code(201).send(result);
  });
  api.get<P>(base+'/:project',req=>db.snapshot(q=>detail(q,req.params.project)));
  api.get<P>(base+'/:project/primary-nodes',req=>getPoints(db,req.params.project));
  const stream = sharedStreams(api, 900);
  api.get<P>(base + '/:project/stream', (req, reply) => {
    const project = req.params.project;
    let last = '',
      current: ProjectDetail;
    return stream(project, reply, () =>
      db.snapshot(async (q) => {
        const info = await getProject(q, project);
        const revisions = await q.rows(
          `SELECT r.id,r.revision,r.graph_revision,r.structure_revision,r.marks_revision,${storageFields}
            FROM runs r ${storageJoins} WHERE r.project=$1 AND r.status<>'deleting' ORDER BY r.created,r.id`,
          [project],
        );
        const key = JSON.stringify([
          info.name,
          info.membershipRevision,
          info.layoutRevision,
          revisions.map(r => [r.id, r.revision, r.graph_revision, r.structure_revision, r.marks_revision, readStorageStatus(r)]),
        ]);
        if (key !== last) {
          current = await detail(q,project);
          last = key;
        }
        const activity = current.points.some((p) => p.status === 'running')
          ? await projectCollectionActivity(q, project)
          : idleActivity;
        return { key, data: current, activity: { key: JSON.stringify(activity), data: activity } };
      }),
    );
  });
  api.post<P & { Body: { node: string; part: ProfilePart; refresh?: boolean } }>(
    base + '/:project/atlas/profile',
    async (req, reply) => {
      const v = req.body;
      if (
        !v ||
        typeof v.node !== 'string' ||
        !['assets', 'identity'].includes(v.part) ||
        (v.refresh !== undefined && typeof v.refresh !== 'boolean')
      )
        throw http(400, 'Demande de fiche invalide.');
      await requestAccount(db, req.params.project, v.node, v.part, v.refresh === true, true);
      return reply.code(202).send({ accepted: true });
    },
  );
  api.get<P & { Querystring: { node: string } }>(base + '/:project/atlas/annotations', (req) =>
    nodeAnnotations(db.inspection ?? db, req.params.project, req.query.node),
  );
  api.get<{ Params: { project: string; sim: string }; Querystring: { event: string } }>(
    base + '/:project/atlas/simulations/:sim/proof', (req) => (db.inspection ?? db).snapshot(async q => {
      const owner = await folderScenario(q, atlasId(req.params.project), req.params.sim);
      return archived(q, owner.version, req.query.event);
    }),
  );
  api.put<P & { Body: Parameters<typeof editAnnotations>[2] }>(
    base + '/:project/atlas/annotations',
    (req) => editAnnotations(db, req.params.project, req.body),
  );
  api.get<P>(base + '/:project/atlas/positions', (req) =>
    db.snapshot((q) => readPositions(q, req.params.project)),
  );
  api.put<P & { Body: LayoutEdit }>(
    base + '/:project/atlas/positions',
    { bodyLimit: 16 * 1024 * 1024 },
    (req) => writePositions(db, req.params.project, req.body),
  );
  api.put<P & { Body: { name: string } }>(base + '/:project/name', async (req) => {
    if (req.params.project === 'atlas-example')
      throw http(403, 'Le projet d’exemple est en lecture seule.');
    const name=validName(req.body?.name);
    return db.atomic(async q=>{
      const [row]=await q.rows('UPDATE projects SET name=$2,membership_revision=membership_revision+1 WHERE id=$1 RETURNING id,name,created',[req.params.project,name]);
      if(!row) throw http(404,'Projet introuvable.');
      await q.rows("UPDATE runs SET name=$2,revision=revision+1 WHERE id=$1 AND role='atlas'",[atlasId(req.params.project),name]);
      return row;
    });
  });
  for (const resource of ['points','primary-nodes']) api.post<
    P & {
      Body: {
        node?:string;
        input: string;
        candidate: string;
        name?: string;
        depth?: number;
        options?: Partial<Options>;
      };
    }
  >(base + '/:project/'+resource, async (req, reply) => {
    await getProject(db, req.params.project);
    if (req.params.project === 'atlas-example')
      throw http(403, 'Le projet d’exemple est en lecture seule.');
    const v = req.body;
    const [known] = typeof v?.node==='string' ? await db.rows<Vertex>('SELECT id,chain,type,value,label FROM node_records WHERE run=$1 AND id=$2',[atlasId(req.params.project),v.node]) : [];
    const candidate = known ? {node:known} : typeof v?.input === 'string' && resolveInput(v.input).find((c) => c.node.id === v.candidate);
    if (!candidate) throw http(400, 'Choisir un format et un réseau valides.');
    try {
      const id = await createRun(
        db,
        candidate.node,
        v.options,
        v.name,
        false,
        v.depth,
        req.params.project,
      );
      const point = await db.snapshot(async (q) => ({
        ...(await runWithStorage(q, id)),
        membershipRevision: (await getProject(q, req.params.project)).membershipRevision,
      }));
      return reply.code(201).send(point);
    } catch (e) {
      throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
    }
  });
  for (const route of [projectViewRoute, base + '/:project/atlas']) {
    const resolve = (req: { params: ViewRequest['Params'] }, source = db) =>
      req.params.points
        ? authorizedScope(source, req.params.project, req.params.points.split(','))
        : atlasScope(source, req.params.project);
    for (const name of ['seeds', 'suggestions'])
      api.get<ViewRequest>(route + '/simulations/' + name, async (req) => {
        const scope = await resolve(req);
        const view = projectView(db, scope);
        return name === 'seeds'
          ? seedChoices(view, (await getRun(view, scope.active))!, req.query)
          : suggestions(view, scope.active, Math.max(0, Number(req.query.cursor) || 0));
      });
    for (const suffix of caseReads(db).keys())
      api.get<ViewRequest>(route + suffix, async (req, reply) => {
        const nodeReader = isRecordRead(suffix, req.query);
        const source = nodeReader ? db.inspection ?? db : db;
        const scope = await resolve(req, source);
        const worker = nodeReader ? inspector : reader;
        if (
          worker &&
          (nodeReader ||
            [
              '/graph',
              '/graph/dates',
              '/flows',
              '/flows/assets',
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
            .send(
              await worker.read(
                suffix,
                { id: scope.active, project: scope.project, points: scope.ids, whole: scope.whole },
                req.query,
              ),
            );
        const key = route + scope.path + (nodeReader ? '/record' : '');
        let routes = handlers.get(key);
        if (!routes) {
          routes = caseReads(projectView(source, scope), true, true, scope.whole);
          if (handlers.size >= 4) handlers.delete(handlers.keys().next().value!);
          handlers.set(key, routes);
        }
        const read = routes.get(suffix)!;
        return read({ params: { id: scope.active }, query: req.query });
      });
  }
}

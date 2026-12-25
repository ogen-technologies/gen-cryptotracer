import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { caseNameLimit, defaults } from '../../packages/core/model.ts';
import { atlasId, type InvestigationFolder } from '../../packages/core/projects.ts';
import { emptyRoot } from './atlas-storage.ts';
import { http } from './case-reads.ts';
import { requestDeletion } from './case-deletion.ts';
import { checkActiveLeases } from './job-leases.ts';
import { runWithStorage } from './case-store.ts';
import { control, pauseRun } from './store.ts';
import type { Conn, Store } from './sql.ts';

export function validName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > caseNameLimit || /[\u0000-\u001f\u007f]/.test(name))
    throw http(400, 'Indiquez un nom de 1 à 120 caractères sur une ligne.');
  return name;
}
export async function folderList(q: Conn, project: string): Promise<InvestigationFolder[]> {
  const rows = await q.rows(
    `SELECT f.id,r.name,f.visible,r.revision,n.node FROM folders f JOIN runs r ON r.id=f.id
    LEFT JOIN folder_nodes n ON n.folder=f.id WHERE f.project=$1 AND r.status<>'deleting' ORDER BY r.created,f.id,n.node`,
    [project],
  );
  const folders = new Map<string, InvestigationFolder>();
  for (const r of rows) {
    const folder: InvestigationFolder = folders.get(r.id) ?? {
      id: r.id,
      name: r.name,
      visible: !!r.visible,
      revision: r.revision,
      nodes: [],
    };
    if (r.node) folder.nodes.push(r.node);
    folders.set(r.id, folder);
  }
  return [...folders.values()];
}
export async function createFolder(q: Conn, project: string, name: string) {
  const id = randomUUID();
  await q.rows(
    "INSERT INTO runs(id,project,name,role,root,settings,status,created) VALUES($1,$2,$3,'folder',$4,$5,'waiting',$6)",
    [id, project, validName(name), JSON.stringify(emptyRoot), JSON.stringify(defaults), Date.now()],
  );
  await q.rows('INSERT INTO folders(id,project) VALUES($1,$2)', [id, project]);
  return id;
}
export async function retirePrimary(q: Conn, id: string) {
  const [p] = await q.rows(
    'UPDATE primary_nodes SET enabled=0 WHERE run=$1 AND enabled=1 RETURNING project',
    [id],
  );
  if (p) {
    await pauseRun(q, id);
    await q.rows('UPDATE projects SET membership_revision=membership_revision+1 WHERE id=$1', [
      p.project,
    ]);
  }
}
export function folderRoutes(api: FastifyInstance, db: Store, base: string) {
  const path = base + '/:project/folders';
  type R = {
    Params: { project: string; folder: string; node: string; primary: string };
    Body: { name?: string; visible?: boolean; node?: string };
  };
  async function owner(q: Conn, project: string, folder?: string) {
    if (project === 'atlas-example') throw http(403, 'Le projet d’exemple est en lecture seule.');
    const [row] = await q.rows(
      "SELECT id FROM runs WHERE project=$1 AND id=$2 AND role=$3 AND status<>'deleting'" +
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [project, folder ?? atlasId(project), folder ? 'folder' : 'atlas'],
    );
    if (!row) throw http(404, 'Projet ou dossier introuvable.');
  }
  api.get<R>(path, async (req) => {
    if (!(await db.rows('SELECT 1 FROM projects WHERE id=$1', [req.params.project])).length)
      throw http(404, 'Projet introuvable.');
    return folderList(db, req.params.project);
  });
  api.get<R>(path + '/:folder', async (req) => {
    const { folder, project } = req.params;
    const [row] = await db.rows(
      `SELECT f.id,r.name,
      (SELECT COUNT(*) FROM folder_nodes WHERE folder=f.id) AS nodes,
      (SELECT COUNT(*) FROM notes WHERE run=f.id AND body<>'') AS notes,
      (SELECT COUNT(*) FROM highlights WHERE run=f.id) AS bookmarks,
      (SELECT COUNT(*) FROM node_tags WHERE run=f.id) AS tags,
      (SELECT COUNT(*) FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run=f.id) AS scenarios
      FROM folders f JOIN runs r ON r.id=f.id WHERE f.project=$1 AND f.id=$2 AND r.status<>'deleting'`,
      [project, folder],
    );
    if (!row) throw http(404, 'Dossier introuvable.');
    return row;
  });
  const primaryPath = base + '/:project/primary-nodes/:primary';
  async function resolvePrimary(project: string, primary: string) {
    const [p] = await db.rows(
      'SELECT run,enabled FROM primary_nodes WHERE project=$1 AND (run=$2 OR node=$2)',
      [project, primary],
    );
    if (!p) throw http(404, 'Nœud principal absent du projet.');
    return p;
  }
  api.get<R>(primaryPath, async (req) => {
    const p = await resolvePrimary(req.params.project, req.params.primary);
    return { ...(await runWithStorage(db, p.run)), enabled: !!p.enabled };
  });
  api.post<{
    Params: { project: string; primary: string; action: string };
    Body: { options?: Parameters<typeof control>[3] };
  }>(primaryPath + '/actions/:action', async (req) => {
    const p = await resolvePrimary(req.params.project, req.params.primary);
    const action = req.params.action;
    if (action !== 'pause' && action !== 'resume' && action !== 'recheck' && action !== 'limits')
      throw http(400, 'Action inconnue.');
    try {
      await control(db, p.run, action, req.body?.options);
    } catch (e) {
      throw http((e as { statusCode?: number }).statusCode ?? 400, (e as Error).message);
    }
    return runWithStorage(db, p.run);
  });
  api.post<R>(path, async (req, reply) => {
    const project = req.params.project;
    const folder = await db.atomic(async (q) => {
      await owner(q, project);
      const id = await createFolder(q, project, validName(req.body?.name));
      return (await folderList(q, project)).find((f) => f.id === id);
    });
    return reply.code(201).send(folder);
  });
  api.patch<R>(path + '/:folder', (req) =>
    db.atomic(async (q) => {
      const { project, folder } = req.params;
      await owner(q, project, folder);
      if (req.body?.name !== undefined)
        await q.rows('UPDATE runs SET name=$2 WHERE id=$1', [folder, validName(req.body.name)]);
      if (req.body?.visible !== undefined) {
        if (typeof req.body.visible !== 'boolean') throw http(400, 'Visibilité invalide.');
        await q.rows('UPDATE folders SET visible=$2 WHERE id=$1', [
          folder,
          Number(req.body.visible),
        ]);
      }
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [folder]);
      return (await folderList(q, project)).find((f) => f.id === folder);
    }),
  );
  for (const method of ['put', 'delete'] as const)
    api[method]<R>(path + '/:folder/nodes/:node', async (req, reply) => {
      const { project, folder, node } = req.params;
      await db.atomic(async (q) => {
        await owner(q, project, folder);
        if (method === 'put') {
          if (
            !(
              await q.rows('SELECT 1 FROM primary_nodes WHERE project=$1 AND node=$2', [
                project,
                node,
              ])
            ).length
          )
            throw http(404, 'Nœud principal absent du projet.');
          await q.rows(
            'INSERT INTO folder_nodes(project,folder,node) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
            [project, folder, node],
          );
        } else
          await q.rows('DELETE FROM folder_nodes WHERE project=$1 AND folder=$2 AND node=$3', [
            project,
            folder,
            node,
          ]);
        await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [folder]);
      });
      return reply.code(204).send();
    });
  api.delete<R>(path + '/:folder', async (req, reply) => {
    const { project, folder } = req.params;
    if (
      !(await db.rows('SELECT 1 FROM folders WHERE project=$1 AND id=$2', [project, folder])).length
    )
      throw http(404, 'Dossier introuvable.');
    await requestDeletion(db, folder);
    return reply.code(202).send({ id: folder });
  });
  api.delete<R>(base + '/:project/primary-nodes/:primary', async (req, reply) => {
    await db.atomic(async (q) => {
      const { project, primary } = req.params;
      const [row] = await q.rows(
        'SELECT run FROM primary_nodes WHERE project=$1 AND (run=$2 OR node=$2)',
        [project, primary],
      );
      if (!row) throw http(404, 'Nœud principal absent du projet.');
      await retirePrimary(q, row.run);
    });
    checkActiveLeases(db);
    return reply.code(204).send();
  });
}

import { tagSearchKey, type NodeTag } from '../../packages/core/node-tags.ts';
import {
  isAnnotationEdit,
  type AnnotationEdit,
  type LayerAnnotation,
} from '../../packages/core/annotations.ts';
import { http } from './case-reads.ts';
import type { Conn, Store } from './sql.ts';

export async function nodeAnnotations(
  q: Conn,
  project: string,
  node: string,
  tags = true,
  isDurable?:boolean,
): Promise<LayerAnnotation[]> {
  const durable = isDurable ?? ((await q.rows("SELECT 1 FROM runs WHERE project=$1 AND role='atlas'",[project])).length>0);
  const rows = await q.rows(
    `SELECT r.id AS point,n.id AS observed,m.body,h.color,${tags ? 't.title,t.foreground,t.background' : 'NULL AS title'}
    FROM runs r JOIN project_entities e ON e.project=r.project AND e.id=$2
    LEFT JOIN nodes n ON n.run=r.id AND n.id=e.id LEFT JOIN notes m ON m.run=r.id AND m.node=e.id
    LEFT JOIN highlights h ON h.run=r.id AND h.node=e.id ${tags ? 'LEFT JOIN node_tags t ON t.run=r.id AND t.node=e.id' : ''}
    WHERE r.project=$1 AND r.status<>'deleting' AND ${durable ? "r.role='folder'" : 'TRUE'} AND EXISTS (SELECT 1 FROM nodes v JOIN runs owner ON owner.id=v.run
      WHERE v.project=e.project AND v.id=e.id AND owner.status<>'deleting') ORDER BY r.created,r.id`,
    [project, node],
  );
  return rows.map(({ point, observed, body, color, title, foreground, background }) => ({
    point,
    observed: !!observed,
    note: body ?? '',
    color: color ?? null,
    tag: title ? { title, foreground, background } : null,
  }));
}
export async function saveAnnotation(
  q: Conn,
  point: string,
  node: string,
  edit: AnnotationEdit,
  keepColor = false,
) {
  let changed;
  let tag: NodeTag | null = null;
  switch (edit.kind) {
    case 'tag':
      if (edit.value) {
        tag = {
          title: edit.value.title.trim().normalize('NFC'),
          foreground: edit.value.foreground.toLowerCase(),
          background: edit.value.background.toLowerCase(),
        };
        changed = await q.rows(
          `INSERT INTO node_tags(run,node,title,foreground,background,lookup) VALUES($1,$2,$3,$4,$5,$6)
          ON CONFLICT(run,node) DO UPDATE SET title=excluded.title,foreground=excluded.foreground,background=excluded.background,lookup=excluded.lookup
          WHERE node_tags.title<>excluded.title OR node_tags.foreground<>excluded.foreground OR node_tags.background<>excluded.background RETURNING node`,
          [point, node, tag.title, tag.foreground, tag.background, tagSearchKey(tag.title)],
        );
      } else
        changed = await q.rows('DELETE FROM node_tags WHERE run=$1 AND node=$2 RETURNING node', [
          point,
          node,
        ]);
      break;
    case 'mark':
      changed = edit.value
        ? await q.rows(
            'INSERT INTO highlights(run,node,color) VALUES($1,$2,$3) ON CONFLICT(run,node) ' +
              (keepColor
                ? 'DO NOTHING'
                : 'DO UPDATE SET color=excluded.color WHERE highlights.color<>excluded.color') +
              ' RETURNING node',
            [point, node, edit.value],
          )
        : await q.rows('DELETE FROM highlights WHERE run=$1 AND node=$2 RETURNING node', [
            point,
            node,
          ]);
      break;
    case 'note':
      changed = await q.rows(
        `INSERT INTO notes(run,node,body) VALUES($1,$2,$3) ON CONFLICT(run,node)
        DO UPDATE SET body=excluded.body WHERE notes.body<>excluded.body RETURNING node`,
        [point, node, edit.value],
      );
      break;
  }
  if (changed.length)
    await q.rows(
      'UPDATE runs SET revision=revision+1,marks_revision=marks_revision+1 WHERE id=$1',
      [point],
    );
  return { changed: changed.length, tag };
}
export function editAnnotations(
  db: Store,
  project: string,
  body: { node: string; points: string[]; edit: AnnotationEdit },
) {
  if (
    !isAnnotationEdit(body?.edit) ||
    typeof body.node !== 'string' ||
    !Array.isArray(body.points) ||
    !body.points.length ||
    body.points.some((id) => typeof id !== 'string')
  )
    throw http(400, 'Sélection de points invalide.');
  return db.atomic(async (q) => {
    const ids = [...new Set(body.points)].sort();
    const [entity] = await q.rows(
      `SELECT e.id FROM project_entities e WHERE e.project=$1 AND e.id=$2 AND EXISTS
      (SELECT 1 FROM nodes n JOIN runs r ON r.id=n.run WHERE n.project=e.project AND n.id=e.id AND r.status<>'deleting')` +
        (db.dialect === 'pg' ? ' FOR KEY SHARE OF e' : ''),
      [project, body.node],
    );
    if (!entity) throw http(404, 'Nœud absent du projet.');
    const durable=(await q.rows("SELECT 1 FROM runs WHERE project=$1 AND role='atlas'",[project])).length>0;
    const rows = await q.rows(
      "SELECT id,example FROM runs WHERE project=$1 AND status<>'deleting' AND "+(durable ? "role='folder' AND " : "")+"id IN (" +
        ids.map((_, i) => '$' + (i + 2)).join(',') +
        ') ORDER BY id' +
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [project, ...ids],
    );
    if (rows.length !== ids.length) throw http(404, 'Point absent du projet.');
    if (body.edit.kind === 'tag' && rows.some((r) => r.example))
      throw http(403, 'Le projet d’exemple est en lecture seule.');
    for (const id of ids) await saveAnnotation(q, id, body.node, body.edit);
    return nodeAnnotations(q, project, body.node);
  });
}

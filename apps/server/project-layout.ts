import {
  validChanges,
  type LayoutEdit,
  type NodePosition,
} from '../../packages/core/project-layout.ts';
import { http } from './case-reads.ts';
import type { Conn, Store } from './sql.ts';

export async function* positionPages(q: Conn, project: string, ids?: string[], filterNodes?: (args: unknown[]) => string) {
  const values: unknown[] = [project, ...(ids ?? [])];
  const membership = filterNodes ? filterNodes(values) : ids
    ? ' AND EXISTS (SELECT 1 FROM nodes n WHERE n.project=p.project AND n.id=p.node AND n.run IN (' +
      ids.map((_, i) => '$' + (i + 2)).join(',') +
      '))'
    : '';
  let node = '',
    mode = '';
  for (;;) {
    const rows = await q.rows<NodePosition>(
      'SELECT node,mode,x,y,z FROM project_positions p WHERE project=$1' +
        membership +
        ' AND (node,mode)>($' +
        (values.length + 1) +
        ',$' +
        (values.length + 2) +
        ') ORDER BY node,mode LIMIT 512',
      [...values, node, mode],
    );
    if (!rows.length) return;
    yield rows;
    ({ node, mode } = rows[rows.length - 1]);
  }
}
export async function readPositions(q: Conn, project: string) {
  const [v] = await q.rows('SELECT layout_revision FROM projects WHERE id=$1', [project]);
  if (!v) throw http(404, 'Projet introuvable.');
  const positions: NodePosition[] = [];
  for await (const page of positionPages(q, project)) positions.push(...page);
  return { revision: Number(v.layout_revision), positions };
}
export async function writePositions(db: Store, project: string, edit: LayoutEdit) {
  if (
    !edit ||
    !['plan', 'orbit'].includes(edit.mode) ||
    !validChanges(edit.changes) ||
    !Number.isSafeInteger(edit.revision) ||
    edit.revision < 0
  )
    throw http(400, 'Disposition invalide.');
  if (project === 'atlas-example') throw http(403, 'Le projet d’exemple est en lecture seule.');
  return db.atomic(async (q) => {
    const [version] = await q.rows(
      'UPDATE projects SET layout_revision=layout_revision+1 WHERE id=$1 AND layout_revision=$2 RETURNING layout_revision',
      [project, edit.revision],
    );
    if (!version)
      throw http(409, 'La disposition a changé. Rechargez la disposition puis réessayez.');
    for (let i = 0; i < edit.changes.length; i += 160) {
      const changes = edit.changes.slice(i, i + 160);
      const ids = changes.map((c) => c.node);
      const slots = ids.map((_, j) => '$' + (j + 2)).join(',');
      if (
        (
          await q.rows(
            'SELECT id FROM project_entities WHERE project=$1 AND id IN (' + slots + ')',
            [project, ...ids],
          )
        ).length !== ids.length
      )
        throw http(404, 'Nœud absent du projet.');
      const args: (string | number)[] = [project, edit.mode],
        removed: string[] = [];
      const rows = changes.flatMap(({ node, position }) => {
        if (!position) {
          removed.push(node);
          return [];
        }
        return [
          '($1,$2,' +
            [node, position.x, position.y, position.z].map((v) => '$' + args.push(v)).join(',') +
            ')',
        ];
      });
      if (rows.length)
        await q.rows(
          'INSERT INTO project_positions(project,mode,node,x,y,z) VALUES ' +
            rows.join(',') +
            ' ON CONFLICT(project,node,mode) DO UPDATE SET x=excluded.x,y=excluded.y,z=excluded.z',
          args,
        );
      if (removed.length)
        await q.rows(
          'DELETE FROM project_positions WHERE project=$1 AND mode=$2 AND node IN (' +
            removed.map((_, j) => '$' + (j + 3)).join(',') +
            ')',
          [project, edit.mode, ...removed],
        );
    }
    return { revision: Number(version.layout_revision) };
  });
}

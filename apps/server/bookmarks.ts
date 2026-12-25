import {
  defaultBookmarkColor,
  isBookmarkColor,
  type Bookmark,
} from '../../packages/core/bookmarks.ts';
import { applyAccountNames } from './profile-names.ts';
import type { Conn, Store } from './sql.ts';

export async function readBookmarks(
  q: Conn,
  dialect: Store['dialect'],
  id: string,
  profiles = true,
  node?: string,
  projectMap = false,
): Promise<Bookmark[]> {
  // Reading the bookmark row also works on read-only archives created before colors were stored.
  const rows = await q.rows<Bookmark & { run: string; node: string }>(
    'SELECT h.*,n.id,n.value,n.label,n.chain,n.type,n.depth' + (projectMap ? ',n.home_point AS "homePoint"' : '') + ' FROM highlights h JOIN node_records n ON n.run=h.run AND n.id=h.node WHERE h.run=$1' +
      (node ? ' AND h.node=$2' : '') +
      ' ORDER BY n.id',
    node ? [id, node] : [id],
  );
  const marks = rows.map(({ run, node, color, ...subject }) => ({
    ...subject,
    ...(q.atlasPoint ? { homePoint: q.atlasPoint, point: q.atlasPoint } : {}),
    color: isBookmarkColor(color) ? color : defaultBookmarkColor,
  }));
  return applyAccountNames(q, dialect, id, marks, profiles);
}

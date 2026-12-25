import { stat, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { freeBytes } from './probe.ts';
import { meters, weight } from './schema.ts';
import type { Conn, Store } from '../sql.ts';
import { readStorageUsage, readStorageStatus, storageFields, storageJoins, storageRow } from './status.ts';

import { capacityMessage, storageError } from './capacity.ts';
export { measure, freeBytes } from './probe.ts';
export {
  capacityMessage,
  inventoryMessage,
  storageError,
  pauseCapacity,
  ensureAvailable,
} from './capacity.ts';
export function exportDir(db: Store) {
  return resolve(
    process.env.TRACER_EXPORT_DIR ||
      (db.source
        ? join(db.dialect === 'sqlite' ? dirname(db.source.file) : '.data', 'exports')
        : join(tmpdir(), 'cryptotracer-exports-' + (process.getuid?.() ?? 'local'))),
  );
}
export async function inventoryPage(db: Store, size = 4000) {
  return db.atomic(async (q) => {
    const [task] = await q.rows(
      'SELECT * FROM storage_scan ORDER BY kind,owner LIMIT 1' +
        (db.dialect === 'pg' ? ' FOR UPDATE SKIP LOCKED' : ''),
    );
    if (!task) return false;
    const m = meters.find((m) => m.name === task.kind)!;
    const cursor = JSON.parse(task.cursor) as string[];
    const key = '(' + m.keys.join(',') + ')';
    const where =
      m.owner +
      '=$1' +
      (cursor.length
        ? ' AND ' + key + '>(' + cursor.map((_, i) => '$' + (i + 2)).join(',') + ')'
        : '');
    const page = await q.rows(
      'SELECT ' +
        m.keys.join(',') +
        ',' +
        weight(m) +
        ' AS charge FROM ' +
        m.name +
        ' WHERE ' +
        where +
        ' ORDER BY ' +
        m.keys.join(',') +
        ' LIMIT ' +
        size,
      [task.owner, ...cursor],
    );
    const bytes = Number(task.bytes) + page.reduce((n, r) => n + Number(r.charge), 0);
    if (page.length === size) {
      await q.rows('UPDATE storage_scan SET cursor=$3,bytes=$4 WHERE kind=$1 AND owner=$2', [
        m.name,
        task.owner,
        JSON.stringify(m.keys.map((k) => page.at(-1)![k])),
        bytes,
      ]);
    } else {
      await q.rows(
        'INSERT INTO storage_units(kind,owner,run,bytes) VALUES($1,$2,$3,$4) ON CONFLICT(kind,owner) DO UPDATE SET bytes=excluded.bytes',
        [m.name, task.owner, task.run, bytes],
      );
      await q.rows('DELETE FROM storage_scan WHERE kind=$1 AND owner=$2', [m.name, task.owner]);
    }
    return true;
  });
}
export async function stats(db: Store, run: string) {
  const physical =
    db.dialect === 'pg'
      ? Number((await db.rows('SELECT pg_database_size(current_database()) AS n'))[0].n)
      : db.source
        ? (
            await Promise.all(
              [db.source.file, db.source.file + '-wal'].map((f) =>
                stat(f).then(
                  (s) => s.size,
                  () => 0,
                ),
              ),
            )
          ).reduce((a, b) => a + b, 0)
        : null;
  const dir = exportDir(db);
  await mkdir(dir, { recursive: true });
  const exportFree = await freeBytes(dir);
  const counters = await db.snapshot(q => storageCounters(q, run));
  return { ...counters, physical, exportFree };
}

async function storageCounters(q: Conn, run: string) {
  const item = await storageRow(q, run);
  if (!item) throw storageError('Dossier introuvable.', 404);
  const atlas = item.storage_role === 'atlas';
  const owners = atlas ? "IN (SELECT id FROM runs WHERE project=$1 AND status<>'deleting')" : '=$1';
  const owner = atlas ? item.project : run;
  const members = atlas ? (await q.rows(
    `SELECT r.id,r.name,r.role,n.enabled,c.scenario_used,${storageFields}
     FROM runs r ${storageJoins} LEFT JOIN primary_nodes n ON n.run=r.id
     WHERE r.project=$1 AND r.id<>$2 AND r.status<>'deleting'
     ORDER BY r.created,r.id`, [owner, run],
  )).map(r => ({
    id: r.id, name: r.name, role: r.role, retired: r.enabled === 0, used: r.used,
    limit: r.case_limit, blocked: r.blocked, scenarioUsed: r.scenario_used,
    ...readStorageStatus(r),
  })) : undefined;
  const simulations = await q.rows(
    'SELECT s.id,s.title,s.status,COALESCE(SUM(u.bytes),0) AS bytes FROM simulations s JOIN sim_versions v ON v.id=s.version LEFT JOIN storage_units u ON u.owner=s.id AND u.run=v.run WHERE v.run '+owners+' GROUP BY s.id,s.title,s.status ORDER BY bytes DESC,s.id',
    [owner],
  );
  const exports = (
    await q.rows('SELECT id,data FROM case_exports WHERE run=$1 ORDER BY updated DESC', [run])
  )
    .map((r) => ({ id: r.id, ...JSON.parse(r.data) }))
    .sort((a, b) => b.bytes - a.bytes);
  return {
    ...readStorageUsage(item),
    members,
    scenarioUsed: item.scenario_used,
    scenarioLimit: Math.floor(item.case_limit / 2),
    inventory: Number((await q.rows('SELECT COUNT(*) AS n FROM storage_scan'))[0].n),
    simulations: simulations.map((s) => ({ ...s, bytes: Number(s.bytes) })),
    exports,
    categories: (
      await q.rows<{ kind: string; bytes: number }>(
        'SELECT kind,SUM(bytes) AS bytes FROM storage_units WHERE (run '+owners+(atlas?' OR run=$1':'')+') AND bytes>0 GROUP BY kind ORDER BY SUM(bytes) DESC',
        [owner],
      )
    ).map((s) => ({ ...s, bytes: Number(s.bytes) })),
    branches: await q.rows(
      'SELECT b.id,b.kind,b.created,EXISTS(SELECT 1 FROM storage_branch_cleanup w WHERE w.run=b.run AND w.batch=b.id) AS cleaning,COUNT(n.node) AS count FROM branch_actions b LEFT JOIN branch_nodes n ON n.run=b.run AND n.batch=b.id WHERE b.run=$1 GROUP BY b.run,b.id,b.kind,b.created ORDER BY b.created DESC',
      [run],
    ),
    purges: await q.rows('SELECT sim FROM storage_purges WHERE run=$1', [run]),
  };
}
// Disk reservations are visible to other API processes. Reserve the peak before creating a file.
export async function reserveFile(
  db: Store,
  id: string,
  run: string | null,
  bytes: number,
  dir: string,
) {
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw storageError('Taille de fichier invalide.', 400);
  const free = await freeBytes(dir);
  await db.atomic(async (q) => {
    const [p] = await q.rows(
      'SELECT * FROM storage_policy WHERE id=1' + (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
    );
    if (run && !(await q.rows("SELECT 1 FROM runs WHERE id=$1 AND status<>'deleting'", [run])).length)
      throw storageError('Dossier introuvable.', 404);
    const [old] = await q.rows('SELECT bytes FROM storage_files WHERE id=$1', [id]);
    const delta = bytes - Number(old?.bytes ?? 0);
    if (
      delta > 0 &&
      ((await q.rows('SELECT 1 FROM storage_scan LIMIT 1')).length ||
        p.used + p.files + delta > p.cap ||
        free <
          Number(p.reserve) +
            bytes +
            Number(
              (
                await q.rows(
                  'SELECT COALESCE(SUM(bytes),0) AS n FROM storage_files WHERE id<>$1 AND updated>0',
                  [id],
                )
              )[0].n,
            ))
    )
      throw storageError(capacityMessage);
    await q.rows(
      'INSERT INTO storage_files(id,run,bytes,updated) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET bytes=excluded.bytes,updated=excluded.updated',
      [id, run, bytes, Date.now()],
    );
    await q.rows('UPDATE storage_policy SET files=files+$1 WHERE id=1', [delta]);
  });
}
export async function finishFile(db: Store, id: string, bytes = 0) {
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM storage_policy WHERE id=1 FOR UPDATE');
    const [old] = await q.rows('SELECT bytes FROM storage_files WHERE id=$1', [id]);
    if (!old) return;
    if (bytes > old.bytes) throw storageError(capacityMessage);
    if (bytes) await q.rows('UPDATE storage_files SET bytes=$2,updated=0 WHERE id=$1', [id, bytes]);
    else await q.rows('DELETE FROM storage_files WHERE id=$1', [id]);
    await q.rows('UPDATE storage_policy SET files=files+$1 WHERE id=1', [bytes - old.bytes]);
  });
}

import { open, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Conn, Store } from '../sql.ts';
import { probeLifetime } from './status.ts';

export async function freeBytes(path: string) {
  const fs = await statfs(path, { bigint: true });
  return Number(fs.bavail * fs.bsize);
}

async function probe(path: string) {
  // The health check replaces the file atomically. Read time and value from
  // the same inode so that an old sample cannot inherit a fresh timestamp.
  const file = await open(path, 'r');
  try {
    const raw = (await file.readFile('utf8')).trim();
    const measured = Math.trunc((await file.stat()).mtimeMs);
    const free = Number(raw) * 1024;
    if (/^[0-9]+$/.test(raw) && Number.isSafeInteger(free) && Date.now() - measured <= probeLifetime)
      return { free, measured };
  } finally {
    await file.close();
  }
}

export async function refreshProbe(q: Conn) {
  const { TRACER_DB_PROBE: file, TRACER_DB_VOLUME: volume } = process.env;
  if (!file && !volume) return false;
  const sample = file
    ? await probe(file).catch(() => undefined)
    : await freeBytes(volume!).then(free => ({ free, measured: Date.now() }), () => undefined);
  // An unavailable probe must stop writes safely, without declaring the disk full.
  if (!sample) {
    await q.rows('UPDATE storage_policy SET db_free=NULL,measured=0 WHERE id=1 AND probe_required=1');
    return false;
  }
  await q.rows(
    'UPDATE storage_policy SET db_free=$1,baseline=used,measured=$2 WHERE id=1 AND (measured<$2 OR db_free IS NULL)',
    [sample.free, sample.measured],
  );
  return true;
}

export async function measure(db: Store) {
  if (process.env.TRACER_DB_PROBE || process.env.TRACER_DB_VOLUME) return refreshProbe(db);
  const free = db.dialect === 'sqlite' && db.source ? await freeBytes(dirname(db.source.file)) : null;
  await db.rows('UPDATE storage_policy SET db_free=$1,baseline=used,measured=$2 WHERE id=1', [
    free, Date.now(),
  ]);
}

import pg from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { stat, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { meters, MiB } from './schema.ts';
import { freeBytes } from './usage.ts';

const args = process.argv.slice(2),
  apply = args.includes('--apply'),
  table = args.find((s) => !s.startsWith('--')) ?? 'sim_results';
if (
  args.some((s) => s.startsWith('--') && s !== '--apply') ||
  args.filter((s) => !s.startsWith('--')).length > 1 ||
  !meters.some((m) => m.name === table)
)
  throw Error('Usage: npm run storage:compact -- [table] [--apply]');
const reserve = Number(process.env.TRACER_RESERVE_MIB ?? 5120) * MiB;
if (!Number.isSafeInteger(reserve) || reserve <= 0) throw Error('Invalid safety reserve.');
function check(bytes: number, free: number) {
  const required = bytes * 2 + reserve;
  console.log(
    JSON.stringify(
      {
        operation: apply ? 'compact' : 'preview',
        scope: process.env.DATABASE_URL ? table : 'SQLite database',
        bytes,
        available: free,
        required,
      },
      null,
      2,
    ),
  );
  if (apply && free < required)
    throw Error('Insufficient free space for compaction and the configured reserve.');
}
if (process.env.DATABASE_URL) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const path = process.env.TRACER_DB_PROBE;
    if (path && Date.now() - (await stat(path)).mtimeMs > 60000)
      throw Error('Database volume probe is stale.');
    const free = path
      ? Number((await readFile(path, 'utf8')).trim()) * 1024
      : process.env.TRACER_DB_VOLUME
        ? await freeBytes(process.env.TRACER_DB_VOLUME)
        : undefined;
    if (!Number.isSafeInteger(free) || free === undefined || free < 0)
      throw Error('Set TRACER_DB_VOLUME to the database filesystem, or supply TRACER_DB_PROBE.');
    const { rows } = await client.query('SELECT pg_total_relation_size($1::regclass) AS bytes', [
      table,
    ]);
    check(Number(rows[0].bytes), free);
    if (apply) {
      await client.query("SET lock_timeout='3s'");
      await client.query('VACUUM (FULL, ANALYZE) ' + table);
    }
  } finally {
    await client.end();
  }
} else {
  const path = process.env.TRACER_SQLITE || '.data/projects.sqlite';
  const wal = await stat(path + '-wal').catch(() => undefined);
  check((await stat(path)).size + (wal?.size ?? 0), await freeBytes(dirname(path)));
  if (apply) {
    const db = new DatabaseSync(path);
    try {
      db.exec('PRAGMA busy_timeout=3000; VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
  }
}

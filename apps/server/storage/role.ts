import pg from 'pg';
import type { Store } from '../sql.ts';
// The dedicated PostgreSQL session owns the lock until the worker has finished its writes.
export async function acquireRole(
  db: Store,
  role: 'collector' | 'simulation' | 'console',
  stop: AbortController,
) {
  if (process.env.TRACER_SINGLETON !== '1') return async () => {};
  if (!db.source?.url) throw Error('Managed Docker roles require PostgreSQL.');
  const client = new pg.Client({ connectionString: db.source.url });
  client.on('error', () => stop.abort());
  client.on('end', () => stop.abort());
  await client.connect();
  const { rows } = await client.query('SELECT pg_try_advisory_lock(13488217,$1) AS acquired', [
    { collector: 1, simulation: 2, console: 3 }[role],
  ]);
  if (!rows[0].acquired) {
    await client.end();
    throw Error('CryptoTracer role already active: ' + role);
  }
  return () => client.end();
}

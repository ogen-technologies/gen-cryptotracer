import { acquireRole } from './storage/role.ts';
import { pulse } from './operations.ts';
import { database } from './db.ts';
import { simulate, concurrency } from './simulation/service.ts';
import { shareProviderState } from './adapters/base.ts';
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
const stop = new AbortController();
const db = await database();
shareProviderState(db);
const release = await acquireRole(db, 'simulation', stop);
const threads = concurrency(),
  stopPulse = pulse(db, 'simulation', threads);
try {
  await simulate(db, { signal: stop.signal, threads });
} finally {
  await stopPulse();
  await release();
  await db.close();
}

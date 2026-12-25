import { acquireRole } from './storage/role.ts';
import { integerSetting } from './adapters/transport.ts';
import { maintainAtlas } from './atlas-worker.ts';
import { pulse } from './operations.ts';
import { database } from './db.ts';
import type { Adapters } from './engine.ts';
import { explore } from './scheduler.ts';
import { networkAdapter } from './adapters/registry.ts';
import { allChains } from '../../packages/core/model.ts';
import { shareProviderState } from './adapters/base.ts';
const stop = new AbortController();
const db = await database();
shareProviderState(db);
const release = await acquireRole(db, 'collector', stop);
const concurrency = integerSetting('TRACER_CONCURRENCY', 12, 1, 128);
const stopPulse = pulse(db, 'collector', concurrency),
  stopFacts = maintainAtlas(db);
const adapters = Object.fromEntries(
  allChains.map((chain) => [chain, networkAdapter(chain)]),
) as Adapters;
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());
try {
  await explore(db, adapters, { signal: stop.signal, concurrency });
} finally {
  await stopPulse();
  await stopFacts();
  await release();
  await db.close();
}

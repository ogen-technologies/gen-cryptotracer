import manifest from '../../package.json' with { type: 'json' };
import { maintainStorage } from './storage/maintenance.ts';
import { configureStorage } from './storage/schema.ts';
import { measure } from './storage/usage.ts';
import { acquireRole } from './storage/role.ts';
import { database } from './db.ts';
import { app } from './app.ts';
import { shareProviderState } from './adapters/base.ts';
const db = await database();
shareProviderState(db);
const controller = new AbortController();
const release = await acquireRole(db, 'console', controller);
await configureStorage(db);
await measure(db);
const stopStorage = maintainStorage(db);
const api = app(db);
const origin = await api.listen({
  port: Number(process.env.PORT || 4173),
  host: process.env.BIND_HOST || '127.0.0.1',
});
const consoleUrl = process.env.TRACER_PUBLISHED_PORT
  ? 'http://127.0.0.1:' + process.env.TRACER_PUBLISHED_PORT
  : origin.replace('://0.0.0.0:', '://127.0.0.1:');
const storage = db.dialect === 'pg' ? 'PostgreSQL' : 'SQLite · ' + (db.source?.file ?? ':memory:');
console.log('GEN CryptoTracer v' + manifest.version + ' · ' + storage + ' · ' + consoleUrl);
async function stop() {
  await api.close();
  await stopStorage();
  await release();
  await db.close();
}
controller.signal.addEventListener('abort', stop, { once: true });
if (controller.signal.aborted) await stop();
else {
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  process.send?.('listening');
}

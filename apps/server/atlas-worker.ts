import { Worker, parentPort, workerData } from 'node:worker_threads';
import { database } from './db.ts';
import { maintainFacts } from './atlas-facts.ts';
import type { Store } from './sql.ts';

// SQLite executes synchronous SQL. Its compactor owns a separate connection and event loop.
export function maintainAtlas(db: Store) {
  if (db.dialect !== 'sqlite' || !db.source) return maintainFacts(db);
  const worker = new Worker(new URL('./atlas-worker.ts', import.meta.url), {
    workerData: { kind: 'atlas-compaction', file: db.source.file },
  });
  let stopping = false,
    recover: (() => Promise<void>) | undefined;
  const closed = new Promise<void>((done) => {
    worker.once('error', (e) => console.error('Indexation SQLite', e.message));
    worker.once('exit', () => {
      if (!stopping) recover = maintainFacts(db);
      done();
    });
  });
  return async () => {
    stopping = true;
    worker.postMessage('stop');
    await closed;
    if (recover) await recover();
  };
}
if (parentPort && workerData?.kind === 'atlas-compaction') {
  const port = parentPort,
    db = await database('', workerData.file),
    stop = maintainFacts(db);
  port.once('message', async () => {
    try {
      await stop();
    } finally {
      await db.close();
      port.close();
    }
  });
}

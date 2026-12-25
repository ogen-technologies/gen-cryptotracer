import { parentPort, workerData } from 'node:worker_threads';
import { database } from '../db.ts';
import { restoreSnapshot } from './snapshot.ts';
import { prepare } from './prepare.ts';
if (parentPort && ['case-export', 'case-restore'].includes(workerData?.type)) {
  const port = parentPort,
    stop = new AbortController();
  port.once('message', () => stop.abort());
  const db = await database(workerData.source.url, workerData.source.file);
  let last = 0;
  try {
    const result =
      workerData.type === 'case-restore'
        ? await restoreSnapshot(db, workerData.file, stop.signal)
        : await prepare(db, workerData.work, stop.signal, (phase, rows, bytes) => {
            if (Date.now() - last > 250) {
              last = Date.now();
              port.postMessage({ phase, rows, bytes });
            }
          });
    port.postMessage({ result });
  } catch (e) {
    port.postMessage({
      error: (e as Error).message,
      statusCode: (e as { statusCode?: number }).statusCode,
    });
  } finally {
    await db.close();
    port.close();
  }
}

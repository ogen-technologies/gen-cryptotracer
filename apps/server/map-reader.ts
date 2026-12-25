import { ProjectScope } from '../../packages/core/projects.ts';
import { projectView } from './project-view.ts';
import { registerUnitSum } from './sqlite-money.ts';
import { once } from 'node:events';
import { captureReplay } from './flow-timeline.ts';
import { capturePairExport } from './pair-investigation.ts';
import {
  parentPort,
  Worker,
  workerData,
  MessageChannel,
  type MessagePort,
} from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { caseReads } from './case-reads.ts';
import { sqliteBindings, type Conn, type Row, type Store } from './sql.ts';

type ReaderParams = { id: string; project?: string; points?: string[]; whole?: boolean };
type Request = { key: number; route: string; params: ReaderParams; query: Row };
type Result = { key: number; body: string; error?: string; status?: number };

// Keep synchronous aggregation and serialization off the Fastify and collection event loops.
export function mapReader(file: string) {
  let worker: Worker | undefined,
    serial = 0;
  const pending = new Map<number, { resolve: (s: string) => void; reject: (e: Error) => void }>();
  function start() {
    const w = new Worker(new URL('./map-reader.ts', import.meta.url), {
      workerData: { mapFile: file },
    });
    worker = w;
    const stop = (err: Error) => {
      if (worker !== w) return;
      worker = undefined;
      for (const promise of pending.values()) promise.reject(err);
      pending.clear();
    };
    w.once('error', stop);
    w.once('exit', () => stop(Error('Lecture de la carte interrompue.')));
    w.on('message', (r: Result) => {
      const promise = pending.get(r.key);
      pending.delete(r.key);
      if (r.error) promise?.reject(Object.assign(Error(r.error), { statusCode: r.status ?? 500 }));
      else promise?.resolve(r.body);
    });
    return w;
  }
  return {
    read(route: string, params: ReaderParams, query: Row) {
      const key = ++serial,
        w = worker ?? start();
      return new Promise<string>((resolve, reject) => {
        pending.set(key, { resolve, reject });
        w.postMessage({ key, route, params, query });
      });
    },
    async stream(
      pair: boolean,
      params: ReaderParams,
      query: Row,
      send: (value: string) => Promise<void>,
      signal: AbortSignal,
    ) {
      const w = worker ?? start(),
        { port1, port2 } = new MessageChannel();
      const abort = () => port1.close();
      signal.addEventListener('abort', abort, { once: true });
      w.once('exit', abort);
      try {
        signal.throwIfAborted();
        w.postMessage({ pair, params, query, port: port2 }, [port2]);
        await new Promise<void>((resolve, reject) => {
          port1.on('close', () => reject(Error('Lecture de la carte interrompue.')));
          port1.on('message', async (msg: { value?: string; done?: boolean; error?: string }) => {
            try {
              if (msg.error) throw Error(msg.error);
              if (msg.done) return resolve();
              await send(msg.value!);
              port1.postMessage(true);
            } catch (e) {
              reject(e);
            }
          });
        });
      } finally {
        w.off('exit', abort);
        signal.removeEventListener('abort', abort);
        port1.close();
      }
    },
    close: async () => {
      if (worker) await worker.terminate();
    },
  };
}

if (parentPort && workerData?.mapFile) {
  const port = parentPort;
  function openReader() {
    const sql = new DatabaseSync(workerData.mapFile, { readOnly: true });
    sql.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=10000');
    registerUnitSum(sql);
    const conn: Conn = {
      async rows<T extends Row>(stmt: string, values?: unknown[]) {
        const { query, bind } = sqliteBindings(stmt, values);
        return sql.prepare(query).all(...bind) as T[];
      },
    };
    return { sql, conn };
  }
  const { sql, conn } = openReader();
  const db: Store = {
    ...conn,
    dialect: 'sqlite',
    close: async () => sql.close(),
    atomic: async () => {
      throw Error('Lecture seule.');
    },
    async isolatedSnapshot(fn) {
      const reader = openReader();
      reader.sql.exec('BEGIN');
      try {
        return await fn(reader.conn);
      } finally {
        reader.sql.close();
      }
    },
    async snapshot(fn) {
      sql.exec('BEGIN');
      try {
        return await fn(conn);
      } finally {
        sql.exec('ROLLBACK');
      }
    },
  };
  const handlers = caseReads(db);
  const scoped = new Map<string, ReturnType<typeof caseReads>>();
  function forRead(params: ReaderParams) {
    if (!params.project || !params.points) return handlers;
    const scope = new ProjectScope(params.project, params.id, params.points,params.whole);
    let read = scoped.get(scope.whole+'/'+scope.path);
    if (!read) {
      read = caseReads(projectView(db, scope), true, true, scope.whole);
      if (scoped.size >= 4) scoped.delete(scoped.keys().next().value!);
      scoped.set(scope.whole+'/'+scope.path, read);
    }
    return read;
  }
  let tail = Promise.resolve();
  port.on('message', (req: Request & { port?: MessagePort; pair?: boolean }) => {
    const channel = req.port;
    if (channel) {
      const controller = new AbortController();
      channel.once('close', () => controller.abort());
      const view =
        req.params.project && req.params.points
          ? projectView(db, new ProjectScope(req.params.project, req.params.id, req.params.points,req.params.whole))
          : db;
      void (req.pair ? capturePairExport : captureReplay)(view, req.params.id, req.query, async chunk => {
        controller.signal.throwIfAborted();
        const ack = once(channel, 'message', { signal: controller.signal });
        channel.postMessage({ value: JSON.stringify(chunk) });
        await ack;
      })
        .then(
          () => channel.postMessage({ done: true }),
          (e) => channel.postMessage({ error: e.message }),
        )
        .finally(() => channel.close());
      return;
    }
    tail = tail.then(async () => {
      try {
        const value = await forRead(req.params).get(req.route)!(req);
        port.postMessage({ key: req.key, body: JSON.stringify(value) });
      } catch (e) {
        const error = e as Error & { statusCode?: number };
        port.postMessage({ key: req.key, error: error.message, status: error.statusCode });
      }
    });
  });
}

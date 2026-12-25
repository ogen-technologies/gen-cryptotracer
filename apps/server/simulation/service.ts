import { pauseScenario, scenarioCapacityMessage } from '../storage/capacity.ts';
import { availableParallelism, freemem } from 'node:os';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import type { Store } from '../db.ts';
import { claim, publish, readIndex, type Lease } from './repository.ts';
import { pack, type MovementIndex, type Packed } from './index.ts';
import type { Batch } from './solver.ts';

function setting(path: string) {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}
export function concurrency() {
  const quota = setting('/sys/fs/cgroup/cpu.max').split(' ').map(Number);
  const cpu = Math.min(
    availableParallelism(),
    quota[0] > 0 && quota[1] > 0 ? Math.max(1, Math.floor(quota[0] / quota[1])) : Infinity,
  );
  const memory = Math.min(process.constrainedMemory() || Infinity, freemem());
  const override = Number(process.env.TRACER_SIM_THREADS);
  return Math.max(
    1,
    Math.min(
      Number.isSafeInteger(override) && override > 0 ? override : Math.max(1, cpu - 1),
      Math.max(1, Math.floor(memory / (256 * 1024 * 1024))),
    ),
  );
}
interface Slot {
  worker: Worker;
  key: string;
  active: boolean;
  dead: boolean;
}
export async function simulate(
  db: Store,
  options: { signal?: AbortSignal; threads?: number; untilIdle?: boolean } = {},
) {
  const slots: Slot[] = [],
    active = new Set<Promise<void>>();
  const indices = new Map<string, Promise<MovementIndex>>(),
    datasets = new Map<string, Promise<Packed>>();
  const limit = options.threads ?? concurrency(),
    signal = options.signal;
  function cache<T>(
    map: Map<string, Promise<T>>,
    key: string,
    build: () => Promise<T>,
    max: number,
  ) {
    let p = map.get(key);
    if (p) {
      map.delete(key);
      map.set(key, p);
      return p;
    }
    p = build().catch((e) => {
      if (map.get(key) === p) map.delete(key);
      throw e;
    });
    map.set(key, p);
    if (map.size > max) map.delete(map.keys().next().value!);
    return p;
  }
  function transient(e: unknown) {
    const code = (e as { code?: string })?.code;
    return (
      ['40001', '40P01', '55P03', '57P01', 'ECONNRESET', 'ECONNREFUSED'].includes(code ?? '') ||
      /database is (locked|busy)/i.test(String(e))
    );
  }
  async function retry<T>(op: () => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await op();
      } catch (e) {
        if (!transient(e) || signal?.aborted || attempt >= 5) throw e;
        await delay(Math.min(2500, 50 * 2 ** attempt));
      }
    }
  }
  function spawn(): Slot {
    const worker = new Worker(new URL('./thread.ts', import.meta.url));
    const slot = { worker, key: '', active: false, dead: false };
    worker.on('error', () => {
      slot.dead = true;
    });
    worker.on('exit', () => {
      slot.dead = true;
    });
    slots.push(slot);
    return slot;
  }
  function dispatch(
    slot: Slot,
    l: Lease,
    data: Packed,
    key: string,
    abort: Int32Array,
  ): Promise<Batch> {
    return new Promise((resolve, reject) => {
      const w = slot.worker;
      const cleanup = () => {
        w.off('message', message);
        w.off('error', error);
        w.off('exit', exit);
      };
      const error = (e: Error) => {
        cleanup();
        reject(e);
      };
      const exit = () => error(Error('Thread de simulation interrompu.'));
      const message = (r: { batch?: Batch; error?: string }) => {
        cleanup();
        if (r.batch) resolve(r.batch);
        else reject(Error(r.error));
      };
      w.once('message', message);
      w.once('error', error);
      w.once('exit', exit);
      w.postMessage({
        key,
        abort,
        data: slot.key !== key ? data : undefined,
        task: l.task,
        parameters: l.parameters,
      });
      slot.key = key;
    });
  }
  async function work(slot: Slot, l: Lease) {
    const key = l.version + '/' + l.parameters.direction + '/' + l.seed;
    let issues: string[] = [];
    const flag = new Int32Array(new SharedArrayBuffer(4)),
      cancel = () => Atomics.store(flag, 0, 1);
    signal?.addEventListener('abort', cancel, { once: true });
    const watcher = setInterval(() => {
      void db.rows('SELECT 1 FROM sim_work WHERE id=$1 AND token=$2 AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=$3)', [l.id, l.token, l.run]).then(
        (rows) => {
          if (!rows.length) cancel();
        },
        () => {},
      );
    }, 1000);
    const timer = setInterval(() => {
      void db
        .rows('UPDATE sim_work SET wake=$3 WHERE id=$1 AND token=$2 AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=$4)', [
          l.id,
          l.token,
          Date.now() + 60_000,
          l.run,
        ])
        .catch(() => {});
    }, 15_000);
    try {
      const data = await cache(
        datasets,
        key,
        async () =>
          pack((await cache(indices, l.version, () => readIndex(db, l), 2)).prepare(l.seed, l.parameters.direction)),
        4,
      );
      issues = data.issues;
      const b = await dispatch(slot, l, data, key, flag);
      await retry(() => publish(db, l, b, issues, limit * 2));
    } catch (e) {
      if ((e as Error).message === scenarioCapacityMessage) {
        await retry(() =>
          db.atomic(async (q) => {
            if (db.dialect === 'pg')
              await q.rows('SELECT id FROM simulations WHERE id=$1 FOR UPDATE', [l.sim]);
            if (
              (await q.rows('SELECT 1 FROM sim_work WHERE id=$1 AND token=$2', [l.id, l.token]))
                .length
            )
              await pauseScenario(q, l.sim);
          }),
        );
      } else if (Atomics.load(flag, 0))
        await db.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE id=$1 AND token=$2', [
          l.id,
          l.token,
        ]);
      else if (!transient(e))
        await retry(() => publish(db, l, e instanceof Error ? e : Error(String(e)), issues));
    } finally {
      clearInterval(timer);
      clearInterval(watcher);
      signal?.removeEventListener('abort', cancel);
      slot.active = false;
    }
  }
  try {
    while (!signal?.aborted) {
      let claimed = false;
      const hadActive = active.size > 0;
      if (active.size < limit) {
        let l: Lease | undefined;
        try {
          l = await retry(() => claim(db));
        } catch (e) {
          if ([503, 507].includes((e as { statusCode?: number }).statusCode ?? 0)) {
            if (options.untilIdle && !active.size) break;
            await delay(180, undefined, { signal }).catch(() => {});
            continue;
          }
          if (!transient(e) || options.untilIdle) throw e;
          await delay(1000);
          continue;
        }
        if (l) {
          claimed = true;
          const slot = slots.find((s) => !s.active && !s.dead) ?? spawn();
          slot.active = true;
          const p = work(slot, l).finally(() => active.delete(p));
          active.add(p);
        }
      }
      if (claimed) continue;
      if (options.untilIdle && !active.size) {
        // A worker can publish more tasks during the last claim.
        if (hadActive) continue;
        break;
      }
      if (active.size) await Promise.race([...active, delay(100)]);
      else await delay(180, undefined, { signal }).catch(() => {});
    }
  } finally {
    await Promise.allSettled(active);
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }
}

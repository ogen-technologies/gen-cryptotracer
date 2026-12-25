import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { database } from '../apps/server/db.ts';
import { control, createRun } from '../apps/server/store.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { controlSimulation, start } from '../apps/server/simulation/repository.ts';
import { app } from '../apps/server/app.ts';
import { payment } from './simulation-store.ts';

function broker(file: string, threads: number, untilIdle = false) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { file, threads, untilIdle } });
  const done = new Promise<void>((yes, no) => {
    worker.once('error', no);
    worker.once('exit', (n) => (n ? no(Error('Worker terminé avec ' + n)) : yes()));
  });
  return { done, stop: () => worker.postMessage('stop') };
}
async function measure() {
  const dir = mkdtempSync(join(tmpdir(), 'tracer-simulation-bench-')),
    file = join(dir, 'fixture.db');
  const db = await database('', file),
    api = app(db);
  const latencies: number[] = [];
  let peak = process.memoryUsage.rss();
  try {
    const seed = payment(1, 'root', 'A', 500),
      branch = payment(200000, 'X', 'mix', 24);
    const run = await createRun(db, seed.from, {}),
      small = await createRun(db, branch.from, {});
    await db.atomic(async (q) => {
      for (let first = 1; first <= 100000; first += 100) {
        const args: unknown[] = [],
          rows: string[] = [];
        for (let i = first; i < first + 100; i++) {
          const e =
            i === 1
              ? seed
              : i === 2
                ? payment(i, 'A', 'B', 200)
                : i === 3
                  ? payment(i, 'A', 'C', 300)
                  : i <= 1001
                    ? payment(i, i === 4 ? 'C' : 'C' + (i - 1), 'C' + i, 300)
                    : payment(i, 'foreign' + (i % 997), 'outside' + (i % 577), 500);
          const placeholders = [
            run,
            e.id,
            e.from.id,
            e.to.id,
            e.kind,
            e.asset!.id,
            e.amount,
            e.proof.time,
            e.proof.height,
            e.proof.tx,
            e.proof.position,
            JSON.stringify(e),
          ].map((v) => '$' + args.push(v));
          rows.push('(' + placeholders.join(',') + ')');
        }
        await q.rows(
          'INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES' +
            rows.join(','),
          args,
        );
      }
      await q.rows('UPDATE runs SET event_count=100000,graph_revision=100000 WHERE id=$1', [run]);
      const items = [
        branch,
        ...[8, 6, 6, 4, 3].map((n, i) => payment(190000 + i, 'source' + i, 'X', n)),
        ...Array.from({ length: 9 }, (_, i) => payment(200001 + i, 'mix', 'end' + i, 2 + (i % 4))),
      ];
      for (const e of items)
        await q.rows(
          'INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
          [
            small,
            e.id,
            e.from.id,
            e.to.id,
            e.kind,
            e.asset!.id,
            e.amount,
            e.proof.time,
            e.proof.height,
            e.proof.tx,
            e.proof.position,
            JSON.stringify(e),
          ],
        );
    });
    await control(db, run, 'pause');
    await control(db, small, 'pause');
    const worker = broker(file, 3);
    async function observe(run: string, id: string, first: boolean) {
      const started = performance.now();
      for (;;) {
        const t = performance.now();
        const res = await api.inject({
          url: '/api/v1/runs/' + run + '/simulations/' + id + '?view=paths',
        });
        assert.equal(res.statusCode, 200);
        const page = res.json();
        latencies.push(performance.now() - t);
        peak = Math.max(peak, process.memoryUsage.rss());
        if (page.simulation.status === 'failed') throw Error(page.simulation.error);
        if (
          first
            ? page.items.some((r: { total: boolean }) => r.total)
            : page.simulation.status === 'complete'
        )
          return performance.now() - started;
        if (performance.now() - started > 120000) throw Error('Temps du banc dépassé.');
        await delay(10);
      }
    }
    let cold = 0,
      warm = 0;
    const largeIds: string[] = [];
    try {
      const first = await start(db, run, { seed: seed.id, principal: seed.amount });
      largeIds.push(first.id);
      cold = await observe(run, first.id, true);
      const second = await start(db, run, {
        parent: first.id,
        target: { node: 'tron:account:B', amount: '200' },
      });
      largeIds.push(second.id);
      warm = await observe(run, second.id, true);
    } finally {
      for (const id of largeIds) await controlSimulation(db, run, id, 'pause');
      worker.stop();
      await worker.done;
    }
    const reverse = await start(db, run, {
      direction: 'backward',
      principal: '300',
      seed: payment(1001, 'C1000', 'C1001', 300).id,
    });
    const reverseWorker = broker(file, 3);
    let reverseCold: number;
    try {
      reverseCold = await observe(run, reverse.id, true);
    } finally {
      await controlSimulation(db, run, reverse.id, 'pause');
      reverseWorker.stop();
      await reverseWorker.done;
    }
    // Compare the identical complete search on independent cases. Input and SQL result counts match.
    const x = await start(db, small, { seed: branch.id }),
      times: number[] = [],
      counts: number[] = [];
    for (const threads of [1, 3]) {
      const t = performance.now();
      await broker(file, threads, true).done;
      times.push(performance.now() - t);
      const p = (
        await api.inject({ url: '/api/v1/runs/' + small + '/simulations/' + x.id + '?view=paths' })
      ).json();
      counts.push(p.simulation.found);
      if (threads === 1) {
        await db.rows('DELETE FROM simulations WHERE id=$1', [x.id]);
        x.id = (await start(db, small, { seed: branch.id })).id;
      }
    }
    assert.equal(counts[0], counts[1]);
    let upstream: string[] | undefined;
    for (const threads of [1, 3]) {
      const s = await start(db, small, { seed: branch.id, direction: 'backward' });
      await broker(file, threads, true).done;
      const ids = (
        await db.rows('SELECT id FROM sim_results WHERE sim=$1 ORDER BY id', [s.id])
      ).map((r) => r.id as string);
      assert.ok(ids.length > 1);
      if (upstream) assert.deepEqual(ids, upstream);
      upstream = ids;
      await db.rows('DELETE FROM simulations WHERE id=$1', [s.id]);
    }
    latencies.sort((a, b) => a - b);
    console.log(
      JSON.stringify(
        {
          events: 100000,
          reachable: 1000,
          availableCPU: availableParallelism(),
          coldMs: Math.round(cold),
          warmMs: Math.round(warm),
          reverseColdMs: Math.round(reverseCold),
          reverseWitnesses: upstream?.length,
          reads: latencies.length,
          readP95Ms: +latencies[Math.ceil(latencies.length * 0.95) - 1].toFixed(2),
          peakRSSMiB: Math.round(peak / 1048576),
          branchingMs: { one: Math.round(times[0]), three: Math.round(times[1]) },
          witnesses: counts[0],
        },
        null,
        2,
      ),
    );
  } finally {
    await api.close();
    await db.close();
    rmSync(dir, { force: true, recursive: true });
  }
}
if (isMainThread) await measure();
else {
  const d = await database('', workerData.file),
    stop = new AbortController();
  parentPort!.on('message', () => stop.abort());
  try {
    await simulate(d, {
      threads: workerData.threads,
      untilIdle: workerData.untilIdle,
      signal: stop.signal,
    });
  } finally {
    await d.close();
    parentPort!.close();
  }
}

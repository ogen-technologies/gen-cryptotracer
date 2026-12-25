/** Run only on an in-memory SQLite or a disposable local PostgreSQL cluster. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from '../apps/server/app.ts';
import { database, type Store } from '../apps/server/db.ts';
import { capacities, claimJobs, releaseClaims } from '../apps/server/jobs.ts';
import { createRun } from '../apps/server/store.ts';
import { vertex } from '../packages/core/model.ts';

const bin = process.env.TEST_PG_BIN;
const sizes = [180_000, 480_000, 1_000_000];

async function benchmark(db: Store) {
  const api = app(db);
  const root = vertex('eth', '0x' + '1'.repeat(40));
  const run = await createRun(db, root, { explorationMode: 'manual' }, 'Large queue', false, 0);
  const pg = db.dialect === 'pg';
  const plans = new Map<string, { sql: string; args: unknown[] }>();
  const instrumented: Store = {
    ...db,
    snapshot: (fn) =>
      db.snapshot((q) =>
        fn({
          ...q,
          rows(sql, args) {
            if (sql.includes('ORDER BY j.turn') || sql.includes('WITH eligible AS'))
              plans.set(sql, { sql, args: args?.slice() ?? [] });
            return q.rows(sql, args);
          },
        }),
      ),
  };
  const series = pg
    ? 'WITH seq(i) AS (SELECT generate_series(CAST($2 AS INTEGER),CAST($3 AS INTEGER)))'
    : 'WITH RECURSIVE seq(i) AS (SELECT $2 UNION ALL SELECT i+1 FROM seq WHERE i<$3)';
  const percentile = (samples: number[]) =>
    Math.round(samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
  try {
    await db.rows(
      `${series} INSERT INTO exploration_assets(run,asset,turn) SELECT $1,'asset-'||i,0 FROM seq`,
      [run, 0, 37],
    );
    await db.rows(
      `${series} INSERT INTO exploration_ranks(run,node,asset,amount)
      SELECT $1,'eth:account:'||i,'asset-'||(i%38),'99999999999999999'||i FROM seq`,
      [run, 1, 6500],
    );
    let inserted = 0;
    for (const size of sizes) {
      while (inserted < size) {
        const end = Math.min(size, inserted + (pg ? 500 : 10000));
        await db.rows(
          `${series} INSERT INTO jobs(run,id,node,task,depth,cursor,initial,turn,priority_root,state)
          SELECT $1,'job/'||i,'eth:account:'||((i-1)%6500+1),CASE WHEN i<=200 THEN 'history' ELSE 'detail' END,
            1,'{}','{}',i,CASE WHEN i%5<>0 THEN 'root' END,CASE WHEN i%2=0 THEN 'held' ELSE 'ready' END FROM seq`,
          [run, inserted + 1, end],
        );
        inserted = end;
      }
      await db.rows('ANALYZE jobs');
      await db.rows('ANALYZE exploration_ranks');
      const switching: number[] = [],
        leasing: number[] = [];
      for (let i = 0; i < 10; i++) {
        for (const mode of ['auto', 'manual']) {
          const start = performance.now();
          const response = await api.inject({
            method: 'POST',
            url: '/api/v1/runs/' + run + '/mode',
            payload: { mode, expectedMode: mode === 'auto' ? 'manual' : 'auto' },
          });
          switching.push(performance.now() - start);
          assert.equal(response.statusCode, 200, response.body);
          assert.equal(response.json().pending, mode === 'auto' ? size + 1 : 0);
          if (mode === 'manual') continue;
          const before = performance.now();
          const claims = await claimJobs(instrumented, 6, capacities(6));
          leasing.push(performance.now() - before);
          assert.equal(new Set(claims.map((job) => job.id)).size, 6);
          await releaseClaims(db, claims[0].token);
        }
      }
      console.log({
        dialect: db.dialect,
        size,
        modeP95ms: percentile(switching),
        batchP95ms: percentile(leasing),
      });
      if (process.env.TRACER_EXPLAIN) {
        for (const { sql, args } of plans.values()) {
          const explain = pg ? 'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) ' : 'EXPLAIN QUERY PLAN ';
          const plan = await db.rows(explain + sql, args);
          console.log(plan.map((row) => row['QUERY PLAN'] ?? row.detail).join('\n'));
        }
      }
    }
  } finally {
    await api.close();
  }
}

const root = mkdtempSync(join(tmpdir(), 'tracer-dispatch-'));
const data = join(root, 'db');
const exec = (command: string, ...args: string[]) =>
  execFileSync(join(bin!, command), args, { stdio: 'pipe', timeout: 30000 });
let started = false;
try {
  if (bin) {
    exec('initdb', '-A', 'trust', '-U', 'tracer', '--no-sync', '-D', data);
    exec(
      'pg_ctl',
      '-D',
      data,
      '-l',
      join(root, 'pg.log'),
      '-o',
      `-k '${root}' -h '' -p 54837`,
      '-w',
      'start',
    );
    started = true;
  }
  const db = await database(
    bin
      ? 'postgresql://tracer@localhost/postgres?host=' + encodeURIComponent(root) + '&port=54837'
      : '',
    ':memory:',
  );
  try {
    await benchmark(db);
  } finally {
    await db.close();
  }
} finally {
  if (started) exec('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
  rmSync(root, { force: true, recursive: true });
}

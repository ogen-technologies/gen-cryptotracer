import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { control, createRun, getRun, insertNode, queue } from '../apps/server/store.ts';
import { capacities, claimJobs } from '../apps/server/jobs.ts';
import type { Store } from '../apps/server/db.ts';
import { vertex, type Run } from '../packages/core/model.ts';

export async function verifyModeSwitch(db: Store) {
  const root = vertex('eth', '0x' + '1'.repeat(40)),
    other = vertex('eth', '0x' + '2'.repeat(40));
  const run = await createRun(db, root, { explorationMode: 'manual' }, 'Modes', false, 0);
  const api = app(db),
    path = '/api/v1/runs/' + run;
  const post = (mode: string, expectedMode?: string) =>
    api.inject({ method: 'POST', url: path + '/mode', payload: { mode, expectedMode } });
  try {
    await insertNode(db, run, other, 1, root.id);
    // Mix a pre-upgrade held job, a dormant receipt and a future provider retry.
    for (const key of ['a', 'b', 'c'])
      await queue(db, run, other.id, 'detail', 1, { tx: key }, key, other.id);
    await db.rows("UPDATE jobs SET state='held' WHERE run=$1 AND id='a'", [run]);
    await db.rows("UPDATE jobs SET wake=$2,attempt=2 WHERE run=$1 AND id='b'", [
      run,
      Date.now() + 60000,
    ]);
    const frozen = () =>
      db.rows('SELECT * FROM jobs WHERE run=$1 AND node=$2 ORDER BY id', [run, other.id]);
    const old = await frozen();
    assert.equal((await getRun(db, run))?.pending, 0);
    await control(db, run, 'pause');
    if (db.dialect === 'pg') {
      await db.atomic(async (q) => {
        await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
        const busy = await post('auto', 'manual');
        assert.equal(busy.statusCode, 503);
        assert.equal(busy.headers['retry-after'], '1');
        assert.match(String(busy.headers['server-timing']), /lock;dur=/);
      });
    }
    assert.equal((await post('auto', 'wrong')).statusCode, 400);
    assert.equal((await post('auto', 'auto')).statusCode, 409);
    const saved = await post('auto', 'manual');
    assert.equal(saved.statusCode, 200, saved.body);
    const point = saved.json<Run>();
    assert.equal(point.options.explorationMode, 'auto');
    assert.equal(point.status, 'paused');
    assert.equal(point.pending, 4);
    assert.equal((await post('auto', 'manual')).json().revision, point.revision);
    assert.deepEqual(await claimJobs(db, 3, capacities(3)), []);
    const ops = (await api.inject(path + '/operations')).json();
    assert.equal(ops.queue.ready, 4);
    assert.equal(ops.ready, 3);
    assert.equal(ops.waiting, 1);
    assert.equal(ops.priorities[0].count, 3);
    await post('manual', 'auto');
    const manual = (await api.inject(path + '/operations')).json();
    assert.equal(manual.queue.held, 4);
    assert.equal(manual.ready, 0);
    assert.deepEqual(manual.waits, []);
    assert.deepEqual(await frozen(), old);
    assert.equal((await api.inject(path + '/branches')).json().items[0].stage, 'held');
    await post('auto');
    await control(db, run, 'resume');
    // Simulate a command committing exactly between preselection and reservation.
    const racing: Store = {
      ...db,
      snapshot: async (fn) => {
        const result = await db.snapshot(fn);
        assert.equal((await post('manual')).json().status, 'waiting');
        return result;
      },
    };
    assert.deepEqual(await claimJobs(racing, 3, capacities(3)), []);
    assert.deepEqual(await frozen(), old);
    assert.equal((await post('auto')).json().status, 'running');
    const leases = await claimJobs(db, 4, capacities(4));
    assert.deepEqual(
      new Set(leases.map((job) => job.id)),
      new Set(['a', 'c', 'history/' + root.id]),
    );
    assert.equal(new Set(leases.map((job) => job.token)).size, 1);
    await control(db, run, 'pause');
    assert.equal((await post('manual')).json().pending, 0);

    // Force identical read snapshots before either reservation can commit.
    await db.rows('UPDATE jobs SET priority_root=NULL WHERE run=$1', [run]);
    await post('auto');
    await control(db, run, 'resume');
    let waiting = 0,
      release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const concurrent: Store = {
      ...db,
      snapshot: async (fn) => {
        const batch = await db.snapshot(fn);
        if (++waiting === 2) release();
        await barrier;
        return batch;
      },
    };
    const [one, two] = await Promise.all([
      claimJobs(concurrent, 1, capacities(1)),
      claimJobs(concurrent, 1, capacities(1)),
    ]);
    assert.equal(one.length, 1);
    assert.equal(two.length, 1);
    assert.notEqual(one[0].id, two[0].id);
    assert.notEqual(one[0].token, two[0].token);
  } finally {
    await api.close();
    await db.rows('DELETE FROM runs WHERE id=$1', [run]);
  }
}

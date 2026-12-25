import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { capacities, claimJobs } from '../apps/server/jobs.ts';
import { control, createRun, getRun, insertNode, queue } from '../apps/server/store.ts';
import { collectionActivity } from '../apps/server/supervision.ts';
import type { Store } from '../apps/server/sql.ts';
import { vertex } from '../packages/core/model.ts';

export async function verifySupervision(db: Store) {
  const api = app(db);
  const [root, parent, child, other, stopped, fresh] = [1, 2, 3, 4, 5, 6].map((i) =>
    vertex('eth', '0x' + i.toString(16).padStart(40, '0')),
  );
  const id = await createRun(db, root, { maxDepth: 4, stops: [stopped.id] });
  const base = '/api/v1/runs/' + id;
  const explore = (node: string) =>
    api.inject({ method: 'POST', url: base + '/branches/explore', payload: { node } });
  const mark = (node: string, enabled: boolean, color?: string) =>
    api.inject({ method: 'PUT', url: base + '/highlights', payload: { node, enabled, color } });
  const withdraw = (node: string) => api.inject({method: 'DELETE', url: base + '/branches/priority?node=' + encodeURIComponent(node)});
  const eligibility = async (node: string) =>
    (
      await api.inject({ url: base + '/branches/eligibility?node=' + encodeURIComponent(node) })
    ).json();
  try {
    await db.atomic(async (q) => {
      await insertNode(q, id, parent, 1, root.id);
      await insertNode(q, id, child, 2, parent.id);
      await insertNode(q, id, other, 1, root.id);
      await insertNode(q, id, stopped, 2, parent.id);
      await insertNode(q, id, fresh, 3, root.id);
      await queue(q, id, parent.id, 'history', 1);
      await q.rows("UPDATE jobs SET state='done' WHERE run=$1", [id]);
      for (let i = 0; i < 7; i++)
        await queue(q, id, child.id, 'detail', 2, { tx: 'proof-' + i }, 'detail-' + i);
      await queue(q, id, stopped.id, 'history', 2);
      await queue(q, id, other.id, 'history', 1);
      await q.rows(
        "UPDATE jobs SET wake=$2,attempt=2,provider='fixture' WHERE run=$1 AND id='detail-0'",
        [id, Date.now() + 600000],
      );
    });
    await control(db, id, 'pause');
    const before = (await getRun(db, id))!;
    assert.equal((await eligibility(parent.id)).state, 'available');
    const posted = await Promise.all([explore(parent.id), explore(parent.id)]);
    for (const response of posted) assert.equal(response.statusCode, 202, response.body);
    assert.equal((await eligibility(parent.id)).state, 'priority');
    assert.equal((await eligibility(parent.id)).canWithdraw, true);
    assert.equal((await eligibility(child.id)).canWithdraw, undefined);
    assert.equal((await withdraw(child.id)).statusCode, 200);
    assert.equal((await eligibility(stopped.id)).state, 'blocked');
    assert.equal((await explore(stopped.id)).statusCode, 409);
    assert.equal((await explore('unknown')).statusCode, 404);
    assert.deepEqual(await claimJobs(db, 3, capacities(3)), []);
    const [branch] = await db.rows(
      'SELECT COUNT(*) AS n FROM jobs WHERE run=$1 AND priority_root=$2',
      [id, parent.id],
    );
    assert.equal(branch.n, 7);
    const [deferred] = await db.rows("SELECT * FROM jobs WHERE run=$1 AND id='detail-0'", [id]);
    assert.equal(deferred.attempt, 2);
    assert.ok(deferred.wake > Date.now());
    for (const r of await Promise.all([mark(child.id, true), mark(child.id, true)]))
      assert.equal(r.statusCode, 200);
    assert.equal((await getRun(db, id))!.marksRevision, 1);
    assert.equal((await getRun(db, id))!.graphRevision, before.graphRevision);
    assert.equal((await getRun(db, id))!.status, 'paused');
    assert.equal((await api.inject({ url: base + '/highlights' })).json()[0].color, '#ff58dc');
    assert.equal((await mark(child.id, true, 'red')).statusCode, 400);
    assert.equal((await mark(child.id, true, '#7ba5ff')).json().mark.color, '#7ba5ff');
    await mark(child.id, true, '#7ba5ff');
    await mark(child.id, true);
    assert.equal((await api.inject({ url: base + '/highlights' })).json()[0].color, '#7ba5ff');
    assert.equal((await getRun(db, id))!.marksRevision, 2);
    assert.equal((await getRun(db, id))!.graphRevision, before.graphRevision);
    assert.equal((await mark('unknown', true)).statusCode, 404);
    await control(db, id, 'resume');
    const first = await claimJobs(db, 4, capacities(4));
    assert.deepEqual(
      first.map((j) => j.priority_root),
      [parent.id, parent.id, parent.id, null],
    );
    const current = await collectionActivity(db, id);
    assert.deepEqual(current.nodes.find((n) => n.id === child.id)?.tasks, [
      { task: 'detail', count: 3 },
    ]);
    await queue(db, id, root.id, 'verify', 0);
    await db.rows(
      "UPDATE jobs SET state='leased',token='test',wake=$2 WHERE run=$1 AND task='verify'",
      [id, Date.now() + 10000],
    );
    await db.rows('UPDATE jobs SET wake=0 WHERE run=$1 AND id=$2', [id, first[0].id]);
    const next = await collectionActivity(db, id);
    assert.equal(next.verifying, 1);
    assert.ok(!next.nodes.some((n) => n.id === root.id));
    assert.equal(next.nodes.find((n) => n.id === child.id)?.tasks[0].count, 2);
    const op = (await api.inject({ url: base + '/operations' })).json();
    assert.equal(op.waiting, 1);
    assert.equal(op.priorities[0].node, parent.id);
    assert.ok(op.ready >= 2);
    const lease = await db.rows("SELECT id,token,cursor,state,wake FROM jobs WHERE run=$1 AND node=$2 ORDER BY id", [id, child.id]);
    await explore(other.id);
    await Promise.all([withdraw(parent.id), withdraw(parent.id)]);
    assert.deepEqual(await db.rows("SELECT id,token,cursor,state,wake FROM jobs WHERE run=$1 AND node=$2 ORDER BY id", [id, child.id]), lease);
    assert.equal((await eligibility(parent.id)).state, 'available');
    assert.equal((await eligibility(other.id)).canWithdraw, true);
    await control(db, id, 'pause');
    assert.deepEqual(await collectionActivity(db, id), { nodes: [], verifying: 0 });
    assert.equal((await explore(fresh.id)).statusCode, 202);
    const [seed] = await db.rows(
      'SELECT node,depth,priority_root FROM jobs WHERE run=$1 AND node=$2',
      [id, fresh.id],
    );
    assert.equal(seed.depth, 3);
    assert.equal(seed.priority_root, fresh.id);
    await mark(child.id, false);
    assert.deepEqual((await api.inject({ url: base + '/highlights' })).json(), []);
  } finally {
    await api.inject({ method: 'DELETE', url: base });
    assert.equal((await db.rows('SELECT 1 FROM jobs WHERE run=$1', [id])).length, 0);
    await api.close();
  }
}

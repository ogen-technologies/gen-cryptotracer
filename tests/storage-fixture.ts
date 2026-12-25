import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { app } from '../apps/server/app.ts';
import type { Store } from '../apps/server/sql.ts';
import {
  branchCleanupPage,
  branchImpact,
  applyBranch,
  editExclusion,
} from '../apps/server/storage/branches.ts';
import { calculationImpact, queuePurge, purgePage } from '../apps/server/storage/maintenance.ts';
import { createRun, insertNode, insertEvent, queue, control } from '../apps/server/store.ts';
import { vertex, relation, type Run } from '../packages/core/model.ts';
import type { OperationsOverview } from '../packages/core/supervision.ts';
import { storageStatus } from '../packages/core/storage.ts';
import { payment } from './simulation-store.ts';

import { start, controlSimulation } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { stats } from '../apps/server/storage/usage.ts';
import { scenarioCapacityMessage } from '../apps/server/storage/capacity.ts';

async function verifyScenarioBudget(db: Store, second: Store) {
  const seed = payment(1, 'payer', 'recipient', 100);
  const id = await createRun(db, seed.from);
  try {
    await insertEvent(db, id, seed);
    const sim = await start(db, id, { seed: seed.id });
    const checkpoint = () =>
      db.rows('SELECT id,payload FROM sim_work WHERE sim=$1 ORDER BY id', [sim.id]);
    const tasks = await checkpoint();
    await db.rows(
      "INSERT INTO sim_lookup_receipts(run,chain,tx,data,anchor) VALUES($1,'tron','unrelated',$2,'{}')",
      [id, 'x'.repeat(8000)],
    );
    const [current] = await db.rows('SELECT scenario_used FROM storage_cases WHERE run=$1', [id]);
    await db.rows('UPDATE storage_cases SET cap=$2 WHERE run=$1', [
      id,
      2 * (current.scenario_used + 200),
    ]);
    const writes = await Promise.allSettled(
      [db, second].map((s, i) =>
        s.rows(
          "INSERT INTO sim_lookup_receipts(run,chain,tx,data,anchor) VALUES($1,'tron',$2,$3,'{}')",
          [id, 'other' + i, 'a'.repeat(80)],
        ),
      ),
    );
    assert.equal(writes.filter((w) => w.status === 'fulfilled').length, 1);
    await simulate(db, { threads: 1, untilIdle: true });
    const [stopped] = await db.rows('SELECT status,error FROM simulations WHERE id=$1', [sim.id]);
    assert.deepEqual([stopped.status, stopped.error], ['paused', scenarioCapacityMessage]);
    assert.deepEqual(await checkpoint(), tasks);
    assert.deepEqual(
      await db.rows('SELECT token FROM sim_work WHERE sim=$1 AND token IS NOT NULL', [sim.id]),
      [],
    );
    await insertEvent(second, id, payment(2, 'recipient', 'next', 10));
    assert.equal((await db.rows('SELECT status FROM runs WHERE id=$1', [id]))[0].status, 'running');
    const report = await stats(db, id);
    assert.equal(report.blocked, '');
    assert.equal(report.scenarioLimit, Math.floor(report.limit / 2));
    assert.equal(
      report.scenarioUsed,
      report.categories.filter((c) => c.kind.startsWith('sim')).reduce((n, c) => n + c.bytes, 0),
    );
    await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [id]);
    await controlSimulation(db, id, sim.id, 'resume');
    await simulate(db, { threads: 1, untilIdle: true });
    assert.equal(
      (await db.rows('SELECT status FROM simulations WHERE id=$1', [sim.id]))[0].status,
      'complete',
    );
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

export async function verifyStorage(db: Store, second = db) {
  await verifyScenarioBudget(db, second);
  const wallet = (n: string) => vertex('tron', n);
  const root = wallet('root'),
    a = wallet('alice'),
    extra = wallet('boundary');
  const id = await createRun(db, root, {}, 'Storage fixture');
  const used = async () =>
    Number((await db.rows('SELECT used FROM storage_cases WHERE run=$1', [id]))[0].used);
  const preview = (nodes: string[]) => db.snapshot((q) => branchImpact(q, id, nodes, db.dialect));
  const baseline = await used();
  await db.rows('UPDATE storage_cases SET cap=$2 WHERE run=$1', [id, baseline + 190]);
  const simultaneous = await Promise.allSettled(
    [db, second].map((s, i) =>
      s.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, 'key' + i, 'é'.repeat(45)]),
    ),
  );
  assert.equal(simultaneous.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal((await db.rows('SELECT status FROM runs WHERE id=$1', [id]))[0].status, 'paused');
  assert.equal((await db.rows('SELECT COUNT(*) AS n FROM notes WHERE run=$1', [id]))[0].n, 1);
  const api = app(db);
  const checkStatus = async (label: string, issue: 'quota' | 'review') => {
    const summary = (await api.inject('/api/v1/runs/' + id + '/operations?view=summary')).json<OperationsOverview>();
    assert.deepEqual(summary.diagnosis, { label, action: 'storage' });
    const eligibility = await api.inject('/api/v1/runs/' + id + '/branches/eligibility?node=' + encodeURIComponent(root.id));
    assert.deepEqual(eligibility.json(), { state: 'blocked', reason: label });
    const run = (await api.inject('/api/v1/runs')).json<Run[]>().find(r => r.id === id);
    assert.equal(run?.storageIssue, issue);
    assert.equal(run?.status, 'paused');
    const report = await stats(db, id);
    assert.equal(report.blocked, 'capacity');
    assert.equal(storageStatus(report).storageIssue, issue);
  };
  try {
    // The failed insertion was rolled back. Verify the pause without claiming
    // that the remaining free bytes are zero, or clearing the block by reading.
    await checkStatus('Stockage à vérifier', 'review');
    await db.rows('UPDATE storage_cases SET cap=used WHERE run=$1', [id]);
    await checkStatus('Limite de stockage atteinte', 'quota');
  } finally {
    await api.close();
  }
  await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [id]);
  await assert.rejects(
    db.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, 'second', 'x']),
    /stockage/,
  );
  await control(db, id, 'resume');
  const event = payment(1, 'root', 'alice', 300);
  const shared = relation(
    { ...event.proof, position: 'second' },
    root,
    wallet('keep'),
    'transfer',
    event.asset,
    '15',
  );
  const edges = [
    event,
    shared,
    payment(2, 'alice', 'bob', 200),
    payment(3, 'bob', 'boundary', 90),
    payment(4, 'orphan', 'alice', 10),
    payment(5, 'linked', 'alice', 40),
    payment(6, 'linked', 'keep', 10),
  ];
  const version = randomUUID(),
    sim = randomUUID(),
    other = randomUUID(),
    separate = randomUUID();
  await db.atomic(async (q) => {
    for (const n of new Set(edges.flatMap((e) => [e.from.value, e.to.value])))
      if (n !== root.value) await insertNode(q, id, wallet(n), 1, root.id);
    for (const e of edges) await insertEvent(q, id, e);
    for (const tx of new Set(edges.map((e) => e.proof.tx))) {
      const observations = edges.filter((e) => e.proof.tx === tx);
      await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
        id,
        'tron',
        tx,
        JSON.stringify({ proof: observations[0].proof, events: observations }),
      ]);
    }
    await q.rows('INSERT INTO exploration_seeds(run,node,vertex,active) VALUES($1,$2,$3,0)', [
      id,
      extra.id,
      JSON.stringify(extra),
    ]);
    await q.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, a.id, 'private']);
    await q.rows("INSERT INTO node_tags(run,node,title,lookup,foreground,background) VALUES($1,$2,'Treasury','treasury','#ffffff','#002244')", [id, a.id]);
    await queue(q, id, a.id, 'history', 1);
    await q.rows(
      "INSERT INTO sim_versions(id,run,revision,coverage,frozen) VALUES($1,$2,998,'{}',1)",
      [version, id],
    );
    await q.rows('INSERT INTO sim_events(version,id,payload) VALUES($1,$2,$3)', [
      version,
      event.id,
      JSON.stringify(event),
    ]);
    for (const s of [sim, other])
      await q.rows(
        "INSERT INTO simulations(id,version,identity,seed,title,created,status) VALUES($1,$2,$1,$3,'calculation',0,'complete')",
        [s, version, event.id],
      );
    for (let i = 0; i < 5; i++)
      await q.rows(
        "INSERT INTO sim_results(sim,id,reading,complete,payload) VALUES($1,$2,'whole',1,'{}')",
        [sim, String(i)],
      );
    await q.rows('INSERT INTO sim_investigations(run,id) VALUES($1,$2)', [id, separate]);
  });
  const before = await used();
  const scope = await preview([a.id]);
  assert.deepEqual(scope.nodes, [a.id, wallet('bob').id, wallet('orphan').id].sort());
  assert.equal(scope.shared, 1);
  assert.equal(scope.notes, 1);
  assert.equal(scope.tags, 1);
  assert.ok(scope.protected.includes(extra.id));
  await assert.rejects(preview([root.id]), /protégée/);
  await assert.rejects(applyBranch(db, id, [a.id], 'outdated', 'purge'), /changé/);
  const hidden = await applyBranch(db, id, [a.id], scope.digest, 'exclude');
  assert.equal((await db.rows('SELECT 1 FROM node_tags WHERE run=$1', [id])).length, 0);
  assert.equal((await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, a.id])).length, 0);
  assert.equal(
    (await db.rows('SELECT 1 FROM receipts WHERE run=$1 AND tx=$2', [id, event.proof.tx])).length,
    1,
  );
  assert.equal((await db.rows('SELECT 1 FROM sim_events WHERE version=$1', [version])).length, 1);
  await editExclusion(db, id, hidden.id, false);
  assert.equal((await db.rows('SELECT title FROM node_tag_records WHERE run=$1', [id]))[0].title, 'Treasury');
  assert.equal(
    (await db.rows('SELECT body FROM notes WHERE run=$1 AND node=$2', [id, a.id]))[0].body,
    'private',
  );
  assert.equal(await used(), before);
  await db.rows('UPDATE storage_cases SET cap=1 WHERE run=$1', [id]);
  const gone = await applyBranch(db, id, [a.id], (await preview([a.id])).digest, 'purge');
  while (await branchCleanupPage(db, 1)) {}
  assert.equal((await db.rows('SELECT 1 FROM node_tags WHERE run=$1', [id])).length, 0);
  assert.equal(
    (await db.rows('SELECT 1 FROM jobs WHERE run=$1 AND node=$2', [id, a.id])).length,
    0,
  );
  assert.ok((await used()) < before);
  await editExclusion(db, id, gone.id, false);
  assert.equal((await db.rows('SELECT 1 FROM branch_nodes WHERE run=$1', [id])).length, 0);
  assert.equal((await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, a.id])).length, 0);
  const impact = await calculationImpact(db, id, sim);
  assert.equal(impact.shared, 1);
  await queuePurge(db, id, sim, impact.digest);
  let pages = 0;
  while (await purgePage(db, 2)) assert.ok(++pages < 30);
  assert.ok(pages >= 3);
  assert.equal(
    (await db.rows('SELECT id FROM simulations WHERE version=$1', [version]))[0].id,
    other,
  );
  assert.equal(
    (await db.rows('SELECT 1 FROM sim_investigations WHERE run=$1 AND id=$2', [id, separate]))
      .length,
    1,
  );
  await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [id]);
  const keep = wallet('keep'),
    linked = wallet('linked');
  const sharedEdge = edges.at(-1)!;
  await db.atomic((q) => insertEvent(q, id, payment(30, 'linked', 'root', 3)));
  // Two overlapping removals cannot resurrect an edge to a permanently purged node.
  const linkMask = await applyBranch(
    db,
    id,
    [keep.id],
    (await preview([keep.id])).digest,
    'exclude',
  );
  assert.equal(
    (await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, linked.id])).length,
    1,
  );
  {
    const linkPurge = await applyBranch(
      db,
      id,
      [linked.id],
      (await preview([linked.id])).digest,
      'purge',
    );
    while (await branchCleanupPage(db, 1)) {}
    await editExclusion(db, id, linkPurge.id, false);
    await editExclusion(db, id, linkMask.id, false);
    assert.deepEqual(
      await db.rows('SELECT 1 FROM events WHERE run=$1 AND id=$2', [id, sharedEdge.id]),
      [],
    );
  }
  await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  assert.equal((await db.rows('SELECT 1 FROM storage_units WHERE run=$1', [id])).length, 0);
}

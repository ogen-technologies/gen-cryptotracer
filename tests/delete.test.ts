import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { createRun, getRun } from '../apps/server/store.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';
import { allChains, vertex } from '../packages/core/model.ts';
import { exampleId, seedExample } from '../apps/server/example.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyLargeDeletion } from './case-deletion-fixture.ts';
import { deletionPage, listDeletions, requestDeletion } from '../apps/server/case-deletion.ts';
import { randomUUID } from 'node:crypto';

test('large SQLite case deletion survives a server restart and leaves other cases writable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-delete-'));
  try { t.diagnostic(await verifyLargeDeletion(join(dir, 'case.sqlite'))); }
  finally { await rm(dir, { recursive: true, force: true }); }
});

test('a failed export cleanup keeps its ticket and reservation until an idempotent retry succeeds', async t => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, vertex('eth', 'root'));
  const file = randomUUID();
  await db.rows("INSERT INTO case_exports(id,run,data,updated) VALUES($1,$2,'{}',0)", [file, id]);
  await db.rows("INSERT INTO sim_versions(id,run,revision,coverage) VALUES('v',$1,1,'{}')", [id]);
  await db.rows("INSERT INTO simulations(id,version,identity,seed,title,created,status) VALUES('s','v','s','root','s',0,'queued')");
  await db.rows("INSERT INTO sim_work(id,sim,payload) VALUES('w','s','{}')");
  await db.rows("INSERT INTO sim_events(version,id,payload) VALUES('v','e','{}')");
  await Promise.all([requestDeletion(db, id), requestDeletion(db, id)]);
  const inaccessible = async () => { throw Error('export volume unavailable'); };
  while ((await listDeletions(db))[0].phase !== 'files') await deletionPage(db, id, inaccessible);
  await assert.rejects(deletionPage(db, id, inaccessible), /export volume/);
  assert.equal((await db.rows('SELECT id FROM case_exports WHERE run=$1', [id]))[0].id, file);
  await db.rows('UPDATE case_deletions SET attempts=4 WHERE run=$1', [id]);
  assert.equal((await listDeletions(db))[0].phase, 'failed');
  await requestDeletion(db, id);
  const [resumed] = await listDeletions(db);
  assert.equal(resumed.phase, 'files');
  assert.ok(resumed.removed >= 4);
  await deletionPage(db, id, async ids => { assert.deepEqual(ids, [file]); });
  await deletionPage(db, id, inaccessible);
  assert.deepEqual(await listDeletions(db), []);
  assert.deepEqual(await db.rows('SELECT id FROM sim_work'), []);
  assert.deepEqual(await db.rows('SELECT id FROM sim_events'), []);
  assert.equal((await db.rows('SELECT used FROM storage_policy'))[0].used, 0);
});
test('supprimer un dossier actif annule ses baux, efface les données liées et écarte une réponse reçue après la suppression', async (t) => {
  const db = await database('', ':memory:'),
    api = app(db);
  t.after(async () => {
    await api.close();
    await db.close();
  });
  await seedExample(db);
  const root = vertex('eth', '0x' + '1'.repeat(40)),
    id = await createRun(db, root);
  await db.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, root.id, 'privée']);
  await db.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [id, 'eth', 'tx', '{}']);
  await db.rows('INSERT INTO gaps(run,job,node,reason) VALUES($1,$2,$3,$4)', [
    id,
    'test',
    root.id,
    'test',
  ]);
  let release!: () => void, opened!: () => void;
  const wait = new Promise<void>((r) => (release = r)),
    entered = new Promise<void>((r) => (opened = r));
  const pin = { hash: 'pin', height: 1, time: 1 };
  const providers = Object.fromEntries(
    allChains.map((chain): [string, Adapter] => [
      chain,
      {
        chain,
        async anchor() {
          return pin;
        },
        async block() {
          return pin;
        },
        async history() {
          opened();
          await wait;
          return { ids: ['late'], next: null };
        },
        async transaction() {
          throw Error();
        },
      },
    ]),
  ) as Adapters;
  const work = tick(db, providers);
  await entered;
  const remove = (key: string) => api.inject({ url: '/api/v1/runs/' + key, method: 'DELETE' });
  try {
    assert.equal((await remove(id)).statusCode, 204);
  } finally {
    release();
    await work;
  }
  assert.equal((await remove(id)).statusCode, 204);
  assert.equal(await getRun(db, id), undefined);
  for (const tbl of ['nodes', 'jobs', 'notes', 'receipts', 'gaps', 'events'])
    assert.deepEqual(await db.rows('SELECT 1 FROM ' + tbl + ' WHERE run=$1', [id]), []);
  assert.equal((await getRun(db, exampleId))!.events, 49);
  await remove(exampleId);
  await seedExample(db);
  assert.equal(await getRun(db, exampleId), undefined);
  assert.deepEqual((await api.inject('/api/v1/runs')).json(), []);
});

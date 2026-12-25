import { verifyPrimaryStorage } from './primary-storage-fixture.ts';
import { measure, stats } from '../apps/server/storage/usage.ts';
import { ensureAvailable } from '../apps/server/storage/capacity.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { database } from '../apps/server/db.ts';
import { createRun } from '../apps/server/store.ts';
import { inventoryPage } from '../apps/server/storage/usage.ts';
import { vertex } from '../packages/core/model.ts';
import { storageStatus } from '../packages/core/storage.ts';
import { verifyStorage } from './storage-fixture.ts';

test('Le diagnostic distingue les quotas du projet, la réserve disque et une vérification en attente', () => {
  const usage = { used: 3, limit: 10, instanceUsed: 20, instanceLimit: 80, projectUsed: 5, projectLimit: 10,
    free: 500, reserve: 100, blocked: '' };
  assert.equal(storageStatus(usage).storageLevel, 0);
  assert.equal(storageStatus({ ...usage, projectUsed: 8 }).storageLevel, 80);
  assert.equal(storageStatus({ ...usage, projectUsed: 10 }).storageIssue, 'quota');
  assert.equal(storageStatus({ ...usage, instanceUsed: 80 }).storageIssue, 'quota');
  assert.equal(storageStatus({ ...usage, free: 100, blocked: 'capacity' }).storageIssue, 'reserve');
  assert.equal(storageStatus({ ...usage, free: null, blocked: 'capacity' }).storageIssue, 'review');
});

test('atomic quotas, reversible branches, shared receipts and selective batched purge', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyStorage(db);
  } finally {
    await db.close();
  }
});
test('existing cases are metered once across restarts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-inventory-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'case.sqlite');
  const old = await database('', file, true);
  const id = await createRun(old, vertex('tron', 'root'), {}, 'Existing case');
  for (let i = 0; i < 7; i++)
    await old.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, String(i), 'é']);
  await old.close();
  const first = await database('', file);
  await assert.rejects(
    first.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, 'more', 'é']),
    /Inventaire/,
  );
  await inventoryPage(first, 2);
  await first.close();
  const db = await database('', file);
  try {
    while (await inventoryPage(db, 2)) {}
    const [{ bytes }] = await db.rows(
      "SELECT bytes FROM storage_units WHERE kind='notes' AND run=$1",
      [id],
    );
    assert.equal(bytes, 7 * (64 + 1 + 2));
    await db.rows('DELETE FROM notes WHERE run=$1', [id]);
    assert.equal(
      (await db.rows("SELECT bytes FROM storage_units WHERE kind='notes' AND run=$1", [id]))[0]
        .bytes,
      0,
    );
  } finally {
    await db.close();
  }
});

test('instance and disk limits reject a whole batch and release only the matching export reservation', async (t) => {
  const { reserveFile, finishFile } = await import('../apps/server/storage/usage.ts');
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, vertex('tron', 'storage-root'));
  const [initial] = await db.rows('SELECT used FROM storage_policy WHERE id=1');
  await db.rows('UPDATE storage_policy SET cap=used+220,reserve=1 WHERE id=1');
  await assert.rejects(
    db.atomic(async (q) => {
      for (const n of ['one', 'two'])
        await q.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, n, 'x'.repeat(75)]);
    }),
    /stockage/,
  );
  assert.equal((await db.rows('SELECT used FROM storage_policy WHERE id=1'))[0].used, initial.used);
  assert.deepEqual(await db.rows('SELECT body FROM notes WHERE run=$1', [id]), []);
  await reserveFile(db, 'first', id, 180, tmpdir());
  await assert.rejects(reserveFile(db, 'second', id, 60, tmpdir()), /stockage/);
  await finishFile(db, 'first', 30);
  await reserveFile(db, 'second', id, 60, tmpdir());
  await finishFile(db, 'second');
  assert.equal((await db.rows('SELECT files FROM storage_policy WHERE id=1'))[0].files, 30);
  await finishFile(db, 'first');
  await db.rows("UPDATE storage_cases SET blocked='' WHERE run=$1", [id]);
  await db.rows('UPDATE storage_policy SET cap=cap+4000,db_free=reserve-1 WHERE id=1');
  await assert.rejects(
    db.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [id, 'root', 'x']),
    /stockage/,
  );
});

test('migration preserves stored evidence, pauses only automatic root jobs and runs once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-scenario-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'case.sqlite');
  const db = await database('', file);
  const id = await createRun(db, vertex('tron', 'root'));
  await db.rows('INSERT INTO sim_versions(id,run,revision,coverage,frozen) VALUES($1,$2,99,$3,1)', [
    'version',
    id,
    JSON.stringify({ automatic: { reason: 'split' } }),
  ]);
  for (const [sim, status, target] of [
    ['legacy', 'running', null],
    ['user', 'running', '{}'],
    ['finished', 'complete', null],
  ]) {
    await db.rows(
      "INSERT INTO simulations(id,version,identity,seed,title,created,status,target) VALUES($1,'version',$1,'s','test',0,$2,$3)",
      [sim, status, target],
    );
    await db.rows(
      "INSERT INTO sim_work(id,sim,payload,token,wake) VALUES($1,$1,'{}','lease',123)",
      [sim],
    );
  }
  const [before] = await db.rows('SELECT used,scenario_used FROM storage_cases WHERE run=$1', [id]);
  for (const op of ['insert', 'update', 'delete'])
    await db.rows('DROP TRIGGER scenario_total_' + op);
  await db.rows('ALTER TABLE storage_cases RENAME COLUMN scenario_used TO legacy_count');
  await db.close();
  const next = await database('', file);
  assert.deepEqual(
    (await next.rows('SELECT used,scenario_used FROM storage_cases WHERE run=$1', [id]))[0],
    before,
  );
  const state = (q: typeof next) =>
    q.rows(
      'SELECT s.id,s.status,w.token FROM simulations s JOIN sim_work w ON w.sim=s.id ORDER BY s.id',
    );
  assert.deepEqual(
    (await state(next)).map((s) => [s.id, s.status, s.token]),
    [
      ['finished', 'complete', 'lease'],
      ['legacy', 'paused', null],
      ['user', 'running', 'lease'],
    ],
  );
  await next.rows("UPDATE simulations SET status='queued' WHERE id='legacy'");
  await next.close();
  const again = await database('', file);
  t.after(() => again.close());
  assert.equal((await state(again)).find((s) => s.id === 'legacy')?.status, 'queued');
});

test('Les nœuds principaux partagent la carte et le projet, avec reprise locale et contrôles différés', async t => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  await verifyPrimaryStorage(db);
});

test('Une sonde périmée ne devient pas un disque plein et la vérification relit le volume', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-probe-'));
  const file = join(dir, 'free-kib');
  const old = process.env.TRACER_DB_PROBE;
  const db = await database('', ':memory:');
  t.after(async () => {
    if (old == null) delete process.env.TRACER_DB_PROBE;
    else process.env.TRACER_DB_PROBE = old;
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const id = await createRun(db, vertex('tron', 'probe'));
  await db.rows('UPDATE storage_policy SET probe_required=1,reserve=128');
  process.env.TRACER_DB_PROBE = file;
  const issue = async () => storageStatus(await stats(db, id)).storageIssue;
  for (const value of ['', 'NaN', '-1', '123']) {
    await writeFile(file, value);
    if (value === '123') await utimes(file, 0, 0);
    await measure(db);
    assert.equal(await issue(), 'probe');
    await assert.rejects(db.atomic(q => ensureAvailable(q, id)), { statusCode: 503 });
  }
  await writeFile(file, '0');
  await measure(db);
  assert.equal(await issue(), 'reserve');
  await writeFile(file, '2');
  const now = new Date(Date.now() + 10);
  await utimes(file, now, now);
  await db.atomic(q => ensureAvailable(q, id));
  assert.equal(await issue(), undefined);
  await db.rows("INSERT INTO storage_files(id,bytes,updated) VALUES('pending',1900,1)");
  await db.rows('UPDATE storage_policy SET baseline=used-20,files=1900');
  assert.equal(await issue(), 'reserve');
  await assert.rejects(db.atomic(q => ensureAvailable(q, id)), { statusCode: 507 });
  await db.rows("UPDATE storage_files SET updated=0");
  assert.equal(await issue(), undefined);
  await db.rows("INSERT INTO storage_scan(kind,owner,run) VALUES('notes',$1,$1)", [id]);
  assert.equal(await issue(), 'inventory');
  await assert.rejects(db.atomic(q => ensureAvailable(q, id)), { statusCode: 503 });
});

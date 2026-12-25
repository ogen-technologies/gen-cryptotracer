import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { database } from '../apps/server/db.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { createRun, getRun } from '../apps/server/store.ts';
import { app } from '../apps/server/app.ts';
import { vertex } from '../packages/core/model.ts';
import { executeJob, type Adapters } from '../apps/server/engine.ts';
import { capacities, claimJobs } from '../apps/server/jobs.ts';
import { PendingReads } from '../apps/server/reads.ts';
import { verifySupervision } from './supervision-fixture.ts';

test('La supervision utilise les baux valides, déduplique les commandes et partage les créneaux', async () => {
  const db = await database('', ':memory:');
  try {
    await verifySupervision(db);
  } finally {
    await db.close();
  }
});

test('Une priorité ajoutée pendant une lecture est héritée par les nouveaux travaux', async () => {
  const db = await database('', ':memory:'),
    api = app(db);
  try {
    const n = vertex('eth', '0x' + '1'.repeat(40)),
      id = await createRun(db, n);
    const [job] = await claimJobs(db, 1, capacities(1));
    const adapter = {
      anchor: async () => ({ height: 1, hash: 'ref' }),
      block: async () => ({ hash: 'ref' }),
      history: async () => ({ ids: ['tx-a', 'tx-b'], next: null }),
    };
    const response = await api.inject({
      method: 'POST',
      url: '/api/v1/runs/' + id + '/branches/explore',
      payload: { node: n.id },
    });
    assert.equal(response.statusCode, 202);
    await executeJob(db, { eth: adapter } as unknown as Adapters, job, new PendingReads());
    const rows = await db.rows("SELECT priority_root FROM jobs WHERE run=$1 AND task='detail'", [
      id,
    ]);
    assert.deepEqual(
      rows.map((r) => r.priority_root),
      [n.id, n.id],
    );
  } finally {
    await api.close();
    await db.close();
  }
});

test('Les repères suivent les annotations, la sauvegarde conserve les priorités et les anciennes copies restent lisibles', async () => {
  const db = await database('', ':memory:'),
    directory = await mkdtemp(join(tmpdir(), 'atlas-marks-'));
  const signal = new AbortController().signal;
  try {
    const root = vertex('eth', '0x' + 'a'.repeat(40)),
      id = await createRun(db, root);
    await db.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3)', [id, root.id, '#7ba5ff']);
    await db.rows('UPDATE jobs SET priority_root=$2 WHERE run=$1', [id, root.id]);
    for (const [kind, notes, expected] of [
      ['transmission', false, 0],
      ['transmission', true, 1],
      ['backup', false, 1],
    ] as const) {
      const file = join(directory, kind + notes + '.sqlite');
      const manifest = await makeSnapshot(db, id, file, kind, notes, {}, signal, () => {});
      assert.equal(manifest.counts.highlights, expected);
      const image = new DatabaseSync(file);
      if (expected) assert.equal(image.prepare('SELECT color FROM highlights').get()!.color, '#7ba5ff');
      if (kind === 'transmission') {
        assert.equal(image.prepare('SELECT priority_root FROM jobs').get()!.priority_root, null);
        image.close();
        continue;
      }
      const copy = await restoreSnapshot(db, file, signal);
      assert.equal((await getRun(db, copy.id))!.status, 'paused');
      assert.equal(
        (await db.rows('SELECT color FROM highlights WHERE run=$1 AND node=$2', [copy.folder,root.id]))[0].color,
        '#7ba5ff',
      );
      assert.equal(
        (await db.rows('SELECT priority_root FROM jobs WHERE run=$1', [copy.id]))[0].priority_root,
        root.id,
      );
      image.exec('ALTER TABLE highlights DROP COLUMN color');
      const monochrome = await restoreSnapshot(db, file, signal);
      assert.equal((await db.rows('SELECT color FROM highlights WHERE run=$1', [monochrome.folder]))[0].color, '#ff58dc');
      image.exec(
        'DROP TABLE highlights; DROP INDEX jobs_priority; DROP INDEX jobs_priority_owner; ALTER TABLE jobs DROP COLUMN priority_root',
      );
      delete manifest.counts.highlights;
      image.prepare('UPDATE archive_info SET manifest=?').run(JSON.stringify(manifest));
      image.close();
      const legacy = await restoreSnapshot(db, file, signal);
      assert.deepEqual(await db.rows('SELECT node FROM highlights WHERE run=$1', [legacy.folder]), []);
    }
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('une sauvegarde matérialise les branches manuelles inactives sans modifier la file source', async t => {
  const db = await database('', ':memory:');
  const dir = await mkdtemp(join(tmpdir(), 'tracer-manual-archive-'));
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); await rm(dir, { recursive: true, force: true }); });
  const point = await createRun(db, vertex('eth', '0x' + 'a'.repeat(40)));
  const reply = await api.inject({ method: 'POST', url: '/api/v1/runs/' + point + '/mode', payload: { mode: 'manual' } });
  assert.equal(reply.json().pending, 0);
  const file = join(dir, 'manual.sqlite'), signal = new AbortController().signal;
  await makeSnapshot(db, point, file, 'backup', true, {}, signal, () => {});
  const image = new DatabaseSync(file);
  try {
    assert.equal(image.prepare('SELECT state FROM jobs').get()?.state, 'held');
    assert.equal((await db.rows('SELECT state FROM jobs WHERE run=$1', [point]))[0].state, 'ready');
  } finally { image.close(); }
  const restored = await restoreSnapshot(db, file, signal);
  const restoredMode = await api.inject({ method: 'POST', url: '/api/v1/runs/' + restored.id + '/mode', payload: { mode: 'auto' } });
  assert.equal(restoredMode.json().pending, 1);
  assert.equal(restoredMode.json().status, 'paused');
});

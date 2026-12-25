import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { createAtlas } from '../apps/server/atlas-storage.ts';
import { createFolder, retirePrimary } from '../apps/server/project-folders.ts';
import { control, createRun, getRun, restartPrimary } from '../apps/server/store.ts';
import { capacityMessage, pauseCapacity } from '../apps/server/storage/capacity.ts';
import { enforceStorageLimits } from '../apps/server/storage/maintenance.ts';
import { stats } from '../apps/server/storage/usage.ts';
import { requestAccount } from '../apps/server/profile-worker.ts';
import { recordPageGaps } from '../apps/server/engine.ts';
import type { Job } from '../apps/server/jobs.ts';
import type { Store } from '../apps/server/sql.ts';
import { vertex, type Run } from '../packages/core/model.ts';
import { storageStatus, type StorageReport } from '../packages/core/storage.ts';

export async function verifyPrimaryStorage(db: Store) {
  const api = app(db);
  const project = 'primary-storage';
  const root = vertex('tron', 'primary-a');
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Investigation',1)", [project]);
  const atlas = await createAtlas(db, project);
  const a = await createRun(db, root, {}, 'First', false, 1, project);
  const b = await createRun(db, vertex('tron', 'primary-b'), {}, 'Second', false, 1, project);
  const folder = await createFolder(db, project, 'Evidence');
  const read = (id: string) => stats(db, id);
  const blocked = async (id: string) =>
    (await db.rows('SELECT blocked FROM storage_cases WHERE run=$1', [id]))[0].blocked;
  const points = async () => (await api.inject('/api/v1/projects/' + project)).json<{ points: Run[] }>().points;
  const post = (id: string, action: string, payload = {}) =>
    api.inject({ method: 'POST', url: '/api/v1/runs/' + id + '/storage/' + action, payload });
  const full = (id: string) => db.rows('UPDATE storage_cases SET cap=used WHERE run=$1', [id]);
  try {
    await requestAccount(db, a, root.id, 'identity', true);
    // The trigger refuses the batch but its rollback leaves all gauges below the cap.
    await db.rows('UPDATE storage_cases SET cap=used+10 WHERE run=$1', [a]);
    await assert.rejects(db.rows("INSERT INTO notes(run,node,body) VALUES($1,'test','failed')", [a]),
      { statusCode: 507 });
    assert.equal((await getRun(db, a))?.status, 'paused');
    assert.equal((await getRun(db, b))?.status, 'running');
    assert.equal((await points()).find(r => r.id === a)?.storageIssue, 'review');
    const report = (await api.inject('/api/v1/projects/' + project + '/atlas/storage')).json<StorageReport>();
    assert.equal(report.members?.length, 3);
    assert.equal(report.members?.find(m => m.id === a)?.storageIssue, 'review');
    assert.equal(report.members?.find(m => m.id === b)?.storageIssue, undefined);
    assert.equal(report.categories.reduce((n, c) => n + c.bytes, 0), report.projectUsed);
    assert.equal(report.used, (await read(a)).atlasUsed);
    assert.equal(await blocked(a), 'capacity');
    await full(b);
    await enforceStorageLimits(db);
    await db.rows('UPDATE runs SET reason=$2 WHERE id=$1', [a, capacityMessage]);
    const old = (await getRun(db, a))!;
    assert.equal((await post(atlas, 'resume')).statusCode, 200);
    const verified = (await getRun(db, a))!;
    assert.equal(verified.status, 'paused');
    assert.equal(verified.reason, '');
    assert.ok(verified.revision > old.revision);
    assert.equal(await blocked(a), '');
    assert.equal(await blocked(b), 'capacity');
    assert.equal((await post(b, 'resume')).statusCode, 507);
    assert.equal((await post(b, 'limit', { scope: 'typo', limitMiB: 16 })).statusCode, 400);
    assert.equal((await post(b, 'limit', { limitMiB: 16 })).statusCode, 200);
    assert.equal(await blocked(b), '');
    assert.equal((await getRun(db, b))?.status, 'paused');
    await requestAccount(db, a, root.id, 'identity', true);
    assert.equal((await db.rows('SELECT state FROM profile_requests WHERE run=$1', [a]))[0].state, 'queued');

    await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [a]);
    await control(db, a, 'resume');
    await control(db, b, 'resume');
    await full(atlas);
    await enforceStorageLimits(db);
    assert.equal(storageStatus(await read(a)).storageScope, 'atlas');
    assert.equal(await blocked(folder), '');
    assert.equal((await getRun(db, b))?.status, 'paused');
    await assert.rejects(control(db, a, 'resume'), /carte commune/);
    await assert.rejects(restartPrimary(db, a, {}), /carte commune/);
    await assert.rejects(createRun(db, vertex('tron','third'), {}, 'Third', false, 1, project), /carte commune/);
    assert.equal((await points()).length, 2);
    assert.equal((await post(atlas, 'limit', { limitMiB: 32 })).statusCode, 200);
    assert.equal(await blocked(a), '');
    assert.equal(await blocked(b), '');
    assert.equal((await getRun(db, a))?.status, 'paused');
    await full(project);
    await enforceStorageLimits(db);
    assert.equal(storageStatus(await read(a)).storageScope, 'project');
    assert.equal(await blocked(project), 'capacity');
    assert.equal(await blocked(folder), 'capacity');
    assert.equal((await post(a, 'limit', { scope: 'project', limitMiB: 64 })).statusCode, 200);
    for (const id of [project, atlas, a, b, folder]) assert.equal(await blocked(id), '');
    await db.atomic(q => retirePrimary(q, a));
    await full(a);
    await assert.rejects(createRun(db, root, {}, 'First', false, 1, project), /nœud principal/);
    assert.equal((await points()).length, 1);
    assert.equal((await read(atlas)).members?.find(m => m.id === a)?.retired, true);
    assert.equal((await post(a, 'limit', { limitMiB: 8 })).statusCode, 200);
    assert.equal((await points()).length, 1);
    assert.equal(await createRun(db, root, {}, 'First', false, 1, project), a);
    assert.equal((await getRun(db, a))?.status, 'running');
    await db.atomic(q => retirePrimary(q, b));
    const other = vertex('tron', 'primary-b');
    assert.equal(await createRun(db, other, { explorationMode: 'manual' }, '', false, 0, project), b);
    const reattached = (await getRun(db, b))!;
    assert.equal(reattached.status, 'waiting');
    assert.equal(reattached.options.explorationMode, 'manual');
    assert.equal(reattached.pending, 0);
    assert.equal((await read(b)).limit, 16 * 1024 * 1024);

    // With only one byte of headroom, retrying must not duplicate the old gaps.
    const [job] = await db.rows<Job>('SELECT * FROM jobs WHERE run=$1 LIMIT 1', [a]);
    await db.rows("UPDATE jobs SET state='gap' WHERE run=$1", [a]);
    for (const reason of ['old','still missing'])
      await db.rows('INSERT INTO gaps(run,job,node,reason) VALUES($1,$2,$3,$4)', [a, job.id, job.node, reason]);
    await db.rows('UPDATE storage_cases SET cap=used+1 WHERE run=$1', [a]);
    await db.atomic(q => pauseCapacity(q, a));
    const size = (await read(a)).used;
    await control(db, a, 'resume');
    assert.equal((await read(a)).used, size);
    assert.equal((await getRun(db, a))?.pending, 1);
    const reasons = async (table: 'gaps' | 'pending_gap_checks') => (await db.rows(
      'SELECT reason FROM ' + table + ' WHERE run=$1 ORDER BY reason', [a],
    )).map(r => r.reason);
    assert.deepEqual(await reasons('gaps'), ['old','still missing']);
    assert.deepEqual(await reasons('pending_gap_checks'), []);
    await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [a]);
    await db.atomic(q => recordPageGaps(q, job, ['still missing', 'new'], true));
    assert.deepEqual(await reasons('pending_gap_checks'), ['old']);
    const next = { ...job, cursor: '{"page":2}' };
    await db.atomic(q => recordPageGaps(q, next, ['newer'], false));
    assert.deepEqual(await reasons('gaps'), ['new','newer','still missing']);
    await db.atomic(q => recordPageGaps(q, job));
    assert.deepEqual(await reasons('gaps'), []);
    assert.deepEqual(await reasons('pending_gap_checks'), []);
  } finally {
    await api.close();
  }
}

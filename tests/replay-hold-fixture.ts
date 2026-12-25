import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { vertex } from '../packages/core/model.ts';
import { replayPauseReason } from '../packages/core/supervision.ts';
import { replayHold } from '../apps/server/replay-holds.ts';
import { createRun, control, getRun } from '../apps/server/store.ts';
import type { Store } from '../apps/server/sql.ts';

export async function verifyReplayHolds(db: Store, other = db) {
  const root = vertex('eth', 'replay-owner');
  const id = await createRun(db, root);
  const first = randomUUID(),
    second = randomUUID(),
    now = Date.now();
  const [job] = await db.rows('SELECT id FROM jobs WHERE run=$1', [id]);
  const cursor = JSON.stringify({ page: 17 });
  await db.rows("UPDATE jobs SET state='leased',token='worker',cursor=$2 WHERE run=$1", [
    id,
    cursor,
  ]);
  await db.rows('UPDATE runs SET retry_node=$2,retry_job=$3 WHERE id=$1', [id, root.id, job.id]);
  const before = (await getRun(db, id))!;
  const acquired = await Promise.all([
    replayHold(db, id, first, 'acquire', now),
    replayHold(other, id, second, 'acquire', now),
  ]);
  assert.ok(acquired.every((r) => r.held));
  assert.equal((await replayHold(db, id, first, 'acquire', now)).held, true);
  const paused = (await getRun(db, id))!;
  assert.equal(paused.status, 'paused');
  assert.equal(paused.reason, replayPauseReason);
  assert.equal(paused.revision, before.revision + 1);
  assert.equal(paused.graphRevision, before.graphRevision);
  const [saved] = await db.rows('SELECT state,token,cursor FROM jobs WHERE run=$1', [id]);
  assert.deepEqual([saved.state, saved.token, saved.cursor], ['ready', null, cursor]);
  await assert.rejects(control(db, id, 'resume'), /relecture/);
  await replayHold(db, id, first, 'release');
  await replayHold(db, id, first, 'release');
  assert.equal((await getRun(db, id))?.status, 'paused');
  await replayHold(other, id, second, 'renew', now + 150_000);
  await replayHold(db, id, '', 'expire', now + 200_000);
  assert.equal((await getRun(db, id))?.status, 'paused');
  await replayHold(db, id, '', 'expire', now + 340_000);
  const resumed = (await getRun(db, id))!;
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.revision, before.revision + 2);
  const [scope] = await db.rows('SELECT retry_node,retry_job FROM runs WHERE id=$1', [id]);
  assert.deepEqual([scope.retry_node, scope.retry_job], [root.id, job.id]);
  assert.equal((await replayHold(db, id, second, 'renew')).held, false);

  await replayHold(db, id, first, 'acquire');
  await control(db, id, 'pause');
  await replayHold(other, id, first, 'release');
  assert.equal((await getRun(db, id))?.reason, '');
  assert.equal((await replayHold(db, id, second, 'acquire')).held, false);
  assert.equal((await getRun(db, id))?.status, 'paused');
  assert.equal((await db.rows('SELECT 1 FROM replay_holds WHERE run=$1', [id])).length, 0);

  await control(db, id, 'resume');
  await replayHold(db, id, first, 'acquire');
  await db.rows('UPDATE storage_cases SET cap=1 WHERE run=$1', [id]);
  await replayHold(db, id, first, 'release');
  const blocked = (await getRun(db, id))!;
  assert.equal(blocked.status, 'paused');
  assert.match(blocked.reason, /stockage/i);
}

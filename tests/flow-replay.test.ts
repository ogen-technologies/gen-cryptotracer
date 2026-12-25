import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildReplay, translateClock, upperBound } from '../apps/web/src/map/replay-index.ts';
import { captureReplay } from '../apps/server/flow-timeline.ts';
import { database } from '../apps/server/db.ts';
import { control, createRun, getRun, insertEvent, pauseRunning } from '../apps/server/store.ts';
import { payment } from './simulation-store.ts';
import { verifyReplayHolds } from './replay-hold-fixture.ts';
import { replayHold } from '../apps/server/replay-holds.ts';
import { createReplayHold } from '../apps/web/src/map/replay-hold.ts';
import { vertex } from '../packages/core/model.ts';
import { evidenceOrigin, transactionOrigin, type FlowMoment } from '../packages/core/flow-time.ts';

test('a returning player recovers an expired reservation and respects a later manual pause', async (t) => {
  const db = await database('', ':memory:');
  const id = await createRun(db, vertex('eth', 'returning-player'));
  const player = createReplayHold((token, action) => replayHold(db, id, token, action), () => {});
  t.after(async () => { await player.release(); await db.close(); });
  await player.acquire();
  await replayHold(db, id, '', 'expire', Date.now() + 200_000);
  assert.equal((await getRun(db, id))?.status, 'running');
  await player.verify();
  assert.equal((await getRun(db, id))?.status, 'paused');
  assert.equal(player.held.value, true);
  await control(db, id, 'pause');
  await player.verify();
  assert.equal(player.held.value, false);
  assert.equal((await getRun(db, id))?.reason, '');
});

test('replay owners suspend the worker once, preserve its cursor and resume only their own case', async (t) => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  await verifyReplayHolds(db);
  const root = vertex('tron', 'waiting');
  const waiting = await createRun(db, root, { explorationMode: 'manual' }, undefined, false, 0);
  const before = await getRun(db, waiting);
  assert.equal((await replayHold(db, waiting, 'player', 'acquire')).held, false);
  await replayHold(db, waiting, 'player', 'release');
  assert.deepEqual(await getRun(db, waiting), before);
  const active = await createRun(db, root);
  await replayHold(db, active, 'player', 'acquire');
  assert.equal(await pauseRunning(db), 1);
  await replayHold(db, active, 'player', 'release');
  assert.equal((await getRun(db, active))?.status, 'paused');
});

test('timeline uses evidence order, stable directional births and exact compact seeks', () => {
  const m = (
    id: string,
    a: string,
    b: string,
    time: number,
    position: string,
    type: FlowMoment[9],
  ): FlowMoment => [id, a, b, time, 'tron', 1, 0, 'tx', position, type];
  const rows = [
    m('second', 'a', 'b', 10, 'log/10', 'call'),
    m('later', 'b', 'a', 10000, 'log/0', 'transfer'),
    m('first', 'a', 'b', 10, 'log/2', 'transfer'),
    m('hidden', 'b', 'c', 20, 'log/1', 'approval'),
    m('out', 'a', 'd', 11, 'send', 'bridge'),
    m('out', 'a', 'd', 1000000, 'recv', 'arrival'),
  ];
  const { index, proofs } = buildReplay(
    rows,
    [
      ['b', 'a', 1, 0],
      ['a', 'd', 0, 3],
    ],
    4,
  );
  assert.deepEqual(proofs, ['first', 'second', 'out', 'later', 'out']);
  assert.deepEqual([...index.nodeBorn], [1, 1, 0, 5]);
  assert.deepEqual([...index.edgeBorn], [1, 5]);
  assert.deepEqual([...index.senders], [0, 0, 0, 1, 0]);
  assert.deepEqual([...index.edgeEvents], [0, 1, 3, 2, 4]);
  assert.equal(upperBound(index.times, 10), 2);
  assert.ok(index.compactEnd < index.to - index.from);
  for (const t of [10, 11, 45, 9999, 10000, 500000, 1000000])
    assert.ok(Math.abs(translateClock(index, translateClock(index, t, true), false) - t) < 0.001);
});
test('a single bridge observation reveals its participant and the matching transaction seed', () => {
  const sent: FlowMoment = ['bridge', 'a', 'b', 10, 'eth', 1, 0, 'send', '', 'bridge'];
  const received: FlowMoment = ['bridge', 'a', 'b', 20, 'sol', 2, 0, 'land', '', 'arrival'];
  const view = (moments: FlowMoment[]) =>
    buildReplay(moments, [['b', 'a', 1, 0]], 4, undefined, [
      ['eth:tx:send', 2],
      ['sol:tx:land', 3],
    ]).index;
  assert.deepEqual([...view([sent]).nodeBorn], [1, 0, 1, 0]);
  assert.deepEqual([...view([received]).nodeBorn], [0, 1, 0, 1]);
  assert.deepEqual([...view([received]).edgeBorn], [0]);
  assert.deepEqual([...view([received, sent]).edgeBorn], [2]);
});
test('a selected proof starts at its exact visible log, a selected transaction at its first visible log', () => {
  const m = (id: string, tx: string, pos: string, index: number, chain: FlowMoment[4] = 'eth'): FlowMoment =>
    [id, 'sender', 'group', 100, chain, 2, index, tx, pos, 'transfer'];
  const rows = [
    m('next log', '0xAb', 'log/12', 2),
    m('earlier transaction', 'previous', 'log/0', 1),
    m('selected', '0xAb', 'log/2', 2),
    m('first log', '0xAb', 'log/1', 2),
    m('different chain', '0xAb', 'log/0', 1, 'bsc'),
    m('next transaction', 'next', '', 3),
  ];
  const proof = { chain: 'eth' as const, tx: '0xAb', evidence: { id: 'selected', position: 'log/2', leg: 'source' as const } };
  const tx = transactionOrigin('eth:tx:0xab')!;
  const links: [string, string, number, number][] = [['sender', 'group', 0, 1]];
  const window = { from: 50, to: 150 };
  const run = (origin: typeof tx) => buildReplay(rows, links, 2, window, [], origin);
  const exact = run(proof);
  assert.deepEqual(exact.proofs, ['selected', 'next log', 'next transaction']);
  assert.deepEqual([exact.index.from, exact.index.to], [100, 150]);
  assert.deepEqual([...exact.index.nodeBorn], [1, 1]);
  assert.deepEqual(run(tx).proofs, ['first log', ...exact.proofs]);
  assert.deepEqual(run({ ...proof, chain: 'bsc' }).proofs, []);
  assert.deepEqual(buildReplay(rows, [], 2, window, [], proof).proofs, []);
  assert.deepEqual(buildReplay(rows, links, 2, { from: 101, to: 150 }, [], proof).proofs, []);
  assert.equal(transactionOrigin('eth:account:0xab'), undefined);
  assert.equal(transactionOrigin('unknown:tx:abc'), undefined);
  const undated = payment(0, 'a', 'b', 1);
  assert.equal(evidenceOrigin(undated), undefined);
  assert.equal(evidenceOrigin(undated, 'arrival'), undefined);
});
test('selecting a bridge receipt starts on the destination chain with its own case-sensitive signature', () => {
  const departure: FlowMoment = ['bridge', 'a', 'b', 10, 'eth', 1, 0, 'ABC', 'send', 'bridge'];
  const arrival: FlowMoment = ['bridge', 'a', 'b', 20, 'sol', 3, 0, 'ABC', 'receive', 'arrival'];
  const after: FlowMoment = ['after', 'b', 'c', 21, 'sol', 4, 0, 'after', '', 'transfer'];
  const run = (tx: string) => buildReplay([arrival, after, departure], [['a','b',0,1],['b','c',1,2]], 4,
    undefined, [['sol:tx:ABC', 3]], { chain: 'sol', tx, evidence: { id: 'bridge', leg: 'arrival', position: 'receive' } });
  const result = run('ABC');
  assert.deepEqual(result.proofs, ['bridge','after']);
  assert.deepEqual([...result.index.nodeBorn], [0,1,2,1]);
  assert.deepEqual([...result.index.edgeBorn], [0,2]);
  assert.deepEqual(run('abc').proofs, []);
});
test('a concurrent backdated discovery is visible only in the following capture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-snapshot-')),
    db = await database('', join(dir, 'case.sqlite'));
  try {
    const first = payment(2, 'a', 'b', 2),
      late = payment(1, 'a', 'c', 1);
    const id = await createRun(db, first.from);
    await db.atomic((q) => insertEvent(q, id, first));
    const read = async (add: boolean) => {
      const moments: FlowMoment[] = [];
      await captureReplay(db, id, { mode: 'full', graphRevision: '2' }, async (chunk) => {
        if ('revision' in chunk && add) await db.atomic((q) => insertEvent(q, id, late));
        if ('moments' in chunk) moments.push(...chunk.moments);
      });
      return moments.map((m) => m[0]);
    };
    assert.deepEqual(await read(true), [first.id]);
    assert.deepEqual(await read(false), [late.id, first.id]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, getRun, pauseRunning } from '../apps/server/store.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import { explore } from '../apps/server/scheduler.ts';
import { checkActiveLeases } from '../apps/server/job-leases.ts';
import { leaseMs } from '../apps/server/jobs.ts';
import { request, type Adapter } from '../apps/server/adapters/base.ts';
import { ProviderPool } from '../apps/server/adapters/transport.ts';
import { PendingReads, readScope } from '../apps/server/reads.ts';
import { allChains, vertex } from '../packages/core/model.ts';

function latch() {
  let open!: () => void;
  const ready = new Promise<void>((r) => {
    open = r;
  });
  return { open, ready };
}
function soon<T>(result: Promise<T>) {
  return Promise.race([
    result,
    delay(3500, undefined, { ref: false }).then(() => {
      throw Error('Le travail ne s’est pas arrêté.');
    }),
  ]);
}
function adapters(history: Adapter['history']): Adapters {
  const pin = { hash: 'pin', height: 3, time: 1000 };
  return Object.fromEntries(
    allChains.map((chain): [string, Adapter] => [
      chain,
      {
        chain,
        anchor: async () => pin,
        block: async () => pin,
        history,
        transaction: async () => {
          throw Error('Transaction inattendue.');
        },
      },
    ]),
  ) as Adapters;
}
function stalled(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

test('supprimer depuis une autre connexion interrompt le fetch et laisse progresser le second dossier', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-stop-')),
    file = join(dir, 'case.sqlite');
  const apiDb = await database('', file),
    worker = await database('', file),
    api = app(apiDb);
  const first = vertex('eth', 'A'),
    second = vertex('eth', 'B');
  const removed = await createRun(apiDb, first),
    other = await createRun(apiDb, second);
  const entered = latch(),
    otherEntered = latch(),
    aborted = latch(),
    finishOther = latch();
  const shutdown = new AbortController(),
    origin = 'https://delete-test.invalid/';
  let interruptedOther = false,
    calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const signal = init.signal!;
    if (url === origin + first.value) {
      calls++;
      entered.open();
      signal.addEventListener('abort', aborted.open, { once: true });
      return stalled(signal);
    }
    if (url === origin + second.value) {
      otherEntered.open();
      await finishOther.ready;
      interruptedOther = signal.aborted;
    }
    return Response.json({ ids: [], next: null });
  });
  const collecting = explore(
    worker,
    adapters((n) => request(origin + n.value)),
    { concurrency: 2, perChain: 2, pollMs: 25, untilIdle: true, signal: shutdown.signal },
  );
  try {
    await soon(Promise.all([entered.ready, otherEntered.ready]));
    assert.equal(
      (await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + removed })).statusCode,
      204,
    );
    await soon(aborted.ready);
    assert.equal(await getRun(apiDb, removed), undefined);
    assert.deepEqual(await worker.rows('SELECT id FROM jobs WHERE run=$1', [removed]), []);
    assert.equal((await getRun(apiDb, other))!.status, 'running');
    finishOther.open();
    await soon(collecting);
    assert.equal(interruptedOther, false);
    assert.equal(calls, 1);
    assert.equal((await getRun(apiDb, other))!.status, 'complete');
    assert.deepEqual(await request(origin + 'check'), { ids: [], next: null });
  } finally {
    shutdown.abort();
    finishOther.open();
    await collecting;
    await api.close();
    await worker.close();
    await apiDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('la pause de toutes les collectes rend les baux et une reprise immédiate écarte l’ancienne tâche', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tracer-pause-')),
    file = join(dir, 'db');
  const db = await database('', file),
    admin = await database('', file);
  const entered = latch(),
    release = latch(),
    name = vertex('tron', 'racine');
  const id = await createRun(db, name);
  let oldSignal: AbortSignal;
  const work = tick(
    db,
    adapters(async () => {
      oldSignal = readScope.getStore()!;
      entered.open();
      await release.ready;
      return { ids: ['périmé'], next: null };
    }),
  );
  try {
    await soon(entered.ready);
    const second = await createRun(admin, name),
      paused = await createRun(admin, name);
    await control(admin, paused, 'pause');
    assert.equal(await pauseRunning(admin), 2);
    assert.equal(await pauseRunning(admin), 0);
    assert.equal((await getRun(admin, second))!.status, 'paused');
    assert.deepEqual(
      await db.rows("SELECT id FROM jobs WHERE state='leased' OR token IS NOT NULL"),
      [],
    );
    await control(admin, id, 'resume');
    await soon(work);
    assert.equal(oldSignal!.aborted, true);
    await explore(
      db,
      adapters(async () => ({ ids: [], next: null })),
      { untilIdle: true },
    );
    release.open();
    assert.equal((await getRun(db, id))!.status, 'complete');
    assert.deepEqual(await db.rows("SELECT id FROM jobs WHERE task='detail'"), []);
  } finally {
    release.open();
    await work;
    await db.close();
    await admin.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('une requête annulée dans la file du fournisseur ne démarre jamais', async () => {
  const pool = new ProviderPool(1, 1, 0),
    gate = latch(),
    entered = latch(),
    stop = new AbortController();
  const url = 'https://queue-test.invalid';
  const active = pool.run(url, async () => {
    entered.open();
    await gate.ready;
  });
  await entered.ready;
  let called = false;
  const queued = pool.run(
    url,
    async () => {
      called = true;
    },
    stop.signal,
  );
  stop.abort();
  try {
    await assert.rejects(soon(queued), { name: 'AbortError' });
  } finally {
    gate.open();
    await active;
  }
  await pool.run(url, async () => {});
  assert.equal(called, false);
});

test('le collecteur renouvelle son bail puis le libère immédiatement à son arrêt', async (t) => {
  const db = await database('', ':memory:'),
    shutdown = new AbortController(),
    entered = latch();
  const id = await createRun(db, vertex('tron', 'racine'));
  const collecting = explore(
    db,
    adapters(async () => {
      entered.open();
      return stalled(readScope.getStore()!);
    }),
    { signal: shutdown.signal },
  );
  try {
    await soon(entered.ready);
    const [before] = await db.rows('SELECT wake FROM jobs WHERE run=$1', [id]);
    const later = Date.now() + Math.floor(leaseMs / 3) + 1000;
    t.mock.method(Date, 'now', () => later);
    checkActiveLeases(db);
    const [renewed] = await db.rows('SELECT wake FROM jobs WHERE run=$1', [id]);
    assert.ok(renewed.wake > before.wake);
    shutdown.abort();
    await soon(collecting);
    assert.deepEqual(
      (await db.rows('SELECT state,token,wake FROM jobs WHERE run=$1', [id])).map((r) => [
        r.state,
        r.token,
        r.wake,
      ]),
      [['ready', null, 0]],
    );
    assert.deepEqual(await db.rows('SELECT 1 FROM gaps WHERE run=$1', [id]), []);
  } finally {
    shutdown.abort();
    await collecting;
    await db.close();
  }
});

test('une lecture mutualisée reste disponible à son autre dossier et s’interrompt au dernier désistement', async () => {
  const reads = new PendingReads(),
    first = new AbortController(),
    second = new AbortController(),
    gate = latch(),
    entered = latch();
  let shared: AbortSignal,
    calls = 0;
  const get = async () => {
    shared = readScope.getStore()!;
    calls++;
    entered.open();
    await gate.ready;
    return 7;
  };
  const a = readScope.run(first.signal, () => reads.get('block', get));
  const b = readScope.run(second.signal, () => reads.get('block', get));
  await entered.ready;
  first.abort();
  await assert.rejects(soon(a), { name: 'AbortError' });
  assert.equal(shared!.aborted, false);
  gate.open();
  assert.equal(await b, 7);
  assert.equal(calls, 1);
  const last = new AbortController(),
    started = latch();
  const pending = readScope.run(last.signal, () =>
    reads.get('block', () => {
      shared = readScope.getStore()!;
      started.open();
      return stalled(shared);
    }),
  );
  await started.ready;
  last.abort();
  const fresh = reads.get('block', async () => 11);
  await assert.rejects(soon(pending), { name: 'AbortError' });
  assert.equal(shared!.aborted, true);
  assert.equal(await fresh, 11);
});

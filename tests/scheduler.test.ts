import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { database } from '../apps/server/db.ts';
import { createRun, getRun, control, queue } from '../apps/server/store.ts';
import { explore } from '../apps/server/scheduler.ts';
import { capacities, claimJobs } from '../apps/server/jobs.ts';
import { ProviderPool, SourceError } from '../apps/server/adapters/transport.ts';
import { ProviderState } from '../apps/server/adapters/provider-state.ts';
import { sources, capabilityEndpoints } from '../apps/server/adapters/base.ts';
import type { Adapter, Decoded } from '../apps/server/adapters/base.ts';
import type { Adapters } from '../apps/server/engine.ts';
import { vertex, allChains, nativeAsset, relation, type Vertex } from '../packages/core/model.ts';

const root = vertex('eth', '0x' + '0'.repeat(40));
const pin = { height: 10, hash: 'pin', time: 10000 };
test('independent HTTP pools share start spacing and quota recovery, sources publish observed roles', async t => {
  const db = await database('',':memory:');
  t.after(() => db.close());
  const [consolePool, collector] = [new ProviderPool(4,4,50),new ProviderPool(4,4,50)];
  consolePool.shared = new ProviderState(db);
  collector.shared = new ProviderState(db);
  const times: number[] = [];
  const url = 'https://api.trongrid.io';
  await Promise.all([collector,consolePool].map(pool => pool.run(url,async () => { times.push(Date.now()); })));
  assert.ok(times[1] - times[0] >= 40);
  await assert.rejects(collector.run(url,async () => { throw collector.defer(url,'Shared quota',35_000); }), SourceError);
  let sent = false;
  await assert.rejects(consolePool.run(url,async () => { sent = true; }), (e: SourceError) => e.retry > 30_000);
  assert.equal(sent,false);
  await consolePool.run('https://another.test',async () => true);
  await collector.shared.success('bsc','blocks',new URL(capabilityEndpoints('bsc').blocks).origin);
  const report = await sources(db);
  const bnb = report.find(s=>s.chain === 'bsc')!;
  assert.ok(bnb.capabilities.find(c => c.key === 'blocks')?.lastSuccess);
  const history = bnb.capabilities.find(c=>c.key === 'history')!;
  assert.equal(history.state,bnb.configured ? 'configured' : 'unconfigured');
  assert.equal(history.lastSuccess,null);
  if (new URL(capabilityEndpoints('tron').history).origin === url)
    assert.ok(report.find(s=>s.chain === 'tron')!.capabilities.find(c=>c.key === 'history')!.retryAt > Date.now());
});
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const peer = (i: number) => vertex('eth', '0x' + (i + 1).toString(16).padStart(40, '0'));
function transfer(tx: string, from: Vertex, to: Vertex): Decoded {
  const proof = {
    chain: 'eth' as const,
    tx,
    height: 1,
    blockHash: 'b',
    time: 1,
    index: 0,
    source: 'Fixture',
    position: 'log/0',
    raw: {},
  };
  return { proof, events: [relation(proof, from, to, 'transfer', nativeAsset('eth'), '17')] };
}
function adapters(overrides: Partial<Adapter>): Adapters {
  const a: Adapter = {
    chain: 'eth',
    async anchor() {
      return pin;
    },
    async block() {
      return pin;
    },
    async history() {
      return { ids: [], next: null };
    },
    async transaction(tx) {
      return transfer(tx, root, peer(0));
    },
    ...overrides,
  };
  return Object.fromEntries(allChains.map((c) => [c, { ...a, chain: c }])) as Adapters;
}

test('même enquête à 48 transferts en série et en parallèle, mêmes preuves et profondeurs', async (t) => {
  async function measure(concurrency: number) {
    const db = await database('', ':memory:');
    let active = 0,
      peak = 0,
      calls = 0;
    async function latency() {
      peak = Math.max(peak, ++active);
      await delay(12);
      active--;
    }
    const hashes = Array.from({ length: 48 }, (_, i) => 'tx' + i);
    const ad = adapters({
      async history(n) {
        await latency();
        return {
          ids: n.id === root.id ? hashes : [hashes[parseInt(n.value.slice(2), 16) - 1]],
          next: null,
        };
      },
      async transaction(tx) {
        await latency();
        calls++;
        return transfer(tx, root, peer(hashes.indexOf(tx)));
      },
    });
    try {
      const id = await createRun(db, root),
        start = performance.now();
      await explore(db, ad, { concurrency, perChain: concurrency, untilIdle: true });
      const elapsed = Math.round(performance.now() - start),
        r = (await getRun(db, id))!;
      assert.equal(r.status, 'complete');
      assert.equal(r.nodes, 49);
      assert.equal(r.events, 48);
      assert.equal(calls, 48);
      return {
        elapsed,
        peak,
        events: await db.rows('SELECT id,a,b,payload FROM events WHERE run=$1 ORDER BY id', [id]),
        nodes: await db.rows('SELECT id,depth,parent FROM nodes WHERE run=$1 ORDER BY id', [id]),
      };
    } finally {
      await db.close();
    }
  }
  const one = await measure(1),
    six = await measure(6);
  assert.deepEqual(one.events, six.events);
  assert.deepEqual(one.nodes, six.nodes);
  assert.equal(one.peak, 1);
  assert.equal(six.peak, 6);
  t.diagnostic(
    '48 transferts, 49 adresses, latence simulée de 12 ms par lecture. 1 tâche: ' +
      one.elapsed +
      ' ms. 6 tâches: ' +
      six.elapsed +
      ' ms. Facteur ' +
      (one.elapsed / six.elapsed).toFixed(2) +
      '.',
  );
});

test('une branche rapide progresse pendant une lecture lente et un reçu partagé est lu une seule fois', async (t) => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const gate = latch();
  let slowDone = false,
    during = false,
    sharedCalls = 0;
  const ad = adapters({
    async history(n) {
      if (n.id === root.id) return { ids: ['slow', 'fast1', 'fast2'], next: null };
      if (n.id === peer(1).id || n.id === peer(2).id) return { ids: ['shared'], next: null };
      return { ids: [], next: null };
    },
    async transaction(tx) {
      if (tx === 'slow') {
        await Promise.race([gate.promise, delay(500)]);
        slowDone = true;
        return transfer(tx, root, peer(0));
      }
      if (tx === 'shared') {
        sharedCalls++;
        during = !slowDone;
        await delay(20);
        gate.resolve();
        return transfer(tx, peer(1), peer(2));
      }
      return transfer(tx, root, peer(tx === 'fast1' ? 1 : 2));
    },
  });
  const id = await createRun(db, root);
  await explore(db, ad, { concurrency: 3, perChain: 3, untilIdle: true });
  assert.equal(during, true);
  assert.equal(sharedCalls, 1);
  assert.equal((await getRun(db, id))!.events, 4);
});

test('réservation équitable par dossier, routage des ponts et récupération des baux expirés', async (t) => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const cases = await Promise.all([
    createRun(db, root),
    createRun(db, root),
    createRun(db, vertex('sol', 'public')),
  ]);
  await db.atomic(async (q) => {
    for (let i = 0; i < 30; i++)
      await queue(q, cases[0], root.id, 'detail', 0, { tx: String(i) }, 'detail/' + i);
    await queue(
      q,
      cases[0],
      root.id,
      'bridge',
      1,
      { signal: { side: 'send', source: 'eth', destination: 'sol' } },
      'bridge/out',
    );
    await queue(
      q,
      cases[0],
      root.id,
      'bridge',
      1,
      { signal: { side: 'receive', source: 'btc', destination: 'eth' } },
      'bridge/in',
    );
  });
  const first = await claimJobs(db, 3, capacities(3));
  assert.deepEqual(new Set(first.map((j) => j.run)), new Set(cases));
  const slots = capacities(0);
  slots.btc = 1;
  const second = await claimJobs(db, 3, slots);
  assert.equal(second[0].id, 'bridge/in');
  assert.equal(second[0].chain, 'btc');
  await db.rows("UPDATE jobs SET wake=0 WHERE id='bridge/in'");
  const [reclaimed] = await claimJobs(db, 1, slots);
  assert.notEqual(reclaimed.token, second[0].token);
});

test('un quota d’index laisse avancer les reçus du même réseau et les autres dossiers', async (t) => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, root, { maxDepth: 1 }),
    id2 = await createRun(db, vertex('sol', 'elsewhere'));
  const origin = 'https://index.test',
    ad = adapters({});
  ad.eth = {
    ...ad.eth,
    historyStreams: ['payments', 'busy'],
    providers: { index: origin, detail: 'https://receipt.test' },
    async history(_, __, c) {
      if (c.stream === 'payments') return { ids: ['public'], next: null };
      await delay(5);
      throw new SourceError('Quota de l’index', 90000, origin);
    },
  };
  await explore(db, ad, { concurrency: 3, perChain: 2, untilIdle: true });
  assert.equal((await getRun(db, id))!.events, 1);
  assert.equal((await getRun(db, id))!.status, 'running');
  assert.equal((await getRun(db, id2))!.status, 'complete');
});

test('une pause invalide toutes les réponses en vol et le plafond reste exact à la reprise', async (t) => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const ready = latch(),
    release = latch();
  let entered = 0;
  const ad = adapters({
    async history(n) {
      return { ids: n.id === root.id ? ['0', '1', '2', '3', '4', '5'] : [], next: null };
    },
    async transaction(tx) {
      if (++entered === 3) ready.resolve();
      await release.promise;
      return transfer(tx, root, peer(Number(tx)));
    },
  });
  const id = await createRun(db, root, { maxEvents: 2 });
  const running = explore(db, ad, { concurrency: 3, perChain: 3, untilIdle: true });
  await ready.promise;
  await control(db, id, 'pause');
  release.resolve();
  await running;
  assert.equal((await getRun(db, id))!.events, 0);
  await control(db, id, 'resume');
  await explore(db, ad, { untilIdle: true });
  const limited = (await getRun(db, id))!;
  assert.equal(limited.events, 2);
  assert.equal(limited.status, 'limited');
  await control(db, id, 'resume', { maxEvents: null });
  await explore(db, ad, { untilIdle: true });
  assert.equal((await getRun(db, id))!.events, 6);
});

test('pool HTTP plafonné par origine et globalement, quota partagé sans immobiliser les autres hôtes', async () => {
  const pool = new ProviderPool(3, 2, 0),
    counts = new Map<string, number>(),
    peaks = new Map<string, number>();
  let current = 0,
    totalPeak = 0;
  async function hit(host: string) {
    return pool.run('https://' + host, async () => {
      const n = (counts.get(host) || 0) + 1;
      counts.set(host, n);
      peaks.set(host, Math.max(peaks.get(host) || 0, n));
      totalPeak = Math.max(totalPeak, ++current);
      await delay(8);
      current--;
      counts.set(host, counts.get(host)! - 1);
      return host;
    });
  }
  await Promise.all(['a', 'a', 'a', 'a', 'b', 'b', 'b', 'c'].map(hit));
  assert.equal(totalPeak, 3);
  assert.equal(peaks.get('a'), 2);
  assert.ok([...peaks.values()].every((n) => n <= 2));
  const stop = pool.defer('https://a/path', 'Quota', 90000);
  assert.ok(stop.retry >= 90000);
  await assert.rejects(hit('a'), (e: SourceError) => e.retry > 80000);
  assert.equal(await hit('b'), 'b');
});

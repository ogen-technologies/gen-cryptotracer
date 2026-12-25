import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { database, type Store } from '../apps/server/db.ts';
import { createRun, control, getRun, graph } from '../apps/server/store.ts';
import { flowMap } from '../apps/server/flows.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import { SourceError, type Adapter, type Decoded } from '../apps/server/adapters/base.ts';
import {
  vertex,
  relation,
  nativeAsset,
  allChains,
  type Options,
  type Vertex,
} from '../packages/core/model.ts';
const a = vertex('eth', '0x' + '1'.repeat(40)),
  b = vertex('eth', '0x' + '2'.repeat(40)),
  c = vertex('eth', '0x' + '3'.repeat(40));
function transfer(tx: string, from: Vertex, to: Vertex, height: number): Decoded {
  const proof = {
    chain: 'eth' as const,
    tx,
    height,
    blockHash: 'block' + height,
    time: height * 1000,
    index: 0,
    source: 'Fixture',
    position: 'log/0',
    raw: { value: '12' },
  };
  return { proof, events: [relation(proof, from, to, 'transfer', nativeAsset('eth'), '12')] };
}
const data: Record<string, Decoded> = {
  ab: transfer('ab', a, b, 1),
  bc: transfer('bc', b, c, 2),
  ca: transfer('ca', c, a, 3),
};
function adapters(overrides: Partial<Adapter> = {}): Adapters {
  const ad: Adapter = {
    chain: 'eth',
    async anchor() {
      return { height: 10, hash: 'pin', time: 10000 };
    },
    async block() {
      return { height: 10, hash: 'pin', time: 10000 };
    },
    async history(n, _, cur) {
      const ids = Object.keys(data).filter((k) =>
        data[k].events.some((e) => e.from.id === n.id || e.to.id === n.id),
      );
      return cur.page ? { ids: [...ids], next: null } : { ids: ids.slice(0, 1), next: { page: 1 } };
    },
    async transaction(hash) {
      return data[hash];
    },
    ...overrides,
  };
  return Object.fromEntries(allChains.map((c) => [c, ad])) as Adapters;
}
async function drain(db: Store, ad: Adapters) {
  for (let i = 0; i < 200; i++) {
    if (!(await tick(db, ad))) return;
  }
  assert.fail('File non épuisée');
}
test('exploration persistante, cycles, pages répétées, arrêt brutal et reprise', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cryptotracer-resume-')),
    file = join(dir, 'case.sqlite');
  let db = await database('', file);
  try {
    const id = await createRun(db, a);
    const ad = adapters();
    await tick(db, ad);
    await db.rows("UPDATE jobs SET state='leased',token='interrompu',wake=0 WHERE state='ready'");
    await db.close();
    db = await database('', file);
    await drain(db, ad);
    const r = (await getRun(db, id))!;
    assert.equal(r.status, 'complete');
    assert.equal(r.nodes, 3);
    assert.equal(r.events, 3);
    const g = await graph(db, r);
    assert.equal(
      g.edges.reduce((n, e) => n + e.count, 0),
      3,
    );
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('un quota attend puis reprend, une source lacunaire reste partielle et réparable', async () => {
  const db = await database('', ':memory:');
  try {
    let attempt = 0,
      partial = true;
    const ad = adapters({
      async history() {
        if (attempt++ === 0) throw new SourceError('Quota', 5000);
        return { ids: [], next: null, gaps: partial ? ['Archives fermées'] : [] };
      },
    });
    const id = await createRun(db, a);
    await tick(db, ad);
    assert.equal((await getRun(db, id))?.status, 'running');
    assert.equal(await tick(db, ad), false);
    await db.rows('UPDATE jobs SET wake=0 WHERE run=$1', [id]);
    await drain(db, ad);
    assert.equal((await getRun(db, id))?.status, 'partial');
    partial = false;
    await control(db, id, 'resume');
    await drain(db, ad);
    assert.equal((await getRun(db, id))?.status, 'complete');
  } finally {
    await db.close();
  }
});
test('plafonds, sens, filtre d’actif, période et reprise après limite', async () => {
  const db = await database('', ':memory:');
  try {
    const cases: [Partial<Options>, number, string][] = [
      [{ maxDepth: 0 }, 0, 'limited'],
      [{ maxDepth: 1 }, 2, 'limited'],
      [{ maxSeconds: 0 }, 0, 'limited'],
      [{ assets: ['eth:other'] }, 0, 'complete'],
      [{ after: 2001, direction: 'in' }, 1, 'complete'],
      [{ maxEvents: 1 }, 1, 'limited'],
      [{ maxNodes: 2 }, 1, 'limited'],
    ];
    for (const [opts, total, status] of cases) {
      const id = await createRun(db, a, opts);
      await drain(db, adapters());
      const run = (await getRun(db, id))!;
      assert.equal(run.events, total, JSON.stringify(opts));
      assert.equal(run.status, status, JSON.stringify(opts));
      if (opts.maxEvents) {
        await control(db, id, 'resume', { maxEvents: null });
        await drain(db, adapters());
        assert.equal((await getRun(db, id))!.events, 3);
      }
    }
  } finally {
    await db.close();
  }
});
test('une réorganisation reconstruit les branches de l’instantané', async () => {
  const db = await database('', ':memory:');
  try {
    let fork = 0,
      lookups = 0;
    const anchor = () => ({ height: 10, time: 10000, hash: 'fork' + fork });
    const ad = adapters({
      async anchor() {
        return anchor();
      },
      async block() {
        if (++lookups === 2) fork = 1;
        return anchor();
      },
      async history(n) {
        return { ids: n.id === a.id ? [fork ? 'ca' : 'ab'] : [], next: null };
      },
    });
    const id = await createRun(db, a);
    await drain(db, ad);
    const r = (await getRun(db, id))!;
    assert.equal(r.status, 'complete');
    assert.equal(r.anchors.eth?.hash, 'fork1');
    assert.equal(r.events, 1);
    assert.equal((await db.rows('SELECT tx FROM events WHERE run=$1', [id]))[0].tx, 'ca');
    const flows=await flowMap(db,db.dialect,r,{detail:{mode:'full',groups:{}}});
    assert.equal(flows.revision,r.graphRevision);
    assert.equal(flows.pairs.length,1);
    assert.deepEqual([flows.pairs[0].a,flows.pairs[0].b].sort(),[a.id,c.id].sort());
    assert.equal(flows.pairs[0].transactions,1);
  } finally {
    await db.close();
  }
});
test('une réponse reçue après une pause ne peut pas valider une page périmée', async () => {
  const db = await database('', ':memory:');
  try {
    let release!: () => void, started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    const wait = new Promise<void>((r) => (release = r));
    const ad = adapters({
      async history() {
        started();
        await wait;
        return { ids: ['ab'], next: null };
      },
    });
    const id = await createRun(db, a);
    const worker = tick(db, ad);
    await entered;
    await control(db, id, 'pause');
    release();
    await worker;
    assert.equal((await getRun(db, id))!.events, 0);
    await control(db, id, 'resume');
    await drain(db, adapters());
    assert.equal((await getRun(db, id))!.events, 3);
  } finally {
    await db.close();
  }
});
test('une enquête démarrée au contrat conserve les échanges de son jeton entre tiers et respecte le sens choisi', async () => {
  const db = await database('', ':memory:');
  try {
    const token = vertex('eth', '0x' + '4'.repeat(40)),
      d = transfer('token-hash', a, b, 1);
    d.events[0].asset = { id: 'eth:' + token.value, symbol: 'JET', decimals: 6 };
    const ad = adapters({
      async history(n) {
        return { ids: n.id === token.id ? ['token-hash'] : [], next: null };
      },
      async transaction() {
        return d;
      },
    });
    const run = await createRun(db, token);
    await drain(db, ad);
    const r = (await getRun(db, run))!,
      g = await graph(db, r);
    assert.equal(r.events, 1);
    assert.equal(r.nodes, 3);
    assert.equal(g.nodes.find((n) => n.id === token.id)?.type, 'contract');
    assert.deepEqual(
      g.edges.filter((e) => e.count).map((e) => [e.from, e.to, e.count]),
      [[a.id, b.id, 1]],
    );
    assert.equal(g.edges.filter((e) => e.from === token.id && e.count === 0).length, 2);
    const compact = await graph(db, r, undefined, false, { mode: 'compact', groups: {} });
    assert.equal(
      compact.edges.reduce((n, e) => n + e.count, 0),
      1,
    );
    const inOnly = await createRun(db, token, { direction: 'in' });
    await drain(db, ad);
    assert.equal((await getRun(db, inOnly))?.events, 0);
  } finally {
    await db.close();
  }
});

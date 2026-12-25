import assert from 'node:assert/strict';
import type { Store } from '../apps/server/sql.ts';
import { payment } from './simulation-store.ts';
import { createRun, getRun, insertEvent } from '../apps/server/store.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { archived, caseScenario, rangeWitness } from '../apps/server/simulation/reads.ts';
import { compareScenarios } from '../packages/core/scenario-comparison.ts';
import { controlResearch, researchProgress } from '../apps/server/simulation/research.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';
import { claimEnrichment } from '../apps/server/simulation/enrichment-store.ts';
import { collectEnrichment } from '../apps/server/simulation/enrich.ts';
import { capacities } from '../apps/server/jobs.ts';
import { PendingReads } from '../apps/server/reads.ts';

export async function verifyResearch(db: Store) {
  const seed = payment(10, 'P', 'R', 500_000_000),
    prior = payment(5, 'Source', 'P', 300_000_000),
    future = payment(15, 'R', 'Target', 200_000_000),
    more = payment(16, 'R', 'Other', 200_000_000);
  const id = await createRun(db, seed.from, {});
  try {
    await db.atomic(async (q) => {
      for (const e of [seed, prior, future]) await insertEvent(q, id, e);
    });
    const budget = { hops: 4, receipts: 1, seconds: 300 };
    const forward = await start(db, id, { seed: seed.id, principal: '200000000', budget });
    const back = await start(db, id, {
      seed: seed.id,
      principal: '200000000',
      direction: 'backward',
      budget,
    });
    await simulate(db, { threads: 2, untilIdle: true });
    for (const [sim, target] of [
      [forward, future.to],
      [back, prior.from],
    ] as const) {
      const bound = await rangeWitness(db, id, sim.id, 'partial', target.id, 'max');
      assert.equal(bound.amount, '200000000');
      const r = await caseScenario(db, id, sim.id, bound.result);
      assert.deepEqual([r.steps[0].observed, r.steps[0].attributed], ['500000000', '200000000']);
      assert.equal(compareScenarios(r, r).first.length, 0);
    }
    await controlResearch(db, id, back.id, 'pause');
    const visited: string[] = [];
    const adapter: Adapter = {
      chain: 'tron',
      anchor: async () => ({ height: 20, hash: 'b20', time: 20 }),
      block: async (h) => ({ height: h, hash: 'b' + h, time: h }),
      history: async (_n, anchor, _c, o) => {
        assert.equal(anchor.height, 20);
        assert.equal(o?.direction, 'out');
        return { ids: [more.proof.tx], next: null };
      },
      transaction: async (tx) => {
        visited.push(tx);
        const e = [seed, future, more].find((e) => e.proof.tx === tx)!;
        return { proof: e.proof, events: [e] };
      },
    };
    const take = () => claimEnrichment(db, capacities(4), 4);
    let ticket = await take();
    assert.ok(ticket);
    assert.ok(ticket.width <= 2);
    const event = ticket.event;
    await collectEnrichment(db, adapter, ticket, new PendingReads());
    assert.equal(await take(), undefined);
    let progress = await researchProgress(db, id, forward);
    assert.equal(progress?.reason, 'budget');
    assert.equal(progress.receipts, 1);
    await controlResearch(db, id, forward.id, 'extend');
    ticket = await take();
    assert.equal(ticket?.event, event);
    await collectEnrichment(db, adapter, ticket!, new PendingReads());
    progress = await researchProgress(db, id, forward);
    assert.ok(progress?.latest !== forward.id);
    assert.equal(visited.length, 2);
    assert.equal((await archived(db, forward.version, seed.id)).amount, seed.amount);
    assert.equal((await getRun(db, id))?.status, 'running');
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
  await verifyUnchangedEvidence(db);
}

async function verifyUnchangedEvidence(db: Store) {
  const seed = payment(2, 'Payor', 'Recipient', 500);
  const id = await createRun(db, seed.from, {});
  const anchor = { height: 5, hash: 'b5', time: 5 };
  try {
    await db.atomic(async (q) => {
      await insertEvent(q, id, seed);
      await q.rows('UPDATE runs SET anchors=$2 WHERE id=$1', [
        id,
        JSON.stringify({ tron: anchor }),
      ]);
      await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
        id,
        'tron',
        seed.proof.tx,
        JSON.stringify({ proof: seed.proof, events: [seed] }),
      ]);
    });
    const sim = await start(db, id, {
      seed: seed.id,
      principal: '200',
      budget: { hops: 4, receipts: 200, seconds: 300 },
    });
    await simulate(db, { threads: 1, untilIdle: true });
    const adapter: Adapter = {
      chain: 'tron',
      anchor: async () => anchor,
      block: async (h) => ({ height: h, hash: 'b' + h, time: h }),
      history: async () => ({ ids: [seed.proof.tx], next: null }),
      transaction: async () => assert.fail('The captured receipt should be reused'),
    };
    const take = () => claimEnrichment(db, capacities(2), 2);
    for (let i = 0; i < 2; i++) {
      const ticket = await take();
      assert.ok(ticket);
      await collectEnrichment(db, adapter, ticket, new PendingReads());
    }
    assert.equal(await take(), undefined);
    assert.equal((await researchProgress(db, id, sim))?.latest, sim.id);
    const [ticket] = await db.rows(
      'SELECT version,state,derived FROM sim_enrichments WHERE sim=$1',
      [sim.id],
    );
    assert.deepEqual(
      [ticket.version, ticket.state, ticket.derived],
      [sim.version, 'complete', null],
    );
    assert.equal((await db.rows('SELECT id FROM sim_versions WHERE run=$1', [id])).length, 1);
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

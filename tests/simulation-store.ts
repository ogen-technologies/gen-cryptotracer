import assert from 'node:assert/strict';
import { nativeAsset, relation, vertex, type Relation } from '../packages/core/model.ts';
import type { Store } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, insertEvent } from '../apps/server/store.ts';
import {
  claim,
  publish,
  scenario,
  simulation,
  start,
  page,
  controlSimulation,
} from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
export function payment(i: number, a: string, b: string, n: bigint | number): Relation {
  return relation(
    {
      chain: 'tron',
      tx: 't' + i,
      height: i,
      index: 0,
      blockHash: 'b' + i,
      time: i,
      position: 'contract/0',
      source: 'rejeu',
      raw: {},
    },
    vertex('tron', a),
    vertex('tron', b),
    'transfer',
    nativeAsset('tron'),
    String(n),
  );
}
export const fixture = () => [
  payment(1, 'R', 'A', 500),
  payment(2, 'A', 'B', 200),
  payment(3, 'B', 'E', 200),
  payment(4, 'A', 'C', 300),
  payment(5, 'A', 'D', 500),
];
// All amounts are raw SUN, including the two receipts pooled by H before its last transfer.
export const recursiveFixture = () => [
  payment(1, 'R', 'A', 500_000_000),
  payment(2, 'A', 'B', 300_000_000),
  payment(3, 'A', 'C', 200_000_000),
  payment(4, 'B', 'D', 180_000_000),
  payment(5, 'B', 'E', 120_000_000),
  payment(6, 'C', 'F', 140_000_000),
  payment(7, 'C', 'G', 60_000_000),
  payment(8, 'D', 'H', 180_000_000),
  payment(9, 'F', 'H', 140_000_000),
  payment(10, 'H', 'I', 320_000_000),
];
export async function verifySimulationStore(db: Store) {
  const events = fixture(),
    id = await createRun(db, events[0].from, {}),
    api = app(db);
  try {
    await db.atomic(async (q) => {
      for (const e of events) await insertEvent(q, id, e);
    });
    const base = '/api/v1/runs/' + id + '/simulations';
    const live = await api.inject({ method: 'POST', url: base, payload: { seed: events[0].id } });
    assert.equal(live.statusCode, 202);
    await controlSimulation(db, id, live.json().id, 'pause');
    await control(db, id, 'pause');
    const [first, repeat] = await Promise.all([
      start(db, id, { seed: events[0].id }),
      start(db, id, { seed: events[0].id }),
    ]);
    assert.equal(first.id, repeat.id);
    const early = await api.inject({
      url: base + '/' + first.id + '/proof?event=' + encodeURIComponent(events[0].id),
    });
    assert.equal(early.json().id, events[0].id);
    const lease = (await claim(db))!;
    await controlSimulation(db, id, first.id, 'pause');
    await publish(db, lease, { examined: 5, results: [], tasks: [] }, []);
    assert.equal((await simulation(db, id, first.id)).explored, 0);
    await controlSimulation(db, id, first.id, 'resume');
    await control(db, id, 'resume');
    await db.rows('DELETE FROM events WHERE run=$1', [id]);
    await simulate(db, { threads: 3, untilIdle: true });
    const result = await page(db, id, first.id, 'whole', 0);
    assert.equal(result.simulation.status, 'complete');
    assert.equal(result.simulation.model, 2);
    const projection = (
      await api.inject({ url: base + '/' + first.id + '?view=paths&fragmented=1' })
    ).json();
    assert.ok(projection.total > 0);
    assert.ok(projection.items.every((r: any) => r.structure.splits > 0 && !('steps' in r)));
    assert.deepEqual(projection.ranges, []);
    const detailUrl = base + '/' + first.id + '/results/' + projection.items[0].id;
    const detail = (await api.inject({ url: detailUrl })).json();
    assert.ok(detail.steps.slice(1).every((m: any) => m.funding.length));
    const destinations = (
      await api.inject({ url: base + '/' + first.id + '?view=destinations' })
    ).json();
    assert.deepEqual(destinations.items, []);
    assert.deepEqual(destinations.ranges, result.ranges);
    assert.equal(
      (await api.inject({ url: detailUrl.replace(id, 'different-case') })).statusCode,
      404,
    );
    const direct = result.items.find(
      (r) => r.ends.length === 1 && r.ends[0].node.value === 'D' && r.ends[0].amount === '500',
    )!;
    assert.ok(direct);
    const records = await api.inject({
      url: base + '/' + first.id + '/results/' + direct.id + '/export/json',
    });
    assert.equal(records.statusCode, 200);
    assert.ok(records.json().proofs.some((r: Relation) => r.id === events[0].id));
    const csv = await api.inject({
      url: base + '/' + first.id + '/results/' + direct.id + '/export/csv',
    });
    assert.match(csv.body, /principal/);
    assert.match(csv.body, /financements_attribués/);
    const old = await scenario(db, first.id, direct.id);
    const target = await start(db, id, {
      parent: first.id,
      target: { node: events[1].to.id, amount: '123' },
    });
    await simulate(db, { threads: 1, untilIdle: true });
    assert.ok((await page(db, id, target.id, 'partial', 0)).items.some((r) => r.total));
    await db.atomic(async (q) => {
      await insertEvent(q, id, events[0]);
      await insertEvent(q, id, payment(99, 'A', 'nouvelle', 500));
    });
    await control(db, id, 'pause');
    const fresh = await start(db, id, { seed: events[0].id });
    assert.notEqual(fresh.version, first.version);
    await simulate(db, { threads: 1, untilIdle: true });
    assert.ok(
      (await page(db, id, fresh.id, 'whole', 0)).items.some(
        (r) => r.total && r.ends[0]?.node.value === 'nouvelle',
      ),
    );
    assert.deepEqual(await scenario(db, first.id, direct.id), old);
    assert.equal(
      (await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + id })).statusCode,
      204,
    );
    assert.deepEqual(await db.rows('SELECT id FROM simulations WHERE id=$1', [first.id]), []);
  } finally {
    await api.close();
  }
}

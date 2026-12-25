import assert from 'node:assert/strict';
import type { Store } from '../apps/server/sql.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, insertEvent } from '../apps/server/store.ts';
import { start, controlSimulation } from '../apps/server/simulation/repository.ts';
import { caseScenario, overview } from '../apps/server/simulation/reads.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { payment } from './simulation-store.ts';

export function fundingFixture() {
  const trx = (i: number, from: string, to: string, amount: number) =>
    payment(i, from, to, amount * 1_000_000);
  const seed = trx(9, 'A', 'B', 500);
  const wrong = trx(8, 'WrongAsset', 'A', 500);
  wrong.asset = { id: 'tron:other', symbol: 'TRX', decimals: 6 };
  return {
    seed,
    events: [
      trx(1, 'X', 'C', 180),
      trx(2, 'Y', 'C', 120),
      trx(3, 'C', 'A', 300),
      trx(4, 'D', 'A', 200),
      trx(5, 'E', 'A', 500),
      trx(6, 'F', 'A', 800),
      wrong,
      seed,
      trx(10, 'Late', 'A', 500),
    ],
  };
}
export async function verifyFundingFamilies(db: Store) {
  const { events, seed } = fundingFixture(),
    run = await createRun(db, seed.to);
  const api = app(db),
    url = '/api/v1/runs/' + run + '/simulations';
  try {
    await db.atomic(async (q) => {
      for (const e of events) await insertEvent(q, run, e);
      for (let i = 0; i < 30; i++) {
        const e = payment(100 + i, 'Selector', 'Other', i === 0 ? 900 : i % 2 ? 800 : 500);
        if (i === 0) e.credited = '500';
        await insertEvent(q, run, e);
      }
    });
    await control(db, run, 'pause');
    const filter = {
      node: 'tron:account:Selector',
      side: 'sent',
      asset: 'tron:native',
      minimum: '500',
    };
    const choices = async (q: Record<string, string>) => {
      const response = await api.inject({ url: url + '/seeds?' + new URLSearchParams(q) });
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    assert.deepEqual(
      (await choices({ node: filter.node, side: 'sent', view: 'assets' })).assets.map(
        (a: { id: string }) => a.id,
      ),
      [filter.asset],
    );
    const first = await choices(filter),
      second = await choices({ ...filter, ...first.next });
    const picks = [...first.items, ...second.items];
    assert.equal(picks.length, 30);
    assert.equal(new Set(picks.map((e) => e.id)).size, 30);
    assert.deepEqual(
      picks.map((e) => e.credited ?? e.amount),
      [...Array(15).fill('500'), ...Array(15).fill('800')],
    );
    const forward = await start(db, run, {
      seed: seed.id,
      principal: seed.amount,
      direction: 'forward',
    });
    const reverse = await start(db, run, {
      seed: seed.id,
      reference: forward.id,
      principal: seed.amount,
      direction: 'backward',
    });
    assert.notEqual(reverse.version, forward.version);
    await controlSimulation(db, run, reverse.id, 'pause');
    await controlSimulation(db, run, reverse.id, 'resume');
    await simulate(db, { threads: 2, untilIdle: true });
    const page = await overview(db, run, reverse.id, 'whole', 'paths', 0, 0, false);
    const best = page.items[0];
    assert.equal(best.upstream?.deeper, '300000000');
    assert.deepEqual(
      best.upstream.sources.map((s) => s.node.value),
      ['C', 'D'],
    );
    assert.ok(best.family && best.variants! > 1);
    assert.ok(page.items.some((r) => r.upstream?.sources[0]?.node.value === 'E'));
    const family = await overview(db, run, reverse.id, 'whole', 'paths', 0, 0, false, best.family);
    assert.equal(family.total, best.variants);
    const evidence = await caseScenario(db, run, reverse.id, family.items[0].id);
    assert.deepEqual(
      evidence.steps[0].funding?.map((f) => f.event).sort(),
      [events[2].id, events[3].id].sort(),
    );
    assert.deepEqual(
      evidence.steps
        .find((s) => s.from.value === 'C')
        ?.funding?.map((f) => f.event)
        .sort(),
      [events[0].id, events[1].id].sort(),
    );
    const partial = await overview(db, run, reverse.id, 'partial', 'paths', 0, 0, false);
    let found = false;
    for (let offset = 0; offset < partial.total; offset += 5) {
      const items = offset
        ? (await overview(db, run, reverse.id, 'partial', 'paths', offset, 0, false)).items
        : partial.items;
      for (const item of items) {
        const r = await caseScenario(db, run, reverse.id, item.id);
        assert.ok(r.steps.slice(1).some((m) => BigInt(m.attributed) < BigInt(m.net ?? m.observed)));
        assert.ok(r.steps.every((m) => !['Late', 'WrongAsset'].includes(m.from.value)));
        if (
          r.steps.length === 2 &&
          r.steps[1].from.value === 'F' &&
          r.steps[1].attributed === seed.amount
        )
          found = true;
      }
    }
    assert.ok(found, 'the 500 / 800 credit is available as a separate funding family');
  } finally {
    await api.close();
  }
}

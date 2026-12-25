import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Enrichment } from '../packages/core/simulation.ts';
import { type Relation } from '../packages/core/model.ts';
import { app } from '../apps/server/app.ts';
import { type Store } from '../apps/server/db.ts';
import { createRun, control, getRun, insertEvent } from '../apps/server/store.ts';
import { type Adapters } from '../apps/server/engine.ts';
import { type Adapter } from '../apps/server/adapters/base.ts';
import { explore } from '../apps/server/scheduler.ts';
import { PendingReads, readScope } from '../apps/server/reads.ts';
import { capacities } from '../apps/server/jobs.ts';
import { claimEnrichment, controlEnrichment } from '../apps/server/simulation/enrichment-store.ts';
import { collectEnrichment } from '../apps/server/simulation/enrich.ts';
import { archived, page, overview, listEnrichments, caseScenario } from '../apps/server/simulation/reads.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { payment } from './simulation-store.ts';
import sqliteInit from '@sqlite.org/sqlite-wasm';
import { openImage } from '../apps/web/src/portable/database.ts';
import { scenarioCsv, scenarioRecord } from '../apps/server/simulation/report.ts';

export async function verifyProvenance(db: Store) {
  const known = payment(1, 'A', 'P', 350_000_000),
    more = payment(2, 'B', 'P', 150_000_000);
  const seed = payment(10, 'P', 'R', 500_000_000),
    outgoing = payment(11, 'R', 'other', 10);
  const later = payment(15, 'later', 'P', 150_000_000),
    foreign = payment(3, 'elsewhere', 'other', 30);
  const token = payment(8, 'otherToken', 'P', 150_000_000);
  token.asset = { id: 'tron:token', decimals: 6, symbol: 'TOK' };
  const events = [known, more, seed, later, foreign, token],
    id = await createRun(db, seed.to, {});
  const api = app(db),
    path = '/api/v1/runs/' + id + '/simulations';
  const dir = mkdtempSync(join(tmpdir(), 'tracer-provenance-'));
  try {
    await db.atomic(async (q) => {
      for (const e of [known, seed, outgoing]) await insertEvent(q, id, e);
    });
    await control(db, id, 'pause');
    const list = async (direction: string) =>
      (await api.inject({ url: path + '/seeds?direction=' + direction }))
        .json()
        .items.map((e: Relation) => e.id);
    assert.deepEqual(await list('forward'), [outgoing.id]);
    assert.deepEqual(await list('backward'), [seed.id]);
    assert.equal((await api.inject({ url: path + '/seeds?direction=sideways' })).statusCode, 400);
    const initial = await start(db, id, { seed: seed.id, direction: 'backward' });
    const forward = await start(db, id, { seed: seed.id });
    assert.notEqual(initial.id, forward.id);
    assert.equal(initial.version, forward.version);
    await simulate(db, { threads: 2, untilIdle: true });
    const before = (await page(db, id, initial.id, 'whole', 0)).items[0];
    assert.equal(before.unresolved, '150000000');
    const url = path + '/' + initial.id + '/results/' + before.id + '/enrich';
    const submit = () => api.inject({ url, method: 'POST', payload: { event: seed.id } });
    const [one, two] = await Promise.all([submit(), submit()]);
    assert.equal(one.statusCode, 202, one.body);
    assert.equal(two.statusCode, 202, two.body);
    assert.deepEqual(
      (await listEnrichments(db, id)).map((t) => t.state),
      ['queued'],
    );
    const pauseUrl = path + '/' + initial.id + '/enrichments/actions/';
    assert.equal(
      (
        await api.inject({ url: pauseUrl + 'pause', method: 'POST', payload: { event: seed.id } })
      ).json().state,
      'paused',
    );
    assert.equal(
      (
        await api.inject({ url: pauseUrl + 'resume', method: 'POST', payload: { event: seed.id } })
      ).json().state,
      'queued',
    );
    const seen: string[] = [];
    const adapter: Adapter = {
      chain: 'tron',
      anchor: async () => {
        throw Error('Ancre déjà figée');
      },
      block: async (height) => ({ height, hash: 'b' + height, time: height }),
      async history(n, anchor, c, o) {
        assert.equal(n.id, seed.from.id);
        assert.equal(anchor.height, 10);
        assert.equal(o!.before, 10);
        assert.deepEqual(o!.assets, ['tron:native']);
        return c.next
          ? { ids: [later.proof.tx, foreign.proof.tx, token.proof.tx], next: null }
          : { ids: [more.proof.tx, known.proof.tx], next: { next: 1 } };
      },
      async transaction(tx) {
        seen.push(tx);
        const e = events.find((e) => e.proof.tx === tx)!;
        return { proof: e.proof, events: [e] };
      },
    };
    const queue = await db.rows('SELECT id,state FROM jobs WHERE run=$1 ORDER BY id', [id]);
    const leased = (await claimEnrichment(db, capacities(2), 2))!;
    await collectEnrichment(db, adapter, leased, new PendingReads());
    const snapshot = join(dir, 'in-progress.sqlite'),
      checkpointSignal = new AbortController().signal;
    await makeSnapshot(db, id, snapshot, 'backup', true, {}, checkpointSignal, () => {});
    const resumed = await restoreSnapshot(db, snapshot, checkpointSignal);
    const [saved] = await listEnrichments(db, resumed.folder!);
    assert.equal(saved.state, 'paused');
    assert.equal(saved.scanned, 1);
    await controlEnrichment(db, resumed.folder!, saved.sim, saved.event, 'resume');
    await explore(db, { tron: adapter } as Adapters, {
      concurrency: 3,
      perChain: 2,
      pollMs: 5,
      untilIdle: true,
    });
    const [ticket] = await listEnrichments(db, id, initial.id);
    assert.equal((await listEnrichments(db, resumed.folder!))[0].state, 'complete');
    await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + resumed.folder! });
    assert.equal(ticket.state, 'complete', ticket.message);
    assert.equal(ticket.added, 1);
    assert.ok(seen.includes(more.proof.tx));
    assert.equal((await getRun(db, id))!.status, 'paused');
    assert.deepEqual(
      await db.rows('SELECT id,state FROM jobs WHERE run=$1 ORDER BY id', [id]),
      queue,
    );
    await simulate(db, { threads: 2, untilIdle: true });
    const after = await page(db, id, ticket.derived!, 'whole', 0);
    assert.equal(after.simulation.coverage.derivedFrom, initial.revision);
    assert.equal(after.items[0].traced, seed.amount);
    assert.equal(after.items[0].unresolved, '0');
    assert.deepEqual(
      after.items[0].ends.map((x) => x.node.value),
      ['A', 'B'],
    );
    await assert.rejects(archived(db, initial.version, more.id), /absente/);
    assert.equal((await archived(db, after.simulation.version, more.id)).id, more.id);
    assert.deepEqual(await caseScenario(db, id, initial.id, before.id), before);
    const csv = await api.inject({
      url: path + '/' + ticket.derived + '/results/' + after.items[0].id + '/export/csv',
    });
    assert.match(csv.body, /"source"/);
    assert.match(csv.body, /"backward"/);
    const reports = (
      await api.inject({ url: '/api/v1/runs/' + id + '/operations?view=overview' })
    ).json().enrichments as Enrichment[];
    assert.equal(reports[0].derived, ticket.derived);
    if (db.dialect === 'sqlite') {
      const file = join(dir, 'transmission.sqlite');
      await makeSnapshot(
        db,
        id,
        file,
        'transmission',
        false,
        {},
        new AbortController().signal,
        () => {},
      );
      const bytes = readFileSync(file);
      const portable = openImage(await sqliteInit(), bytes.length, (at, n) =>
        bytes.subarray(at, at + n),
      );
      try {
        assert.deepEqual(
          (await page(portable, id, ticket.derived!, 'whole', 0)).ranges,
          after.ranges,
        );
        const groups = await overview(portable, id, ticket.derived!, 'whole', 'paths', 0, 0, true);
        assert.deepEqual(groups.items, (await overview(db, id, ticket.derived!, 'whole', 'paths', 0, 0, true)).items);
        assert.ok(groups.items[0].family);
        const variants = await overview(portable, id, ticket.derived!, 'whole', 'paths', 0, 0, true, groups.items[0].family);
        assert.equal(variants.total, groups.items[0].variants);
        assert.equal(variants.items[0].id, groups.items[0].id);
        assert.equal((await listEnrichments(portable, id, initial.id))[0].derived, ticket.derived);
        const record = await scenarioRecord(portable, id, ticket.derived!, after.items[0].id);
        assert.deepEqual(record.scenario, after.items[0]);
        assert.equal(scenarioCsv(record), csv.body);
      } finally {
        await portable.close();
      }
    }
    const backup = join(dir, 'evidence.sqlite'),
      signal = new AbortController().signal;
    await makeSnapshot(db, id, backup, 'backup', true, {}, signal, () => {});
    const restored = await restoreSnapshot(db, backup, signal);
    const [copy] = await listEnrichments(db, restored.folder!);
    assert.notEqual(copy.derived, ticket.derived);
    assert.deepEqual(
      await caseScenario(db, restored.folder!, copy.derived!, after.items[0].id),
      after.items[0],
    );
    await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + restored.folder! });

    // A second independent missing branch is deleted while its source is still reading.
    const other = await start(db, id, {
      parent: initial.id,
      target: { node: more.from.id, amount: '0' },
    });
    await simulate(db, { threads: 1, untilIdle: true });
    const partial = (await page(db, id, other.id, 'whole', 0)).items[0];
    const req = await api.inject({
      method: 'POST',
      url: path + '/' + other.id + '/results/' + partial.id + '/enrich',
      payload: { event: seed.id },
    });
    assert.equal(req.statusCode, 202);
    let onRead!: () => void, onCancel!: () => void;
    const ready = new Promise<void>((resolve) => {
        onRead = resolve;
      }),
      cancelled = new Promise<void>((resolve) => {
        onCancel = resolve;
      });
    const waiting: Adapter = {
      ...adapter,
      async block() {
        onRead();
        const scope = readScope.getStore()!;
        return new Promise((_, reject) =>
          scope.addEventListener(
            'abort',
            () => {
              onCancel();
              reject(scope.reason);
            },
            { once: true },
          ),
        );
      },
    };
    const work = explore(db, { tron: waiting } as Adapters, { untilIdle: true, pollMs: 5 });
    await ready;
    assert.equal(
      (await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + id })).statusCode,
      204,
    );
    await Promise.all([cancelled, work]);
    assert.deepEqual(await listEnrichments(db, id), []);
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

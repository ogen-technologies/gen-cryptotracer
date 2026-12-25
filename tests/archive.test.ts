import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PendingReads } from '../apps/server/reads.ts';
const exec = promisify(execFile);
import sqliteInit from '@sqlite.org/sqlite-wasm';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, insertNode, insertEvent, getRun } from '../apps/server/store.ts';
import { compactPairs } from '../apps/server/atlas-facts.ts';
import { caseReads } from '../apps/server/case-reads.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { writeAccountSnapshot } from '../apps/server/profile-snapshots.ts';
import { packageSnapshot, unpackBackup } from '../apps/server/archives/container.ts';
import { openImage } from '../apps/web/src/portable/database.ts';
import { fixture, payment, recursiveFixture } from './simulation-store.ts';
import { start, controlSimulation } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { listSimulations, page, overview, caseScenario } from '../apps/server/simulation/reads.ts';
import { claimJobs, capacities } from '../apps/server/jobs.ts';
import { executeJob, type Adapters } from '../apps/server/engine.ts';
import { relation, vertex, nativeAsset } from '../packages/core/model.ts';
import { token2022, creditedAmount } from '../packages/core/money.ts';
import { eligibleSeed } from '../packages/core/simulation.ts';

const noop = () => {},
  signal = new AbortController().signal;
test('un calcul historique se relit sans colonnes récentes et se recalcule sur les mêmes preuves', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-scenario-history-')),
    db = await database('', ':memory:');
  try {
    const events = recursiveFixture(),
      id = await createRun(db, events[0].from);
    await db.atomic(async (q) => {
      for (const e of events) await insertEvent(q, id, e);
    });
    await control(db, id, 'pause');
    const initial = await start(db, id, { seed: events[0].id });
    await db.rows("UPDATE simulations SET identity='1/both/historical' WHERE id=$1", [initial.id]);
    await simulate(db, { threads: 2, untilIdle: true });
    const file = join(dir, 'legacy.sqlite');
    await makeSnapshot(db, id, file, 'backup', false, {}, signal, noop);
    const snapshot = new DatabaseSync(file);
    snapshot.exec(
      'DROP INDEX sim_examples_structure; DROP INDEX sim_examples_origins; DROP INDEX sim_examples_funding; ALTER TABLE sim_examples DROP COLUMN origin_key; ALTER TABLE sim_examples DROP COLUMN deep_amount; ALTER TABLE sim_examples DROP COLUMN explained; ALTER TABLE sim_examples DROP COLUMN split_count; ALTER TABLE sim_examples DROP COLUMN max_depth; ALTER TABLE sim_examples DROP COLUMN summary',
    );
    snapshot.exec("DROP TABLE sim_enrichments; UPDATE archive_info SET manifest=json_remove(manifest,'$.counts.sim_enrichments')");
    snapshot.exec("DROP TABLE profile_assets; DROP TABLE profile_snapshots; DROP TABLE profile_requests; UPDATE archive_info SET manifest=json_remove(manifest,'$.counts.profile_assets','$.counts.profile_snapshots')");
    snapshot.close();
    const bytes = await readFile(file);
    const reader = openImage(await sqliteInit(), bytes.length, (o, n) => bytes.subarray(o, o + n));
    try {
      const historical = await overview(reader, id, initial.id, 'whole', 'paths', 0, 0, false);
      assert.equal(historical.simulation.model, 1);
      assert.ok(historical.items.some((r) => r.total));
      assert.ok(historical.items.every((r) => !r.structure));
    } finally {
      await reader.close();
    }
    const copy = await restoreSnapshot(db, file, signal);
    assert.equal((await getRun(db, copy.id))?.project, copy.project);
    const [old] = await listSimulations(db, copy.folder!);
    const saved = await page(db, copy.folder!, old.id, 'whole', 0);
    const updated = await start(db, copy.folder!, { parent: old.id, fromSeed: true });
    assert.equal(updated.version, old.version);
    assert.notEqual(updated.id, old.id);
    await simulate(db, { threads: 2, untilIdle: true });
    const results = await overview(db, copy.folder!, updated.id, 'whole', 'paths', 0, 0, true);
    assert.equal(results.items[0].structure?.depth, 4);
    assert.deepEqual(await page(db, copy.folder!, old.id, 'whole', 0), saved);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('transmission, preuves versionnées et restauration de deux calculs avec leurs points de reprise', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-copy-')),
    db = await database('', join(dir, 'live')),
    api = app(db);
  try {
    const events = fixture(),
      e = events[0],
      id = await createRun(db, e.from, {}),
      base = '/api/v1/runs/' + id;
    const held = new AccountReading();
    const asset = { id: 'tron:1009999', symbol: 'TEST', decimals: 0 };
    await held.section('Avoirs du compte', 'https://index.test', async coverage => {
      held.holding(coverage, asset, '9007199254740993', 'token', 'TRC-10');
    });
    const identity = new AccountReading();
    await identity.section('Compte TRON confirmé', 'https://node.test', async coverage => {
      coverage.names = true;
      identity.fact(coverage, 'Nom déclaré sur TRON', 'Atelier archives', 'declared');
    });
    await db.atomic(async (q) => {
      await writeAccountSnapshot(q, id, e.from.id, 'assets', held);
      await writeAccountSnapshot(q, id, e.from.id, 'identity', identity);
      for (const r of events) {
        await insertNode(q, id, r.to, 1, r.from.id, r.id);
        await insertEvent(q, id, r);
      }
      await q.rows('INSERT INTO notes VALUES($1,$2,$3)', [id, e.from.id, 'note-privée-unique-845']);
      await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
        id,
        'tron',
        e.proof.tx,
        JSON.stringify({ proof: { ...e.proof, raw: { archived: 1 } }, events: [e] }),
      ]);
    });
    await control(db, id, 'pause');
    const s = await start(db, id, { seed: e.id });
    await simulate(db, { threads: 1, untilIdle: true });
    await control(db, id, 'resume');
    assert.equal((await db.rows('SELECT * FROM receipts WHERE run=$1', [id])).length, 1);
    await db.rows('UPDATE receipts SET data=$2 WHERE run=$1', [
      id,
      JSON.stringify({ proof: { ...e.proof, raw: { archived: 2 } }, events: [e] }),
    ]);
    await control(db, id, 'pause');
    const pending = await start(db, id, { seed: e.id });
    await controlSimulation(db, id, pending.id, 'pause');
    const live = caseReads(db),
      read = (routes: ReturnType<typeof caseReads>, key: string, query = {}) =>
        routes.get(key)!({ params: { id }, query });
    const raw = await read(live, '/flows', { mode: 'compact' });
    await db.atomic((q) => compactPairs(q, 'sqlite', id));
    assert.deepEqual(await read(caseReads(db), '/flows', { mode: 'compact' }), raw);
    const file = join(dir, 'enquete.sqlite'),
      template = 'dist/web/portable.html';
    const m = await makeSnapshot(
      db,
      id,
      file,
      'transmission',
      false,
      { version: 1, projection: 'plan' },
      signal,
      noop,
    );
    assert.equal(m.missingReceipts, 4);
    assert.equal(m.counts.notes, 0);
    assert.equal(m.counts.simulations, 2);
    const image = await readFile(file);
    assert.ok(!image.includes(Buffer.from('note-privée-unique-845')));
    const local = openImage(await sqliteInit(), image.length, (o, n) => image.subarray(o, o + n));
    try {
      const reads = caseReads(local);
      assert.equal((await read(reads, '/nodes', { search: 'Atelier archives' })).items[0].id, e.from.id);
      for (const [key, query] of [
        ['/graph', { mode: 'compact' }],
        ['/flows', { mode: 'compact' }],
        ['/flows/pair', { a: e.from.id, b: e.to.id }],
        ['/events', {}],
        ['/chronology', { event: e.id }],
        ['/profile', { node: e.to.id }],
        ['/profile', { node: e.from.id, part: 'assets' }],
        ['/receipt', { chain: 'tron', tx: e.proof.tx, simulation: s.id }],
      ] as const)
        assert.deepEqual(
          JSON.parse(JSON.stringify(await read(reads, key, query))),
          JSON.parse(JSON.stringify(await read(live, key, query))),
          key,
        );
      assert.equal(
        (await read(reads, '/receipt', { chain: 'tron', tx: e.proof.tx, simulation: s.id })).receipt
          .proof.raw.archived,
        1,
      );
      assert.equal(
        (await read(reads, '/receipt', { chain: 'tron', tx: e.proof.tx })).receipt.proof.raw
          .archived,
        2,
      );
      assert.ok((await page(local, id, s.id, 'whole', 0)).items.length > 0);
      const digest = await overview(local, id, s.id, 'whole', 'paths', 0, 0, true);
      assert.ok(digest.items[0].structure!.splits > 0);
      assert.deepEqual(
        await caseScenario(local, id, s.id, digest.items[0].id),
        await caseScenario(db, id, s.id, digest.items[0].id),
      );
    } finally {
      await local.close();
    }
    const html = join(dir, 'case.html'),
      a = await packageSnapshot(file, html, template, m, signal, noop);
    assert.equal(
      a.sha256,
      createHash('sha256')
        .update(await readFile(html))
        .digest('hex'),
    );
    const contents = await readFile(html, 'utf8'),
      payload = contents.match(/id="archive-data"[^>]*>([^<]*)/);
    assert.deepEqual(Buffer.from(payload![1], 'base64'), image);
    assert.ok(contents.includes("connect-src 'none'"));
    const zip = join(dir, 'case.zip');
    await packageSnapshot(file, zip, template, m, signal, noop, 0);
    await exec('unzip', ['-t', zip]);
    assert.deepEqual(
      (await exec('unzip', ['-p', zip, 'enquete.sqlite'], { encoding: 'buffer', maxBuffer: 10e6 }))
        .stdout,
      image,
    );
    await assert.rejects(restoreSnapshot(db, file, signal), /incompatible/);
    const bfile = join(dir, 'backup.sqlite'),
      backup = join(dir, 'work.ctbackup'),
      dest = join(dir, 'extract.sqlite');
    const m2 = await makeSnapshot(db, id, bfile, 'backup', false, undefined, signal, noop);
    await packageSnapshot(bfile, backup, template, m2, signal, noop);
    await unpackBackup(backup, dest, signal);
    const restored = await api.inject({
      method: 'POST',
      url: '/api/v1/restore',
      headers: { 'content-type': 'application/vnd.cryptotracer.backup' },
      payload: await readFile(backup),
    });
    assert.equal(restored.statusCode, 201, restored.body);
    const copy = restored.json().id;
    assert.notEqual(copy, id);
    assert.equal((await getRun(db, copy))!.status, 'paused');
    const restoredProfile = await api.inject({
      url: '/api/v1/projects/' + restored.json().project + '/atlas/profile?' + new URLSearchParams({ node: e.from.id, part: 'export' }),
    });
    assert.equal(restoredProfile.statusCode, 200);
    const { holdings } = restoredProfile.json();
    assert.equal(holdings.snapshot.observedAt, held.snapshot.observedAt);
    assert.deepEqual(holdings.items, [...held.assets.values()].map(h => JSON.parse(JSON.stringify(h))));
    const dossier = (await api.inject({ url: '/api/v1/projects/' + restored.json().project + '/exports/table/json?wholeMap=1' })).json();
    assert.equal(dossier.profile_assets[0].node, e.from.id);
    assert.equal(dossier.profile_assets[0].data.amount, '9007199254740993');
    assert.equal(dossier.profile_snapshots[0].data.observedAt, held.snapshot.observedAt);
    assert.ok(dossier.events.every((event: { asset?: { id: string } }) => event.asset?.id !== asset.id));
    assert.equal(
      (await db.rows('SELECT body FROM notes WHERE run=$1', [restored.json().folder]))[0].body,
      'note-privée-unique-845',
    );
    const versions = await listSimulations(db, restored.json().folder);
    assert.equal(versions.length, 2);
    const finished = versions.find((x) => x.status === 'complete')!,
      paused = versions.find((x) => x.status === 'paused')!;
    assert.ok((await page(db, restored.json().folder, finished.id, 'whole', 0)).items.length);
    assert.ok((await overview(db, restored.json().folder, finished.id, 'whole', 'paths', 0, 0, true)).total);
    await controlSimulation(db, restored.json().folder, paused.id, 'resume');
    await simulate(db, { threads: 1, untilIdle: true });
    assert.ok((await page(db, restored.json().folder, paused.id, 'whole', 0)).items.length);
    const broken = await readFile(backup);
    broken[broken.length - 1] ^= 1;
    const refused = await api.inject({
      method: 'POST',
      url: '/api/v1/restore',
      headers: { 'content-type': 'application/vnd.cryptotracer.backup' },
      payload: broken,
    });
    assert.equal(refused.statusCode, 400);
    const corrupt = new DatabaseSync(dest);
    corrupt.exec('DELETE FROM nodes');
    corrupt.close();
    await assert.rejects(restoreSnapshot(db, dest, signal), /Décompte/);
    assert.equal((await db.rows('SELECT COUNT(*) AS n FROM runs'))[0].n, 4);
    // Exercise the file-backed asynchronous worker and its actual HTTP download.
    let job = (
      await api.inject({
        method: 'POST',
        url: base + '/exports',
        payload: { kind: 'transmission' },
      })
    ).json();
    for (let i = 0; i < 200 && job.state === 'preparing'; i++) {
      await new Promise((r) => setTimeout(r, 25));
      job = (await api.inject({ url: base + '/exports/' + job.id })).json();
    }
    assert.equal(job.state, 'ready', job.error);
    assert.ok(job.sha256);
    const download = await api.inject({ url: base + '/exports/' + job.id + '/download' });
    assert.equal(createHash('sha256').update(download.rawPayload).digest('hex'), job.sha256);
    await api.inject({ method: 'DELETE', url: base });
  } finally {
    await api.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('reprise ciblée d’un reçu à son bloc, crédits Token-2022 et UTXO dans un même bloc', async () => {
  const db = await database('', ':memory:'),
    api = app(db);
  try {
    const v = vertex('sol', 'a'),
      w = vertex('sol', 'b'),
      p = {
        chain: 'sol' as const,
        tx: 't',
        height: 5,
        blockHash: 'h',
        time: 55,
        position: '0',
        index: 0,
        source: 'rejeu',
        raw: { programId: token2022 },
      };
    const asset = { id: 'sol:token', decimals: 2, symbol: 'T' },
      e = relation(p, v, w, 'transfer', asset, '100');
    e.credited = '93';
    const unknown = relation({ ...p, tx: 't2' }, v, w, 'transfer', asset, '25'),
      id = await createRun(db, v, {}),
      base = '/api/v1/runs/' + id;
    await insertNode(db, id, w, 1, v.id, e.id);
    await insertEvent(db, id, e);
    await insertEvent(db, id, unknown);
    await control(db, id, 'pause');
    await db.rows('UPDATE runs SET anchors=$2 WHERE id=$1', [
      id,
      JSON.stringify({ sol: { height: 6, hash: 'anch', time: 90 } }),
    ]);
    const read = async (route: string) => (await api.inject({ url: base + route })).json();
    const missing = await read('/missing-receipts');
    assert.equal(missing.total, 2);
    const job = missing.items.find((x: any) => x.tx === 't');
    const retry = async () =>
      api.inject({ url: base + '/branches/retry', method: 'POST', payload: job });
    assert.equal((await retry()).statusCode, 202);
    let jobs = await claimJobs(db, 1, capacities(1));
    assert.equal(jobs[0].task, 'repair');
    const adapters = {
      sol: {
        block: async () => ({ height: 6, hash: 'anch', time: 90 }),
        transaction: async () => ({ proof: { ...p, blockHash: 'other' }, events: [e] }),
      },
    } as unknown as Adapters;
    await executeJob(db, adapters, jobs[0], new PendingReads());
    assert.equal((await read('/missing-receipts')).total, 2);
    assert.equal((await retry()).statusCode, 202);
    jobs = await claimJobs(db, 1, capacities(1));
    adapters.sol.transaction = async () => ({ proof: p, events: [e] });
    await executeJob(db, adapters, jobs[0], new PendingReads());
    assert.equal((await read('/missing-receipts')).total, 1);
    const receiptUrl = '/receipt?chain=sol&tx=t&height=5&blockHash=';
    assert.equal((await read(receiptUrl + 'h')).complete, true);
    const conflictingBlock = await read(receiptUrl + 'other');
    assert.equal(conflictingBlock.available, true);
    assert.equal(conflictingBlock.blockMatches, false);
    assert.equal(conflictingBlock.complete, false);
    assert.equal((await getRun(db, id))!.status, 'paused');
    const flow = await read('/flows/pair?' + new URLSearchParams({ a: v.id, b: w.id })),
      vol = flow.pair.volumes[0];
    assert.deepEqual(
      [vol.ab, vol.receivedAB, vol.feesAB, vol.unknownCreditAB],
      ['125', '93', '7', 1],
    );
    const csv = await api.inject({ url: base + '/export/csv' });
    assert.match(csv.body, /"93","7","0"/);
    for (const [i, credit] of ['9007199254740994', '3.2'].entries()) {
      const conflicting = relation(
        { ...p, tx: 'invalid' + i },
        v,
        w,
        'transfer',
        asset,
        '9007199254740993',
      );
      conflicting.credited = credit;
      assert.equal(creditedAmount(conflicting), undefined);
      assert.equal(eligibleSeed(conflicting), false);
      await insertEvent(db, id, conflicting);
    }
    const measured = relation({ ...p, tx: 'large' }, v, w, 'transfer', asset, '9007199254740993');
    measured.credited = '0009007199254740992';
    await insertEvent(db, id, measured);
    for (const compact of [false, true]) {
      if (compact) await db.atomic((q) => compactPairs(q, 'sqlite', id));
      const { pair } = await caseReads(db).get('/flows/pair')!({
        params: { id },
        query: { a: v.id, b: w.id },
      });
      const actual = pair.volumes[0];
      assert.deepEqual(
        [actual.receivedAB, actual.feesAB, actual.unknownCreditAB],
        ['9007199254741085', '8', 3],
      );
    }
    const btc = vertex('btc', 'B'),
      source = vertex('btc', 'tx1', 'transaction'),
      dest = vertex('btc', 'tx2', 'transaction');
    const out = relation(
      { ...p, chain: 'btc', tx: 'tx1', position: 'vout/1', index: null },
      source,
      btc,
      'transfer',
      nativeAsset('btc'),
      '10',
    );
    const spend = relation(
      { ...out.proof, tx: 'tx2', position: 'vin/0', raw: { txid: 'tx1', vout: 1 } },
      btc,
      dest,
      'transfer',
      nativeAsset('btc'),
      '10',
    );
    const unrelated = relation(
      { ...spend.proof, tx: 'tx3', raw: { txid: 'tx1', vout: 2 } },
      btc,
      dest,
      'transfer',
      nativeAsset('btc'),
      '10',
    );
    for (const row of [out, spend, unrelated]) await insertEvent(db, id, row);
    for (const [pivot, direction, target] of [
      [out, 'out', spend],
      [spend, 'in', out],
    ] as const) {
      const data = await read('/chronology?' + new URLSearchParams({ event: pivot.id, direction }));
      assert.deepEqual(
        data.items.map((x: any) => x.id),
        [target.id],
      );
    }
  } finally {
    await api.close();
    await db.close();
  }
});
test('les références de transactions restent distinctes quand une paire change après indexation', async () => {
  const db = await database('', ':memory:');
  try {
    const [first, other] = fixture(),
      id = await createRun(db, first.from, {}),
      req = { params: { id }, query: { mode: 'compact' } };
    await insertNode(db, id, first.to, 1, first.from.id, first.id);
    await insertNode(db, id, other.to, 1, first.to.id, other.id);
    await insertEvent(db, id, first);
    await insertEvent(db, id, other);
    await db.atomic((q) => compactPairs(q, 'sqlite', id));
    const add = relation(
      { ...first.proof, position: 'log/2' },
      first.from,
      other.to,
      'transfer',
      first.asset,
      '300',
    );
    await insertEvent(db, id, add);
    const reverse = relation(
      { ...first.proof, position: 'log/3' },
      other.to,
      first.from,
      'transfer',
      first.asset,
      '75',
    );
    await insertEvent(db, id, reverse);
    const map = () => caseReads(db).get('/flows')!(req);
    const before = await map(),
      pair = before.pairs.find((p: any) => p.events === 3);
    assert.ok(pair);
    assert.equal(pair.transactions, 1);
    assert.equal(pair.transactionsAB, 1);
    assert.equal(pair.transactionsBA, 1);
    await db.atomic((q) => compactPairs(q, 'sqlite', id));
    assert.deepEqual(await map(), before);
    await db.rows('DELETE FROM events WHERE run=$1 AND id=$2', [id, first.id]);
    const changed = await map();
    assert.equal(changed.pairs.find((p: any) => p.events === 2).transactions, 1);
    await db.atomic((q) => compactPairs(q, 'sqlite', id));
    assert.deepEqual(await map(), changed);
  } finally {
    await db.close();
  }
});
test('la pagination des preuves de groupe retrouve les anciens échanges au-delà du journal récent', async () => {
  const db = await database('', ':memory:');
  try {
    const seed = payment(0, 'A', 'B', 1),
      id = await createRun(db, seed.from, {});
    const ids: string[] = [];
    await db.atomic(async (q) => {
      await insertNode(q, id, seed.to, 1, seed.from.id, seed.id);
      const other = payment(1024, 'A', 'C', 1);
      await insertNode(q, id, other.to, 2, seed.to.id, other.id);
      for (let i = 0; i < 1180; i++) {
        const match = i < 1024 || i >= 1178;
        const e = payment(i, 'A', match ? 'B' : 'C', 1);
        await insertEvent(q, id, e);
        if (match) ids.push(e.id);
      }
      await compactPairs(q, 'sqlite', id);
    });
    const read = caseReads(db).get('/flows/pair')!;
    ids.reverse();
    for (const [offset, limit] of [
      [0, 2],
      [2, 5],
      [1024, 5],
    ]) {
      const detail = await read({
        params: { id },
        query: { mode: 'compact', a: seed.from.id, b: 'group:tron:1:address', offset, limit },
      });
      assert.equal(detail.pair.events, ids.length);
      assert.deepEqual(
        detail.proofs.map((e: typeof seed) => e.id),
        ids.slice(offset, offset + limit),
      );
    }
  } finally {
    await db.close();
  }
});
test('la copie en cours voit une seule révision et une préparation annulée ne propose aucun téléchargement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-mvcc-')),
    db = await database('', join(dir, 'live')),
    api = app(db);
  try {
    const [e, added] = fixture(),
      id = await createRun(db, e.from, {}),
      base = '/api/v1/runs/' + id;
    await insertEvent(db, id, e);
    let update: Promise<boolean> | undefined;
    const m = await makeSnapshot(
      db,
      id,
      join(dir, 'frozen'),
      'transmission',
      false,
      undefined,
      signal,
      (phase) => {
        if (phase === 'runs' && !update) update = db.atomic((q) => insertEvent(q, id, added));
      },
    );
    await update;
    assert.equal((await getRun(db, id))!.events, 2);
    assert.equal(m.run.events, 1);
    assert.equal(m.counts.events, 1);
    const first = (
      await api.inject({
        method: 'POST',
        url: base + '/exports',
        payload: { kind: 'transmission' },
      })
    ).json();
    const next = (
      await api.inject({ method: 'POST', url: base + '/exports', payload: { kind: 'backup' } })
    ).json();
    await api.inject({ method: 'DELETE', url: base + '/exports/' + next.id });
    let state = next.state;
    for (let i = 0; i < 200 && state === 'preparing'; i++) {
      await new Promise((r) => setTimeout(r, 20));
      state = (await api.inject({ url: base + '/exports/' + next.id })).json().state;
    }
    assert.equal(state, 'cancelled');
    assert.equal(
      (await api.inject({ url: base + '/exports/' + next.id + '/download' })).statusCode,
      409,
    );
    assert.equal((await api.inject({ url: base + '/exports/' + first.id })).json().state, 'ready');
    await api.inject({ method: 'DELETE', url: base });
  } finally {
    await api.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

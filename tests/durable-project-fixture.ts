import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from '../apps/server/app.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { deletionPage } from '../apps/server/case-deletion.ts';
import { storeReceipt } from '../apps/server/project-storage.ts';
import { evidenceStamp, invalidProjectFacts, lockEvidence, removeInvalidFacts } from '../apps/server/project-forks.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';
import { claimJobs, capacities } from '../apps/server/jobs.ts';
import { executeJob, type Adapters } from '../apps/server/engine.ts';
import { PendingReads } from '../apps/server/reads.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { publishScenarioReceipt } from '../apps/server/simulation/project-evidence.ts';
import type { Store } from '../apps/server/sql.ts';
import { allChains, nativeAsset, relation, vertex } from '../packages/core/model.ts';

function barrier() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

export async function verifyDurableProject(db: Store) {
  const api = app(db);
  const dir = await mkdtemp(join(tmpdir(), 'atlas-durability-'));
  const signal = new AbortController().signal;
  async function request(
    url: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
    payload?: object,
  ) {
    const res = await api.inject({ url: '/api/v1' + url, method, payload });
    assert.ok(res.statusCode < 300, method + ' ' + url + ' ' + res.body);
    if (res.body) return res.json();
  }
  try {
    const { id: project } = await request('/projects', 'POST', { name: 'Enquête partagée' });
    const base = '/projects/' + project,
      atlas = (await request(base)).atlas.id;
    assert.equal((await request(base + '/atlas/graph')).totalNodes, 0);
    const first = await request(base + '/folders', 'POST', { name: 'Comptabilité' });
    const other = await request(base + '/folders', 'POST', { name: 'Piste privée' });
    const a = vertex('tron', 'Alpha'),
      b = vertex('tron', 'Beta');
    const event = relation(
      {
        chain: 'tron',
        height: 2,
        blockHash: 'block2',
        time: 2000,
        index: 0,
        position: '0',
        tx: 'transfer',
        source: 'fixture',
        raw: {},
      },
      a,
      b,
      'transfer',
      nativeAsset('tron'),
      '500',
    );
    const tx = vertex('tron', event.proof.tx, 'transaction');
    const receipt = { proof: event.proof, events: [event], signals: [], contexts: [], gaps: [] };
    const primary = await createRun(db, a, {}, 'Départ', false, 1, project);
    const second = await createRun(db, b, {}, 'Arrivée', false, 1, project);
    for (const f of [first, other])
      await request(base + '/folders/' + f.id + '/nodes/' + encodeURIComponent(a.id), 'PUT');
    await Promise.all(
      [primary, second].map((p) =>
        db.atomic(async (q) => {
          await insertNode(q, p, a, 0);
          await insertNode(q, p, b, 1, a.id, event.id);
          await insertNode(q, p, tx, 1, a.id, event.id);
          await insertEvent(q, p, event, project);
          await storeReceipt(q, p, 'tron', event.proof.tx, JSON.stringify(receipt), project);
        }),
      ),
    );
    const publicOnly = relation(
      { ...event.proof, tx: 'scenario-only' },
      b,
      vertex('tron', 'Gamma'),
      'transfer',
      nativeAsset('tron'),
      '400',
    );
    await db.atomic((q) =>
      publishScenarioReceipt(
        q,
        project,
        { ...receipt, proof: publicOnly.proof, events: [publicOnly] },
        [publicOnly],
      ),
    );
    const calc = await start(db, first.id, { seed: publicOnly.id });
    assert.ok(calc.id);
    const frozenProof = '/atlas/simulations/' + calc.id + '/proof?event=' + encodeURIComponent(publicOnly.id);
    const frozenReceipt = '/atlas/receipt?' + new URLSearchParams({
      chain: 'tron', tx: publicOnly.proof.tx, simulation: calc.id, height: '2', blockHash: 'block2',
    });
    assert.equal((await request(base + frozenProof)).proof.blockHash, 'block2');
    assert.equal((await request(base + frozenReceipt)).blockMatches, true);
    const note = (folder: string, value: string) =>
      request(base + '/atlas/annotations', 'PUT', {
        node: b.id,
        points: [folder],
        edit: { kind: 'note', value },
      });
    await note(first.id, 'destination-private-001');
    await note(other.id, 'other-private-002');
    for (const [path, payload] of [
      ['note', { node: a.id, body: 'private' }],
      ['highlights', { node: a.id, enabled: true }],
      ['tags', { node: a.id, tag: null }],
    ] as const) {
      const response = await api.inject({ method: 'PUT', url: '/api/v1/runs/' + primary + '/' + path, payload });
      assert.equal(response.statusCode, 409);
    }
    for (const [i, mode] of ['plan', 'orbit'].entries())
      await request(base + '/atlas/positions', 'PUT', {
        mode,
        revision: i,
        changes: [{ node: b.id, position: { x: 1, y: 2, z: 3 } }],
      });
    const positions = (await request(base + '/atlas/positions')).positions;
    const selection = { folders: [first.id] };
    const counts = await request(base + '/exports/selection?folders=' + first.id);
    assert.deepEqual([counts.events, counts.receipts, counts.scenarios], [2, 2, 1]);
    const file = join(dir, 'target.sqlite');
    const target = await makeSnapshot(
      db,
      atlas,
      file,
      'backup',
      true,
      {},
      signal,
      () => {},
      undefined,
      undefined,
      selection,
    );
    assert.equal(target.unique?.events, 2);
    const bytes = await readFile(file);
    assert.ok(bytes.includes(Buffer.from('destination-private-001')));
    assert.ok(!bytes.includes(Buffer.from('other-private-002')));
    const imported = await restoreSnapshot(db, file, signal);
    assert.equal((await request('/projects/' + imported.project)).folders.length, 1);
    for (const path of [frozenProof, frozenReceipt])
      assert.equal((await api.inject('/api/v1/projects/' + imported.project + path)).statusCode, 404);
    const publicTable = await request(base + '/exports/table/json?folders=' + first.id);
    assert.equal(publicTable.events.length, 2);
    assert.ok(!JSON.stringify(publicTable).includes('destination-private-001'));
    const facts = await db.rows('SELECT id,fact,amount FROM events WHERE run=$1 ORDER BY id', [
      atlas,
    ]);
    assert.deepEqual(facts.map((f) => f.amount).sort(), ['400', '500']);
    assert.equal(
      (
        await db.rows('SELECT run FROM event_discoveries WHERE atlas=$1 AND id=$2', [
          atlas,
          event.id,
        ])
      ).length,
      2,
    );
    const revision = (await request(base)).atlas.graphRevision;
    const [lease] = await claimJobs(db, 1, capacities(1));
    assert.ok(lease && [primary, second].includes(lease.run));
    const pin = { hash: 'block2', height: 2, time: 2000 };
    const reading = barrier(), hold = barrier();
    const tronAdapter: Adapter = {
      chain: 'tron',
      anchor: async () => pin,
      block: async () => pin,
      async history() {
        reading.release();
        await hold.pending;
        return { ids: [event.proof.tx], next: null };
      },
      transaction: async () => receipt,
    };
    const source = Object.fromEntries(allChains.map((c) => [c, tronAdapter])) as Adapters;
    const collecting = executeJob(db, source, lease, new PendingReads());
    await reading.pending;
    try {
      for (const f of [other, first]) {
        await request(base + '/folders/' + f.id, 'DELETE');
        while ((await db.rows('SELECT 1 FROM case_deletions WHERE run=$1', [f.id])).length)
          await deletionPage(db, f.id, async () => {});
        assert.equal((await request(base)).atlas.graphRevision, revision);
        assert.equal(
          (await db.rows('SELECT status FROM runs WHERE id=$1', [primary]))[0].status,
          'running',
        );
        assert.deepEqual(
          await db.rows('SELECT id,fact,amount FROM events WHERE run=$1 ORDER BY id', [atlas]),
          facts,
        );
      }
    } finally {
      hold.release();
      await collecting;
    }
    assert.equal(
      (await db.rows('SELECT state FROM jobs WHERE run=$1 AND id=$2', [lease.run, lease.id]))[0]
        .state,
      'done',
    );
    for (const id of [second, primary]) await request(base + '/primary-nodes/' + id, 'DELETE');
    const state = await request(base);
    assert.deepEqual(state.primaryNodes, []);
    assert.deepEqual(state.folders, []);
    assert.deepEqual(state.retiredNodes.map((p: { name: string }) => p.name).sort(), ['Arrivée', 'Départ']);
    const trail = await request(base + '/atlas/trail?node=' + encodeURIComponent(tx.id) + '&point=' + primary);
    assert.deepEqual(trail.nodes.map((n: { id: string }) => n.id), [a.id, tx.id]);
    assert.equal(trail.nodes[1].discovery.kind, 'transfer');
    assert.deepEqual((await request(base + '/atlas/positions')).positions, positions);
    assert.equal((await request(base + '/atlas/graph')).totalEvents, 2);
    assert.equal(
      (await request(base + '/atlas/profile?node=' + encodeURIComponent(b.id))).count,
      2,
    );
    assert.ok((await request(base + '/atlas/flows')).pairs.length);
    assert.equal((await request(base + '/exports/table/json?wholeMap=1')).receipts.length, 2);
    const emptyFolderBackup = join(dir, 'no-folders.sqlite');
    await makeSnapshot(
      db,
      atlas,
      emptyFolderBackup,
      'backup',
      false,
      {},
      signal,
      () => {},
      undefined,
      undefined,
      { wholeMap: true },
    );
    const saved = await restoreSnapshot(db, emptyFolderBackup, signal);
    const copy = await request('/projects/' + saved.project);
    assert.deepEqual([copy.primaryNodes, copy.folders], [[], []]);
    assert.equal(copy.atlas.events, 2);
    assert.deepEqual(
      (await request('/projects/' + saved.project + '/atlas/positions')).positions,
      positions,
    );
    const audit = await request(base + '/folders', 'POST', { name: 'Transactions signalées' });
    const addNote = (node: string, value: string) => request(base + '/atlas/annotations', 'PUT', {
      node, points: [audit.id], edit: { kind: 'note', value },
    });
    await addNote(tx.id, 'note de travail');
    const foreign = relation({ ...event.proof, chain: 'eth' }, vertex('eth', 'origin'), vertex('eth', 'other'),
      'transfer', nativeAsset('eth'), '300');
    const bridge = {
      ...relation({ ...foreign.proof, tx: 'bridge-origin' }, foreign.from, b, 'bridge'),
      counterpart: event.proof,
    };
    for (const e of [foreign, bridge]) await db.atomic(q => publishScenarioReceipt(q, project,
      { ...receipt, proof: e.proof, events: [e] }, [e]));
    const captured = await evidenceStamp(db, atlas);
    const receiptOnly = { ...receipt, proof: { ...event.proof, tx: 'without-event' }, events: [] };
    await db.atomic(q => storeReceipt(q, atlas, 'tron', receiptOnly.proof.tx, JSON.stringify(receiptOnly), project));
    await assert.rejects(db.atomic(q => lockEvidence(q, db.dialect, atlas, captured.evidence_epoch, captured)), /blocs de référence/);
    await db.atomic(q => publishScenarioReceipt(q, project, receiptOnly, []));
    await addNote(vertex('tron', receiptOnly.proof.tx, 'transaction').id, 'reçu seul');
    await addNote(vertex('tron', publicOnly.proof.tx, 'transaction').id, '');
    const filtered = await request(base + '/exports/table/json?folders=' + audit.id);
    assert.deepEqual(filtered.events.map((e: { id: string }) => e.id).sort(), [event.id, bridge.id].sort());
    assert.deepEqual(filtered.receipts.map((r: { chain: string; tx: string }) => r.chain + '/' + r.tx).sort(),
      ['eth/bridge-origin', 'tron/transfer', 'tron/without-event']);
    assert.ok(!JSON.stringify(filtered).includes('note de travail'));
    const preview = await request(base + '/exports/selection?folders=' + audit.id);
    assert.deepEqual([preview.nodes, preview.events, preview.receipts], [filtered.nodes.length, 2, 3]);
    const annotatedBackup = join(dir, 'annotated.sqlite');
    const manifest = await makeSnapshot(db, atlas, annotatedBackup, 'backup', false, {}, signal, () => {},
      undefined, undefined, { folders: [audit.id] });
    assert.deepEqual([manifest.unique?.events, manifest.unique?.receipts], [2, 3]);
    const restored = await restoreSnapshot(db, annotatedBackup, signal);
    assert.equal((await request('/projects/' + restored.project + '/atlas/graph')).totalEvents, 2);
    const invalid = await invalidProjectFacts(db, atlas, ['tron'], async () => ({ hash: 'replacement-block' }));
    await db.atomic(q => removeInvalidFacts(q, atlas, invalid));
    assert.deepEqual((await request(base + '/atlas/trail?node=' + encodeURIComponent(tx.id) + '&point=' + primary)).events, []);
    assert.equal((await request(base + '/primary-nodes/' + second)).events, 0);
    assert.equal((await request(base + '/atlas/graph')).totalEvents, 1);
    const late = relation({ ...event.proof, tx: 'late-receipt' }, a, b, 'transfer', nativeAsset('tron'), '50');
    const lateRun = await createRun(db, vertex('tron', late.proof.tx, 'transaction'), {}, 'Lecture en cours', false, 1, project);
    const [work] = await claimJobs(db, 1, capacities(1));
    assert.equal(work.run, lateRun);
    const fetching = barrier(), resume = barrier();
    const lateAdapter = { ...tronAdapter, async transaction() {
      fetching.release();
      await resume.pending;
      return { ...receipt, proof: late.proof, events: [late] };
    } };
    const job = executeJob(db, { ...source, tron: lateAdapter }, work, new PendingReads());
    try {
      await Promise.race([fetching.pending, job.then(() => assert.fail('Le reçu devait être en cours de lecture.'))]);
      await db.atomic(q => removeInvalidFacts(q, atlas, []));
    } finally {
      resume.release();
      await job;
    }
    const [retry] = await db.rows('SELECT state,reason FROM jobs WHERE run=$1 AND id=$2', [lateRun, work.id]);
    assert.equal(retry.state, 'ready');
    assert.match(retry.reason, /blocs de référence/);
    assert.deepEqual(await db.rows('SELECT id FROM events WHERE run=$1 AND id=$2', [atlas, late.id]), []);
    assert.deepEqual(await db.rows('SELECT tx FROM receipts WHERE run=$1 AND chain=$2 AND tx=$3', [atlas, 'tron', late.proof.tx]), []);
  } finally {
    await api.close();
    await rm(dir, { recursive: true, force: true });
  }
}

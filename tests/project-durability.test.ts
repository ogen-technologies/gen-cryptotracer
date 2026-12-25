import assert from 'node:assert/strict';
import test from 'node:test';
import { app } from '../apps/server/app.ts';
import { createAtlas } from '../apps/server/atlas-storage.ts';
import { database } from '../apps/server/db.ts';
import { createFolder } from '../apps/server/project-folders.ts';
import { invalidProjectFacts, removeInvalidFacts } from '../apps/server/project-forks.ts';
import { publishScenarioReceipt } from '../apps/server/simulation/project-evidence.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { applyBranch, branchImpact } from '../apps/server/storage/branches.ts';
import { nativeAsset, relation, vertex } from '../packages/core/model.ts';
import { verifyDenseFolderDeletion } from './dense-project-fixture.ts';
import { verifyDurableProject } from './durable-project-fixture.ts';

test('La carte, les preuves et les scénarios survivent aux changements de dossiers selon leur propriétaire', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyDurableProject(db);
  } finally {
    await db.close();
  }
});

test('Supprimer un dossier sur 10 000 nœuds et 25 000 relations ne lit aucune table de preuves', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyDenseFolderDeletion(db);
  } finally {
    await db.close();
  }
});

test('Une réorganisation et une purge gardent le bloc exact du scénario et les autres mouvements confirmés', async () => {
  const db = await database('', ':memory:');
  const api = app(db);
  try {
    const project = 'fork-atlas';
    const [atlas, folder] = await db.atomic(async (q) => {
      await q.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,1)', [project, 'Reorg']);
      return [await createAtlas(q, project), await createFolder(q, project, 'Investigation')];
    });
    const payment = (n: number) =>
      relation(
        {
          chain: 'tron',
          height: n,
          blockHash: 'old' + n,
          time: n * 1000,
          index: 0,
          position: '0',
          tx: 'payment' + n,
          source: 'fixture',
          raw: {},
        },
        vertex('tron', 'from' + n),
        vertex('tron', 'to' + n),
        'transfer',
        nativeAsset('tron'),
        '500',
      );
    const [one, two, three] = [1, 2, 3].map(payment);
    for (const e of [one, two, three])
      await db.atomic((q) =>
        publishScenarioReceipt(q, project, { events: [e], proof: e.proof }, [e]),
      );
    const work = await start(db, folder, { seed: two.id });
    const invalid = await invalidProjectFacts(db, atlas, ['tron'], async (_chain, height) => ({
      hash: height === 2 ? 'new2' : 'old' + height,
    }));
    await db.atomic((q) => removeInvalidFacts(q, atlas, invalid));
    const base = '/api/v1/projects/' + project + '/atlas';
    const frozen = await api.inject(base + '/simulations/' + work.id + '/proof?event=' + encodeURIComponent(two.id));
    assert.equal(frozen.statusCode, 200);
    assert.equal(frozen.json().proof.blockHash, 'old2');
    const receiptUrl = base + '/receipt?chain=tron&tx=' + two.proof.tx + '&height=2&blockHash=old2';
    assert.equal((await api.inject(receiptUrl)).json().available, false);
    const frozenReceipt = (await api.inject(receiptUrl + '&simulation=' + work.id)).json();
    assert.equal(frozenReceipt.blockMatches, true);
    assert.equal(frozenReceipt.receipt.proof.blockHash, 'old2');
    assert.deepEqual(
      (await db.rows('SELECT id FROM events WHERE run=$1 ORDER BY id', [atlas])).map((r) => r.id),
      [one.id, three.id],
    );
    assert.deepEqual(
      (await db.rows('SELECT kind FROM superseded_proofs WHERE run=$1 ORDER BY kind', [atlas])).map(
        (r) => r.kind,
      ),
      ['event', 'receipt'],
    );
    assert.equal(
      JSON.parse(
        (
          await db.rows('SELECT data FROM sim_receipts WHERE version=$1 AND tx=$2', [
            work.version,
            two.proof.tx,
          ])
        )[0].data,
      ).proof.blockHash,
      'old2',
    );
    const retained = await start(db, folder, { seed: three.id });
    const preview = await branchImpact(db, atlas, [three.to.id], db.dialect);
    await applyBranch(db, atlas, [three.to.id], preview.digest, 'purge');
    assert.equal(
      (await db.rows('SELECT 1 FROM events WHERE run=$1 AND id=$2', [atlas, three.id])).length,
      0,
    );
    assert.equal(
      JSON.parse(
        (
          await db.rows('SELECT data FROM sim_receipts WHERE version=$1 AND tx=$2', [
            retained.version,
            three.proof.tx,
          ])
        )[0].data,
      ).proof.blockHash,
      'old3',
    );
    assert.equal((await db.rows('SELECT COUNT(*) AS n FROM events WHERE run=$1', [atlas]))[0].n, 1);
  } finally {
    await api.close();
    await db.close();
  }
});

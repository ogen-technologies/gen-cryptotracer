import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from '../apps/server/db.ts';
import { verifyFlows } from './flow-fixture.ts';
import { createRun, insertNode, insertEvent, getRun } from '../apps/server/store.ts';
import { decodeBitcoin } from '../apps/server/adapters/bitcoin.ts';
import { pairDetail } from '../apps/server/flows.ts';
import { capturePairExport } from '../apps/server/pair-investigation.ts';
import { vertex } from '../packages/core/model.ts';

test('comptabilité des paires et projections, preuves et couverture SQLite', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyFlows(db);
  } finally {
    await db.close();
  }
});
test('Bitcoin attribue les sorties du dossier seulement si le reçu justifie intégralement la source', async () => {
  const db = await database('', ':memory:');
  try {
    const a = vertex('btc', 'alice'),
      b = vertex('btc', 'bob'),
      id = await createRun(db, a, {}, 'UTXO', true);
    await db.atomic(async (q) => {
      await insertNode(q, id, b, 1);
      for (const [tx, senders] of [
        ['1', ['alice', 'alice']],
        ['2', ['alice', 'carol']],
        ['3', ['bob']],
        ['4', ['alice']],
      ] as const) {
        const decoded = decodeBitcoin({
          txid: tx,
          status: { block_height: 1, block_hash: 'x', block_time: 2 },
          vin: senders.map((sender) => ({
            txid: 'prev',
            vout: 0,
            prevout: { scriptpubkey_address: sender, value: 1000 },
          })),
          vout: [
            { scriptpubkey_address: tx === '3' ? 'alice' : 'bob', value: 900 },
            ...(tx === '1' ? [{ scriptpubkey_address: 'bob', value: 100 }] : []),
          ],
        });
        if (tx !== '4')
          await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
            id,
            'btc',
            tx,
            JSON.stringify(decoded),
          ]);
        for (const event of decoded.events) await insertEvent(q, id, event);
      }
    });
    const result = await pairDetail(
      db,
      'sqlite',
      (await getRun(db, id))!,
      { detail: { mode: 'full', groups: {} } },
      a.id,
      b.id,
      0,
      2,
      2,
    );
    assert.equal(result.pair.events, 0);
    assert.equal(result.bitcoin?.shared, 4);
    assert.equal(result.bitcoin?.ambiguous, 2);
    assert.equal(result.bitcoin?.ab, '1000');
    assert.equal(result.bitcoin?.ba, '900');
    const exported: string[] = [];
    await capturePairExport(db, id, { a: a.id, b: b.id }, async part => {
      if ('bitcoin' in part) exported.push(...part.bitcoin.map(p => p.tx));
      if ('summary' in part) assert.equal(part.summary.bitcoin?.shared, 4);
    });
    assert.deepEqual(exported, ['1', '2', '3', '4']);
    assert.deepEqual(
      result.bitcoin?.proofs.map((p) => p.tx),
      ['3', '4'],
    );
    const first = await pairDetail(
      db,
      'sqlite',
      (await getRun(db, id))!,
      { detail: { mode: 'full', groups: {} } },
      a.id,
      b.id,
      0,
      1,
      0,
    );
    const receipt = first.bitcoin!.proofs[0];
    assert.equal(receipt.tx, '1');
    assert.equal(receipt.sourceInputs, 2);
    assert.equal(receipt.legs.filter((l) => l.input).length, 2);
    assert.deepEqual(
      receipt.legs
        .filter((l) => l.included)
        .map((l) => l.amount)
        .sort(),
      ['100', '900'],
    );
  } finally {
    await db.close();
  }
});

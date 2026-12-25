import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { caseReads } from '../apps/server/case-reads.ts';
import { capturePairExport } from '../apps/server/pair-investigation.ts';
import { pairFile } from '../apps/web/src/providers/atlas/pair-export.ts';
import type { PairDetail } from '../packages/core/flows.ts';
import type { Relation } from '../packages/core/model.ts';
import { payment } from './simulation-store.ts';

test('La paire exporte toutes les preuves par lots, en ligne et hors ligne, et rejette un flux incomplet', async t => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const payments = Array.from({length: 345}, (_,i) => payment(i+1, 'A', 'B', BigInt(i+1)));
  const { from, to } = payments[0];
  const id = await createRun(db, from, {}, 'Comparaison', true);
  await db.atomic(async q => {
    await insertNode(q, id, to, 1, from.id);
    for (const p of payments) await insertEvent(q, id, p);
  });

  const base = '/runs/' + id, query = { a: from.id, b: to.id, kind: 'transfer' };
  const expected = payments.map(p => p.id).sort();
  const live: string[] = [];
  let revision = -1;
  await capturePairExport(db, id, query, async part => {
    if ('summary' in part) {
      revision = part.summary.revision;
      assert.equal(part.summary.pair.events, 345);
    }
    if ('proofs' in part) {
      assert.ok(part.proofs.length <= 100);
      live.push(...part.proofs.map(p => p.id));
    }
  });
  assert.deepEqual(live.sort(), expected);
  const read = caseReads(db).get('/flows/pair')!;
  const signal = new AbortController().signal;
  const archive = async <T>(path: string): Promise<T> =>
    read({ params: { id }, query: Object.fromEntries(new URLSearchParams(path.split('?')[1])) });
  const criteria = new URLSearchParams(query);
  const file = await pairFile(base, criteria, signal, () => {}, archive);
  const data = JSON.parse(await file.text()) as PairDetail & { criteria: typeof query };
  assert.equal(data.revision, revision);
  assert.equal(data.criteria.kind, query.kind);
  assert.deepEqual(data.proofs.map((p: Relation) => p.id).sort(), expected);
  const controller = new AbortController();
  await assert.rejects(pairFile(base, criteria, controller.signal, n => {
    if (n >= 100) controller.abort();
  }, archive), { name: 'AbortError' });
  await assert.rejects(pairFile(base, criteria, signal, () => {}, async <T>(path: string) => {
    const page = await archive<PairDetail>(path);
    return { ...page, proofs: [] } as T;
  }), /Export incomplet/);
});

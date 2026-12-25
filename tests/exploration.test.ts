import { verifyModeSwitch } from './mode-switch-fixture.ts';
import test from 'node:test';
import { database } from '../apps/server/db.ts';
import { verifyIncremental } from './collector-coverage-fixture.ts';
test('incremental and full collection agree through quota, pause, recovery and rediscovery', async t => {
  const db = await database('',':memory:');
  t.after(() => db.close());
  t.diagnostic(JSON.stringify(await verifyIncremental(db)));
});
import {
  verifyExploration,
  verifyRefresh,
  verifyPriorities,
  verifyAutomatic,
  verifyReceiptExpansion,
  verifyBusyWallet,
} from './exploration-fixture.ts';
for (const [name, check] of [
  ['refresh advances the confirmed head, reopens known branches and respects paused watches',verifyRefresh],
  ['manual grants, active pagination, multiple seeds, proof paths and backup', verifyExploration],
  [
    'extending a completed transaction revisits all its participants at the selected depth',
    verifyReceiptExpansion,
  ],
  ['on-demand split detection on a busy wallet keeps material funding evidence', verifyBusyWallet],
  ['largest individual transfer, asset rotation and oldest-work turn', verifyPriorities],
  [
    'read-only signals leave the collector independent of explicitly launched reconstructions',
    verifyAutomatic,
  ],
] as const)
  test(name, async (t) => {
    const db = await database('', ':memory:');
    t.after(() => db.close());
    await check(db);
  });

test('les modes réutilisent les anciens travaux sans réécriture et protègent les commandes concurrentes', async t => {
  const db = await database('', ':memory:');
  t.after(() => db.close());
  await verifyModeSwitch(db);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database, type Store } from '../apps/server/db.ts';
import { createRun, insertNode, insertEvent } from '../apps/server/store.ts';
import { decodeBitcoin } from '../apps/server/adapters/bitcoin.ts';
import {
  vertex,
  relation,
  nativeAsset,
  type Relation,
  type Asset,
  type Vertex,
  type Evidence,
  type Chain,
} from '../packages/core/model.ts';
import { eventAmount, type NodeProfile } from '../packages/core/inspection.ts';
import { signature } from '../apps/server/adapters/evm.ts';
import { executablePath } from './browser-support.ts';
import { evidenceFields, tronVote } from '../apps/web/src/inspection/evidence-fields.ts';

const contract = vertex('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'contract', 'Contrat USDT');
const wallets = Array.from({ length: 9 }, (_, i) =>
  vertex('tron', 'T' + 'a'.repeat(30) + i, 'address', 'Adresse ' + (i + 1)),
);
const asset: Asset = { id: 'tron:' + contract.value, symbol: 'USDT', decimals: 6 };
function proof(chain: Chain, tx: string, position: string, time: number): Evidence {
  return {
    chain,
    tx,
    position,
    height: 12345,
    blockHash: 'bloc-' + chain,
    time,
    index: 0,
    source: 'Rejeu local',
    raw: {},
  };
}
function ballot(voices: number | string, position = 'contract/0/vote/1') {
  const p = proof('tron', 'bulletin', position, 1700000000000);
  p.raw = {
    type: 'VoteWitnessContract',
    parameter: {
      value: {
        votes: [
          { vote_address: wallets[2].value, vote_count: 12 },
          { vote_address: wallets[1].value, vote_count: voices },
        ],
      },
    },
  };
  return relation(p, wallets[0], wallets[1], 'operation');
}
test('un vote TRON lit uniquement les voix de la relation dans le bulletin archivé', () => {
  assert.equal(tronVote(ballot(726916))?.voices, '726 916 voix');
  assert.equal(tronVote(ballot('9007199254740993'))?.voices, '9 007 199 254 740 993 voix');
  assert.equal(tronVote(ballot(99, 'contract/0/vote/0'))?.voices, '12 voix');
  assert.equal(tronVote(ballot(99, 'contract/0/vote/7'))?.voices, undefined);
  assert.equal(tronVote(ballot(Number.MAX_SAFE_INTEGER + 1))?.voices, undefined);
  assert.equal(tronVote({ ...ballot(1), kind: 'transfer' }), undefined);
});
async function fixture(db: Store) {
  const run = await createRun(db, contract, {}, 'Relations du contrat', true);
  const ts = 1700000000000,
    hash = '1'.repeat(64),
    tx = vertex('tron', hash, 'transaction');
  const btcTx = vertex('btc', hash, 'transaction'),
    solTx = vertex('sol', 'reception', 'transaction');
  const events: Relation[] = [];
  function add(from: Vertex, to: Vertex, kind: Relation['kind'], a = asset, n = '1') {
    const p = proof('tron', hash, 'log/' + events.length, ts + events.length);
    events.push(relation(p, from, to, kind, a, n));
  }
  add(wallets[0], wallets[1], 'transfer', asset, '9007199254740993123456789');
  add(wallets[0], wallets[1], 'approval');
  add(wallets[2], contract, 'transfer', nativeAsset('tron'), '123');
  add(contract, wallets[3], 'transfer', nativeAsset('tron'), '35');
  add(contract, contract, 'transfer', nativeAsset('tron'));
  add(contract, wallets[4], 'transfer', asset, '3');
  add(wallets[5], wallets[6], 'transfer');
  add(wallets[7], wallets[7], 'transfer');
  add(wallets[8], wallets[0], 'transfer');
  const bridge = relation(proof('tron', hash, 'pont', ts + 100), tx, solTx, 'bridge');
  bridge.counterpart = proof('sol', solTx.value, 'réception', ts + 10000);
  await db.atomic(async (q) => {
    for (const n of [...wallets, tx, btcTx, solTx]) await insertNode(q, run, n, 1, contract.id);
    for (const e of [...events, bridge]) await insertEvent(q, run, e);
    await insertNode(q, run, vertex('btc', 'dest'), 1, btcTx.id);
    await insertEvent(
      q,
      run,
      relation(
        proof('btc', hash, 'vout/0', ts + 200),
        btcTx,
        vertex('btc', 'dest'),
        'transfer',
        nativeAsset('btc'),
        '100',
      ),
    );
  });
  return { run, events, tx, solTx, btcTx, ts };
}
test('fiches de contrat et de transaction : sens exclusifs, participants paginés, montants exacts et preuve du réseau de réception', async () => {
  const db = await database('', ':memory:'),
    api = app(db);
  try {
    const { run, events, tx, solTx, btcTx, ts } = await fixture(db);
    const get = async (path: string, params: Record<string, string>) => {
      const r = await api.inject(
        '/api/v1/runs/' + run + '/' + path + '?' + new URLSearchParams(params),
      );
      assert.equal(r.statusCode, 200, r.body);
      return r.json();
    };
    const operator = {
      ...events[1],
      proof: {
        ...events[1].proof,
        raw: { topics: [signature('ApprovalForAll(address,address,bool)')] },
      },
    };
    assert.equal(eventAmount(operator), 'Autorisation globale accordée');
    assert.equal(eventAmount({ ...operator, amount: '0' }), 'Autorisation globale retirée');
    const p: NodeProfile = await get('profile', { node: contract.id });
    assert.deepEqual(p.directions, { in: 1, out: 2, self: 1, context: 5 });
    assert.equal(p.count, 9);
    assert.deepEqual(
      p.volumes.map((v) => [v.asset.symbol, v.in, v.out]),
      [
        ['TRX', '124', '36'],
        ['USDT', '0', '3'],
      ],
    );
    assert.equal(p.peerCount, 9);
    const remainder = await get('peers', { node: contract.id, offset: '5' });
    assert.equal(remainder.total, 9);
    assert.equal(new Set([...p.counterparties, ...remainder.items].map((x) => x.node.id)).size, 9);
    assert.equal(
      remainder.items
        .concat(p.counterparties)
        .find((x: { node: Vertex }) => x.node.id === wallets[7].id).count,
      1,
    );
    assert.deepEqual(await get('peers', { node: contract.id, offset: '99' }), { items: [], total: 9 });
    for (const [side, total] of Object.entries(p.directions)) {
      const page = await get('events', { node: contract.id, side });
      assert.equal(page.total, total);
    }
    const approvals = await get('events', { node: contract.id, side: 'context', kind: 'approval' });
    assert.deepEqual(
      approvals.items.map((e: Relation) => e.id),
      [events[1].id],
    );
    assert.equal(
      (await get('profile', { node: wallets[1].id })).volumes[0].in,
      '9007199254740993123456789',
    );
    const t: NodeProfile = await get('profile', { node: tx.id });
    assert.equal(t.count, 10);
    assert.equal(t.directions.context, 9);
    assert.equal(t.directions.out, 1);
    assert.equal(t.transaction?.blockHash, 'bloc-tron');
    const b: NodeProfile = await get('profile', { node: btcTx.id });
    assert.equal(b.count, 1);
    assert.equal(b.transaction?.blockHash, 'bloc-btc');
    const s: NodeProfile = await get('profile', { node: solTx.id });
    assert.equal(s.first, ts + 10000);
    assert.equal(s.transaction?.blockHash, 'bloc-sol');
    assert.equal((await get('events', { node: solTx.id, after: String(ts + 5000) })).total, 1);
    assert.equal((await get('nodes', { type: 'contract', chain: 'tron' })).total, 1);
    assert.equal((await get('nodes', { search: '%' })).total, 0);
    const empty = vertex('eth', '0x' + '3'.repeat(64), 'transaction'),
      isolated = await createRun(db, empty, {}, 'Reçu seul', true);
    const received = proof('eth', empty.value, 'tx', ts);
    await db.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
      isolated,
      'eth',
      empty.value,
      JSON.stringify({ proof: received, events: [] }),
    ]);
    const emptyProfile: NodeProfile = (
      await api.inject('/api/v1/runs/' + isolated + '/profile?node=' + encodeURIComponent(empty.id))
    ).json();
    assert.equal(emptyProfile.count, 0);
    assert.deepEqual(emptyProfile.volumes, []);
    assert.equal(emptyProfile.transaction?.source, 'Rejeu local');
    assert.equal(emptyProfile.transaction?.index, 0);
    for (const path of [
      'events?side=in',
      'events?node=a&side=no',
      'nodes?type=wat',
      'nodes?chain=test',
    ])
      assert.equal((await api.inject('/api/v1/runs/' + run + '/' + path)).statusCode, 400);
    assert.equal((await api.inject('/api/v1/runs/' + run + '/profile?node=missing')).statusCode, 404);
  } finally {
    await api.close();
    await db.close();
  }
});
test('transaction Bitcoin, entrées et sorties UTXO, script P2PK et détails de preuve', async () => {
  const db = await database('', ':memory:'),
    api = app(db);
  try {
    const sample = JSON.parse(
      readFileSync(new URL('./fixtures/mainnet.json', import.meta.url), 'utf8'),
    ).btc;
    const decoded = decodeBitcoin(sample, 1),
      tx = vertex('btc', sample.txid, 'transaction'),
      run = await createRun(db, tx, {}, 'Bitcoin', true);
    await db.atomic(async (q) => {
      for (const e of decoded.events) {
        for (const n of [e.from, e.to]) if (n.id !== tx.id) await insertNode(q, run, n, 1, tx.id, e.id);
        await insertEvent(q, run, e);
      }
    });
    const p: NodeProfile = (
      await api.inject('/api/v1/runs/' + run + '/profile?node=' + encodeURIComponent(tx.id))
    ).json();
    assert.equal(p.transaction?.height, 170);
    assert.equal(p.directions.in, 1);
    assert.equal(p.directions.out, 2);
    assert.deepEqual([p.volumes[0].in, p.volumes[0].out], ['5000000000', '5000000000']);
    assert.ok(p.counterparties.every((v) => v.node.type === 'script'));
    assert.ok(
      evidenceFields(decoded.events[0]).some(
        ([key, val]) => key === 'Transaction de la sortie dépensée' && val === sample.vin[0].txid,
      ),
    );
    assert.ok(
      evidenceFields(decoded.events[1]).some(
        ([key, val]) => key === 'Index de la sortie' && val === '0',
      ),
    );
  } finally {
    await api.close();
    await db.close();
  }
});
test(
  'Chromium suit un événement du jeton, retrouve les deux fiches, conserve la note et parcourt les voisins sur mobile',
  { skip: executablePath ? false : 'Chromium absent.', timeout: 60000 },
  async () => {
    const db = await database('', ':memory:'),
      api = app(db);
    let browser;
    try {
      const { run } = await fixture(db);
      const url = await api.listen({ host: '127.0.0.1', port: 0 });
      browser = await chromium.launch({
        executablePath,
        args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
      });
      const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1440, height: 960 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), run);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Inspection', exact: true }).click();
      const sheet = page.getByRole('complementary', { name: 'Fiche du nœud' });
      await sheet.getByRole('heading', { name: 'Contrat USDT' }).waitFor();
      await sheet.getByRole('button', { name: 'Note privée' }).click();
      await sheet.getByLabel('Note privée', { exact: true }).fill('Brouillon de lecture');
      await sheet.getByRole('button', { name: /Activité du jeton 5/ }).click();
      await sheet.getByLabel('Relation', { exact: true }).selectOption('approval');
      const proof = sheet.getByRole('button', { name: /Voir la preuve/ });
      await proof.click();
      const modal = page.getByRole('region', { name: 'Preuve de la relation' });
      await modal.getByText('Délégataire · Adresse · TRX').waitFor();
      await modal.getByRole('button', { name: /Ouvrir la fiche d’origine/ }).click();
      await sheet.getByRole('heading', { name: wallets[0].label }).waitFor();
      await page.getByRole('button', { name: 'Fiche précédente' }).click();
      await modal.waitFor();
      await page.getByRole('button', { name: 'Fiche précédente' }).click();
      await sheet.getByRole('heading', { name: 'Contrat USDT' }).waitFor();
      assert.equal(await sheet.getByLabel('Relation', { exact: true }).inputValue(), 'approval');
      assert.equal(await sheet.getByLabel('Sens', { exact: true }).inputValue(), 'context');
      await sheet.getByRole('button', { name: 'Résumé', exact: true }).click();
      assert.equal(
        await sheet.getByLabel('Note privée', { exact: true }).inputValue(),
        'Brouillon de lecture',
      );
      await page.getByRole('button', { name: 'Fiche suivante' }).click();
      await modal.waitFor();
      await page.getByRole('button', { name: 'Fiche suivante' }).click();
      await sheet.getByRole('heading', { name: wallets[0].label }).waitFor();
      await page.getByRole('button', { name: 'Table des nœuds', exact: true }).click();
      await page.getByLabel('Type de nœud', { exact: true }).selectOption('contract');
      await page.getByLabel('Réseau des nœuds').selectOption('tron');
      const row = page.locator('.node-table tbody tr');
      await row.getByRole('button').click();
      assert.equal(await row.count(), 1);
      await sheet.getByRole('button', { name: 'Voisins', exact: true }).click();
      await sheet.getByRole('button', { name: 'Page suivante' }).click();
      await sheet.getByText('6–9 sur 9').waitFor();
      await sheet.locator('.peer-list button').first().click();
      await page.getByRole('button', { name: 'Fiche précédente' }).click();
      await sheet.getByText('6–9 sur 9').waitFor();
      await page.getByRole('button', { name: 'Fermer le tiroir' }).click();
      await page.getByRole('button', { name: 'Navigateur', exact: true }).click();
      await sheet.getByRole('button', { name: 'Résumé', exact: true }).click();
      await sheet.getByLabel('Note privée', { exact: true }).fill('Brouillon conservé');
      await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
      await page.getByRole('button', { name: 'Inspection', exact: true }).click();
      assert.equal(
        await sheet.getByLabel('Note privée', { exact: true }).inputValue(),
        'Brouillon conservé',
      );
      await sheet.getByRole('button', { name: 'Note privée' }).click();
      const screens = process.env.TRACER_SCREENSHOTS;
      if (screens) {
        mkdirSync(screens, { recursive: true });
        await page.screenshot({ path: join(screens, 'fiche-contrat.png') });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await sheet.getByRole('button', { name: 'Activité', exact: true }).click();
      await sheet.getByLabel('Relation', { exact: true }).selectOption('');
      await sheet.getByLabel('Sens', { exact: true }).selectOption('self');
      await sheet.getByText('Même origine et destination').waitFor();
      await sheet.getByRole('button', { name: 'Ouvrir le journal de ce nœud' }).click();
      await page.locator('.dock-right').waitFor({ state: 'hidden' });
      const journal = page.getByRole('region', { name: 'Journal des relations' });
      await journal.getByRole('button', { name: /Nœud sélectionné.*Vers soi/ }).waitFor();
      await journal.getByRole('button', { name: /Voir la preuve/ }).click();
      await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await api.close();
      await db.close();
    }
  },
);

test(
  'la comparaison TRON distingue votes et montants et retrouve les deux adresses depuis une preuve de groupe',
  { skip: !executablePath, timeout: 45000 },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    t.after(async () => {
      await browser?.close();
      await api.close();
      await db.close();
    });
    const [voter, candidate, payer] = wallets;
    const id = await createRun(db, candidate, {}, 'Votes et paiements', true);
    const vote = ballot(726916);
    const transfer = relation(
      proof('tron', 'paiement', 'contract/0', 1700000000001),
      payer,
      candidate,
      'transfer',
      nativeAsset('tron'),
      '6842848',
    );
    await db.atomic(async (q) => {
      for (const [node, event] of [
        [voter, vote],
        [payer, transfer],
      ] as const) {
        await insertNode(q, id, node, 1, candidate.id, event.id);
        await insertEvent(q, id, event);
      }
    });
    const server = await api.listen({ host: '127.0.0.1', port: 0 });
    browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await page.addInitScript((run) => localStorage.setItem('tracer.dossier', run), id);
    await page.goto(server);
    await page.getByRole('button', { name: 'Navigateur', exact: true }).click();
    await page.getByRole('button', { name: 'Tout regrouper', exact: true }).click();
    await page.getByRole('button', { name: 'Filtres de la carte' }).click();
    await page.getByRole('button', { name: 'Opération de compte', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Comparer deux points' }).click();
    const pair = page.getByRole('region', { name: 'Flux entre deux points' });
    await pair.getByTitle('group:tron:1:address', { exact: true }).click();
    const amounts = pair.getByRole('region', { name: 'Montants transférés' });
    const filter = pair.getByLabel('Événements de la carte');
    await pair.locator('.pair-scope summary').click();
    assert.equal(await filter.inputValue(), 'operation');
    await amounts
      .getByText('Le filtre « Opération de compte » exclut les transferts de cette sélection.')
      .waitFor();
    await amounts.getByRole('button', { name: 'Filtrer la carte sur les transferts' }).click();
    await amounts
      .getByRole('cell', { name: /6,842848 TRX/ })
      .first()
      .waitFor();
    assert.equal(await filter.inputValue(), 'transfer');
    await filter.selectOption('');
    await pair.locator('.pair-scope summary').click();
    await pair.getByRole('tab', { name: 'Activité' }).click();
    await pair.getByRole('button', { name: /Vote TRON.*726\s916 voix/ }).click();
    const detail = page.getByRole('region', { name: 'Preuve de la relation' });
    await detail.getByText('726 916 voix', { exact: true }).waitFor();
    await detail.getByText('Aucun transfert de TRX ou de jeton associé à ce vote.').waitFor();
    await detail.getByRole('button', { name: 'Comparer les deux adresses' }).click();
    await pair
      .getByRole('button', { name: 'Modifier le point A · ' + voter.value, exact: true })
      .waitFor();
    await pair
      .getByRole('button', { name: 'Modifier le point B · ' + candidate.value, exact: true })
      .waitFor();
    await amounts
      .getByText('Aucun transfert entre ces points avec les filtres actuels.')
      .waitFor();
    assert.equal(await pair.locator('.flow-stats b').first().textContent(), '1');
    assert.equal(await amounts.getByRole('table').count(), 0);
    await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
    await page.getByRole('button', { name: 'Filtres de la carte' }).click();
    assert.equal(
      await page
        .getByRole('button', { name: 'Opération de compte', exact: true })
        .getAttribute('aria-pressed'),
      'false',
    );
  },
);

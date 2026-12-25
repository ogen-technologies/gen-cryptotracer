import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { executablePath } from './browser-support.ts';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { createRun, insertNode, control } from '../apps/server/store.ts';
import { nativeAsset, vertex } from '../packages/core/model.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { writeAccountSnapshot } from '../apps/server/profile-snapshots.ts';
import { claimAccount, collectAccount } from '../apps/server/profile-worker.ts';
import { capacities } from '../apps/server/jobs.ts';
import { tron } from '../apps/server/adapters/tron.ts';
import { tronAccount } from '../apps/server/adapters/tron-account.ts';
import { baseCheck } from '../packages/core/input.ts';

test(
  'dans le panneau mobile, les avoirs enregistrés précèdent les lectures explicitement demandées',
  {
    skip: !executablePath && 'Chromium absent',
    timeout: 35_000,
  },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
    });
    const root = vertex('eth', '0x' + '1'.repeat(40)),
      other = vertex('eth', '0x' + '2'.repeat(40), 'address', 'Deuxième adresse');
    const id = await createRun(db, root);
    await insertNode(db, id, other, 1, root.id);
    const kraken = vertex('tron', 'TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76');
    await insertNode(db, id, kraken, 1, root.id);
    const wallet = vertex('tron', baseCheck.encode(Uint8Array.from([65, ...Array(20).fill(83)])));
    await insertNode(db, id, wallet, 1, root.id);
    const quick = Array.from({ length: 10 }, (_, i) =>
      vertex('eth', '0x' + (i + 30).toString(16).padStart(40, '0'), 'address', 'Sélection ' + (i + 1)));
    for (const n of quick) await insertNode(db, id, n, 1, root.id);
    await control(db, id, 'pause');
    // The sources below are synthetic. Age the reads to exercise the real request route.
    const c = { label: 'Réponse de test', source: 'index.test', state: 'covered' as const };
    await db.atomic(async (q) => {
      for (const [node, title] of [
        [root, 'Étiquette de la racine'],
        [other, 'Nom de la seconde adresse'],
      ] as const) {
        const info = new AccountReading();
        info.snapshot.accountType = node.id === root.id ? 'contract' : 'address';
        info.snapshot.coverage.push(c);
        info.snapshot.observedAt -= 2 * 86_400_000;
        info.fact(c, 'Étiquette publique Blockscout', title, true);
        await writeAccountSnapshot(q, id, node.id, 'identity', info);
      }
      const held = new AccountReading();
      held.snapshot.observedAt -= 3600_000;
      held.snapshot.coverage.push(c);
      held.holding(c, nativeAsset('eth'), '1000000000000000000', 'native', 'ETH');
      held.holding(
        c,
        { id: 'eth:0x' + 'a'.repeat(40), symbol: 'EX', decimals: 4 },
        '90071992547409930001',
        'token',
        'ERC-20',
        'Jeton vérifiable',
      );
      await writeAccountSnapshot(q, id, root.id, 'assets', held);
      const missing = new AccountReading();
      missing.snapshot.coverage.push({ ...c, state: 'unavailable' });
      await writeAccountSnapshot(q, id, other.id, 'assets', missing);
      for (const [i, n] of quick.entries()) {
        const sample = new AccountReading();
        sample.snapshot.coverage.push(c);
        sample.holding(c, nativeAsset('eth'), String(BigInt(i + 1) * 10n ** 18n), 'native', 'ETH');
        await writeAccountSnapshot(q, id, n.id, 'assets', sample);
      }
      const oldTron = new AccountReading();
      oldTron.snapshot.coverage.push({ label: 'Compte TRON confirmé', source: 'node.test', state: 'covered' });
      await writeAccountSnapshot(q, id, kraken.id, 'identity', oldTron);
      await q.rows("INSERT INTO profile_snapshots(run,node,part,observed,data) VALUES($1,$2,'identity',$3,$4)",
        [id, wallet.id, oldTron.snapshot.observedAt, JSON.stringify({ ...oldTron.snapshot, nameLookupVersion: 1 })]);
    });
    const url = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 390, height: 844 } });
    await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
    const requests: { node: string; part: string }[] = [],
      errors: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/profile')) requests.push(r.postDataJSON());
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Inspection', exact: true }).click();
    const sheet = page.getByRole('complementary', { name: 'Fiche du nœud' });
    await sheet.getByRole('heading', { name: 'Étiquette de la racine' }).waitFor();
    assert.match(await sheet.locator('.profile-id-title small').innerText(), /Contrat/);
    assert.ok(requests.some((r) => r.part === 'identity'));
    assert.ok(!requests.some((r) => r.part === 'assets'));
    const preview = sheet.locator('.holdings-preview');
    await preview.getByText('9007199254740993,0001 EX', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Agrandir la fiche' }).click();
    assert.equal(await page.locator('.atlas-workspace').getAttribute('data-sheet-expanded'), 'true');
    await page.getByRole('button', { name: 'Réduire la fiche' }).click();
    await preview.getByRole('button', { name: /Voir tout/ }).click();
    await sheet.getByText('9007199254740993,0001 EX', { exact: true }).waitFor();
    await sheet.getByLabel('Rechercher un actif').fill('vérifiable');
    await sheet.getByText('Jeton vérifiable', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.holding-list li').length === 1);
    assert.ok(!requests.some(r => r.part === 'assets'));
    await sheet.getByRole('button', { name: 'Actualiser', exact: true }).click();
    await sheet.getByText('En attente du collecteur…').waitFor();
    assert.equal(requests.filter(r => r.part === 'assets' && r.node === root.id).length, 1);
    assert.ok(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const locator = page.getByRole('combobox', { name: 'Localiser une adresse dans la carte' });
    await locator.fill(other.value);
    await page.getByRole('option', { name: /Deuxième adresse/ }).click();
    await sheet.getByRole('heading', { name: 'Nom de la seconde adresse' }).waitFor();
    assert.equal(await sheet.getByText('Jeton vérifiable', { exact: true }).count(), 0);
    await sheet.getByRole('button', { name: 'Actifs', exact: true }).click();
    await sheet.getByText(/Le solde de cette adresse reste inconnu/).waitFor();
    await locator.fill('Kraken');
    await page.getByRole('option', {name: /Kraken: Hot Wallet/}).click();
    await sheet.getByRole('heading', {name: 'Kraken: Hot Wallet'}).waitFor();
    const citation = sheet.getByRole('link', {name:'TRONSCAN',exact:true});
    assert.ok((await citation.getAttribute('href'))?.includes(kraken.value));
    assert.equal(await sheet.locator('.account-identity .profile-empty').count(), 0);
    // A cached on-chain reading without a TRONSCAN check is upgraded on selection,
    // even while the exploration is paused. The open sheet updates in place.
    await locator.fill(wallet.value);
    await page.getByRole('listbox').getByRole('option').first().click();
    await sheet.locator('.account-identity').getByText('En attente du collecteur…').waitFor();
    const ticket = await claimAccount(db, { ...capacities(0), tron: 1 });
    assert.equal(ticket?.node.id, wallet.id);
    const inspect = tronAccount('https://node.test', 'https://index.test',
      async () => ({ address: wallet.value, account_name: '4142' }), async () => ({}), async () => 'Atelier Horizon');
    await collectAccount(db, { ...tron(), inspect }, ticket!);
    await sheet.getByRole('heading', { name: 'Atelier Horizon', exact: true }).waitFor();
    assert.ok((await citation.getAttribute('href'))?.includes(wallet.value));
    await sheet.getByText('Identité du compte', { exact: true }).click();
    await sheet.locator('.account-facts').getByText('Nom public TRONSCAN', { exact: true }).waitFor();
    await sheet.locator('.account-facts').getByText('Nom déclaré sur TRON', { exact: true }).waitFor();
    assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(requests.filter(r => r.node === wallet.id && r.part === 'identity').length, 1);
    await control(db, id, 'resume');
    const before = requests.filter(r => r.part === 'assets').length;
    for (const n of quick) {
      await locator.fill(n.value);
      await page.getByRole('option', { name: new RegExp(n.label!) }).click();
    }
    await sheet.getByRole('heading', { name: 'Sélection 10', exact: true }).waitFor();
    await sheet.locator('.holdings-preview').getByText('10 ETH', { exact: true }).waitFor();
    assert.equal(requests.filter(r => r.part === 'assets').length, before);
    let graphReads = 0;
    page.on('request', r => { if (r.url().includes('/graph?')) graphReads++; });
    const surface = await page.locator('.surface').elementHandle();
    for (const section of ['Actifs', 'Activité', 'Voisins', 'Résumé'])
      await sheet.getByRole('button', { name: section, exact: true }).click();
    assert.equal(await surface!.evaluate(el => el === document.querySelector('.surface')), true);
    assert.equal(graphReads, 0);
    assert.deepEqual(errors, []);
  },
);

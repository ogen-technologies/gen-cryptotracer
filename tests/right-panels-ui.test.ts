import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { pauseCapacity } from '../apps/server/storage/capacity.ts';
import { nativeAsset, relation, vertex } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';

async function openProject(t: TestContext, multiple = false) {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const project: string = (await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Enquête' } })).json().id;
  await api.inject({ method: 'POST', url: '/api/v1/projects/' + project + '/folders', payload: { name: 'Analyse' } });
  const wallet = (digit: string, label: string) => vertex('eth', '0x' + digit.repeat(40), 'address', label);
  const a = wallet('1', 'Source'), b = wallet('2', 'Trésorerie');
  const first = await createRun(db, a, { explorationMode: 'manual' }, 'Départ', false, 0, project);
  const second = multiple ? await createRun(db, wallet('3', 'Autre source'), { explorationMode: 'manual' }, 'Arrivée', false, 0, project) : undefined;
  const event = relation({
    chain: 'eth', tx: '0x' + 'a'.repeat(64), position: '0', height: 7, index: 0,
    time: 10000, blockHash: 'block', source: 'fixture', raw: {},
  }, a, b, 'transfer', nativeAsset('eth'), '12000000000000000000');
  await db.atomic(async q => { await insertNode(q, first, b, 1, a.id, event.id); await insertEvent(q, first, event, project); });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(7500);
  await page.addInitScript(id => localStorage.setItem('tracer.project', id), project);
  await page.goto(await api.listen({ host: '127.0.0.1', port: 0 }));
  return { page, api, db, first, second, b, wallet, project };
}

test('Comparer retrouve un relais entre deux points, ouvre ses preuves et respecte les filtres de la carte', {
  skip: !executablePath, timeout: 35000,
}, async t => {
  const { page, db, second, b, wallet, project } = await openProject(t, true);
  const c = wallet('3', 'Autre source');
  const payment = relation({
    chain: 'eth', tx: '0x' + 'c'.repeat(64), position: '0', height: 8, index: 0,
    time: 16000, blockHash: 'next', source: 'fixture', raw: {},
  }, b, c, 'transfer', nativeAsset('eth'), '1200000');
  await db.atomic(async q => {
    await insertNode(q, second!, b, 1, c.id, payment.id);
    await insertEvent(q, second!, payment, project);
  });
  await page.reload();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const pair = page.locator('.pair-sheet');
  const tab = (name: string) => pair.getByRole('tab', { name });
  const search = page.locator('.atlas-locator input');
  await search.fill(wallet('1','Source').value);
  await search.press('Enter');
  await page.getByRole('heading', {name:'Fiche du nœud'}).waitFor();
  await button('Comparer deux points').click();
  await pair.getByRole('textbox', { name: 'Rechercher le point B' }).fill(c.value);
  await pair.locator('.flow-options').getByTitle(c.value).click();
  await pair.getByText('Aucun échange direct dans cette sélection.').waitFor();
  const width = (await pair.boundingBox())!.width;
  await button('Agrandir la fiche').click();
  await page.waitForFunction(w => document.querySelector('.pair-sheet')!.clientWidth > w, width);
  await button('Réduire la fiche').click();
  await button('Rechercher des contreparties communes').click();
  await pair.getByText('A → X → B').waitFor();
  assert.equal(await pair.locator('.pair-proof').count(), 2);
  await pair.locator('.pair-proof').last().click();
  await page.getByRole('heading', { name: 'Preuve de la relation' }).waitFor();
  await button('Fiche précédente').click();
  await pair.getByText('A → X → B').waitFor();
  await pair.locator('.common-pivots button').first().click();
  await pair.getByText('12 ETH', { exact: true }).first().waitFor();
  await button('Fiche précédente').click();
  await pair.getByText('A → X → B').waitFor();
  await button('Permuter A et B').click();
  await tab('Communs').click();
  await pair.getByText('B → X → A').waitFor();
  await pair.locator('.pair-scope summary').click();
  await pair.getByLabel('Événements de la carte').selectOption('call');
  await pair.getByText('Aucune contrepartie commune dans cette sélection.').waitFor();
  await pair.getByLabel('Événements de la carte').selectOption('transfer');
  await pair.getByText('B → X → A').waitFor();
  await pair.locator('.pair-scope summary').click();
  await pair.getByRole('button', { name: 'Localiser', exact: true }).click();
  assert.equal(await pair.getByLabel('Événements de la carte').inputValue(), 'transfer');
  await page.setViewportSize({ width: 320, height: 740 });
  await button('Agrandir la fiche').click();
  assert.equal(await pair.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await tab('Communs').press('Home');
  assert.equal(await tab('Bilan').getAttribute('aria-selected'), 'true');
});

test('Masquer depuis la fiche conserve les deux sources, les voisins et les preuves dans les trois projections', {
  skip: !executablePath, timeout: 40000,
}, async t => {
  const { page, api, db, first, second, b, wallet, project } = await openProject(t, true);
  const c = wallet('3', 'Autre source'), d = wallet('4', 'Relais');
  await db.atomic(async q => {
    for (const [i, node] of [b, d].entries()) {
      const event = relation({
        chain: 'eth', tx: '0x' + (i ? 'd' : 'b').repeat(64), position: '0', height: 8 + i,
        index: 0, time: 11000 + i, blockHash: 'block', source: 'fixture', raw: {},
      }, i ? c : b, i ? d : c, 'transfer', nativeAsset('eth'), '1200000');
      await insertNode(q, second!, node, 1, c.id, event.id);
      await insertEvent(q, second!, event, project);
    }
  });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const inspect = async (value: string) => {
    const search = page.locator('.atlas-locator input');
    await search.fill(value);
    await search.press('Enter');
    await page.locator('.profile-id code').filter({ hasText: value }).waitFor();
  };
  const displayed = async (nodes: number, links: number) => {
    await page.locator('.map-result').filter({ hasText: nodes + ' nœuds · ' + links + ' lien' }).waitFor();
    await page.locator('.map-stage[data-motion="idle"]').waitFor();
  };
  const hide = button('Masquer ce nœud sur la carte'), show = button('Réafficher ce nœud sur la carte');
  const list = button('Nœuds masqués');
  const panel = page.getByRole('region', { name: 'Nœuds masqués' });
  const hiddenTab = page.getByRole('tab', { name: /Masqués/ });
  const graphUrl = '/api/v1/projects/' + project + '/atlas/graph?mode=full';
  const initial = (await api.inject(graphUrl)).json();
  await page.reload();
  await displayed(4, 3);
  await button('Navigateur').click();
  await page.getByRole('tab', { name: 'Groupes' }).press('ArrowRight');
  await panel.getByText('Aucun nœud masqué.').waitFor();
  assert.equal(await hiddenTab.getAttribute('aria-selected'), 'true');
  await hiddenTab.press('Escape');
  assert.ok(await button('Navigateur').evaluate(el => el === document.activeElement));
  await inspect(b.value);
  const layer = page.locator('.branch-layer select');
  await layer.selectOption(second!);
  await hide.press('Enter');
  await displayed(3, 1);
  await page.locator('.node-hidden-note').filter({ hasText: 'Couche Arrivée' }).waitFor();
  assert.equal(await show.getAttribute('aria-pressed'), 'true');
  await button('Voir les masqués').click();
  assert.equal(await panel.locator('li code').innerText(), b.value);
  await button('Fermer le navigateur').click();
  await button('Plan').click();
  await displayed(3, 1);
  await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption('chronology');
  await page.locator('.map-time-key').getByText('Première activité observée').waitFor();
  await displayed(3, 1);
  await button('Flux').click();
  await button('Rejouer cette vue').click();
  await page.getByRole('slider', { name: 'Position dans la relecture' }).press('End');
  await page.locator('.moment-proof').filter({ hasText: '3 / 3 ·' }).waitFor();
  await displayed(3, 1);
  await button('Quitter la relecture').click();
  await button('Flux').click();
  await show.click();
  await displayed(4, 3);
  await layer.selectOption(first);
  await hide.click();
  await page.locator('.node-hidden-note').filter({ hasText: 'Couche Départ' }).waitFor();
  await inspect(d.value);
  await hide.click();
  await displayed(2, 0);
  await page.reload();
  await displayed(2, 0);
  await button('Navigateur').click();
  await hiddenTab.click();
  await panel.locator('li').filter({ hasText: b.value }).getByRole('button', { name: /Ouvrir la fiche/ }).click();
  await show.waitFor();
  await displayed(2, 0);
  await button('Fermer l’inspection').click();
  await button('Fermer le navigateur').click();
  await page.setViewportSize({ width: 320, height: 700 });
  await list.click();
  assert.equal(await panel.locator('li').count(), 2);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.closest('.dock-left') !== null));
  assert.ok(await panel.locator('li code').first().evaluate(el => {
    const b = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
  }));
  await button('Filtrer les nœuds masqués').click();
  assert.ok(await panel.getByRole('searchbox').evaluate(el => el === document.activeElement));
  await panel.getByRole('combobox').selectOption(second!);
  assert.equal(await panel.locator('li code').innerText(), d.value);
  assert.ok(await button('Tout réafficher').isEnabled());
  await button('Réafficher les résultats').click();
  await displayed(3, 1);
  await panel.getByRole('searchbox').fill('absent');
  await panel.getByText('Aucun résultat').waitFor();
  await panel.getByRole('button', { name: 'Effacer les filtres' }).click();
  await panel.getByRole('searchbox').fill(b.value);
  await button('Réafficher · ' + b.value).click();
  await displayed(4, 3);
  assert.equal(await list.count(), 0);
  await panel.getByText('Aucun nœud masqué.').waitFor();
  assert.ok(await panel.evaluate(el => el.contains(document.activeElement)));
  assert.deepEqual((await api.inject(graphUrl)).json(), initial);
  assert.deepEqual(errors, []);
});

test('Tout réafficher efface toutes les couches, même avec une recherche vide de résultats et une liste paginée', {
  skip: !executablePath, timeout: 25000,
}, async t => {
  const { page, first, second, b, project } = await openProject(t, true);
  const key = 'tracer.hidden.v1.' + project;
  const items = Array.from({ length: 45 }, (_, i) => ['eth:tx:hash-' + i, second!]);
  items.unshift([b.id, first]);
  await page.evaluate(({ key, items }) => localStorage.setItem(key, JSON.stringify(items)), { key, items });
  await page.reload();
  await page.getByRole('button', { name: 'Nœuds masqués' }).click();
  const panel = page.getByRole('region', { name: 'Nœuds masqués' });
  assert.equal(await panel.locator('li').count(), 40);
  await panel.getByRole('button', { name: 'Afficher la suite' }).click();
  assert.equal(await panel.locator('li').count(), 46);
  await panel.getByRole('combobox').selectOption(second!);
  await panel.getByRole('searchbox').fill('introuvable');
  await panel.getByText('Aucun résultat').waitFor();
  await panel.getByRole('button', { name: 'Tout réafficher' }).click();
  await panel.getByText('Aucun nœud masqué.').waitFor();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null);
  await page.locator('.map-result').filter({ hasText: '3 nœuds · 1 lien' }).waitFor();
});

test('Le suivi vérifie le stockage du point bloqué et le menu conserve le stockage du projet', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const { page, db, first } = await openProject(t);
  await db.atomic(q => pauseCapacity(q, first));
  const state = async () => {
    const [{ status, blocked }] = await db.rows(
      'SELECT r.status,c.blocked FROM runs r JOIN storage_cases c ON c.run=r.id WHERE r.id=$1', [first],
    );
    return { status, blocked };
  };
  await page.reload();
  const trigger = page.locator('.exploration-trigger');
  await trigger.getByText('Stockage à vérifier').waitFor();
  await trigger.click();
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const [report] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/runs/' + first + '/storage')),
    btn('Gérer le stockage').click(),
  ]);
  assert.equal(report.status(), 200);
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Départ', { exact: true }).waitFor();
  await dialog.getByRole('alert').filter({ hasText: 'Le stockage reste bloqué' }).waitFor();
  assert.deepEqual(await state(), { status: 'paused', blocked: 'capacity' });
  await btn('Vérifier et débloquer').click();
  await dialog.getByText(/Stockage débloqué/).waitFor();
  assert.deepEqual(await state(), { status: 'paused', blocked: '' });
  await dialog.getByRole('button', { name: 'Fermer', exact: true }).click();
  await trigger.getByText('En pause', { exact: true }).waitFor();
  await btn('Outils du projet').click();
  await btn('Stockage du projet').click();
  await page.getByRole('dialog', { name: 'Stockage du projet' }).waitFor();
  assert.equal(await btn('Vérifier et débloquer').count(), 0);
});

test('La fiche reste navigable au minimum du séparateur et sur mobile, y compris après un échec de lecture', {
  skip: !executablePath, timeout: 45000,
}, async t => {
  const { page, b } = await openProject(t);
  const search = page.getByRole('combobox', { name: 'Localiser une adresse dans la carte' });
  await search.fill(b.value);
  await page.getByRole('listbox').getByRole('option').first().click();
  const panel = page.locator('.inspection-panel'), nav = panel.getByRole('navigation', { name: 'Sections de la fiche' });
  const btn = (name: string) => panel.getByRole('button', { name, exact: true });
  await panel.getByRole('heading', { name: b.label! }).waitFor();
  await page.getByRole('separator', { name: 'Redimensionner l’inspection' }).press('Home');
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await nav.getByRole('button', { name: 'Résumé' }).click();
    assert.equal(await panel.evaluate(el => {
      const frame = el.getBoundingClientRect(), body = el.querySelector('.pane-body')!.getBoundingClientRect();
      const head = el.querySelector('h2')!, text = document.createRange();
      text.selectNodeContents(head);
      const title = text.getBoundingClientRect();
      const bounds = head.getBoundingClientRect();
      const sections = el.querySelector('.profile-nav')!.getBoundingClientRect();
      return title.width > 40 && title.right <= bounds.right + 1 && sections.bottom <= body.bottom &&
        [...el.querySelectorAll('.pane-controls button')].every(button => {
          const r = button.getBoundingClientRect();
          return r.left >= frame.left && r.right <= frame.right && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
    }), true, 'titre, onglets et commandes accessibles à ' + width + ' px');
  }
  await nav.getByRole('button', { name: 'Résumé' }).press('End');
  assert.equal(await btn('Voisins').getAttribute('aria-current'), 'page');
  await btn('Voisins').press('ArrowLeft');
  assert.equal(await btn('Activité').getAttribute('aria-current'), 'page');
  const firstFilter = await page.getByLabel('Sens', { exact: true }).boundingBox();
  const body = await panel.locator('.pane-body').boundingBox();
  assert.ok(body && firstFilter && firstFilter.y >= body.y && firstFilter.y + firstFilter.height <= body.y + body.height);

  await page.getByRole('button', { name: 'Organiser', exact: true }).click();
  const placement = page.getByRole('region', { name: 'Outils de placement' });
  assert.equal(await panel.isVisible(), false);
  assert.ok(await placement.locator('.arrangement-body').evaluate(el => el.clientHeight > 160));
  await placement.getByRole('button', { name: 'Nœud inspecté' }).click();
  const moves = placement.getByRole('link', { name: 'Placement' });
  await moves.click();
  assert.equal(await moves.evaluate(el => el.getAttribute('href') === '#' + document.activeElement?.id), true);
  await placement.getByRole('button', { name: 'Réduire les outils de placement' }).click();
  assert.ok((await placement.boundingBox())!.height <= 50);
  await placement.getByRole('button', { name: 'Déployer les outils de placement' }).click();
  await page.setViewportSize({ width: 540, height: 360 });
  const tools = (await placement.boundingBox())!;
  const mapRight = await page.locator('.map-window').evaluate(el => el.getBoundingClientRect().right);
  assert.ok(mapRight <= tools.x + 1);
  await placement.getByRole('button', { name: 'Fermer les outils de placement' }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  assert.equal(await btn('Activité').getAttribute('aria-current'), 'page');

  let unavailable = true;
  await page.route('**/evidence?*', route => unavailable
    ? route.fulfill({ status: 503, json: { error: 'Interruption de test' } }) : route.continue());
  await panel.getByRole('button', { name: /Voir la preuve/ }).first().click();
  await panel.getByRole('alert').getByRole('button', { name: 'Réessayer' }).waitFor();
  unavailable = false;
  await btn('Réessayer').click();
  const proof = panel.getByRole('region', { name: 'Preuve de la relation' });
  for (const label of ['Détails', 'Reçus', 'Actions']) {
    const link = proof.getByRole('link', { name: label, exact: true });
    await link.click();
    assert.equal(await link.evaluate(el => el.getAttribute('href') === '#' + document.activeElement?.id), true);
  }
  await proof.getByRole('button', { name: 'Comparer les deux adresses' }).click();
  const pair = panel.getByRole('region', { name: 'Flux entre deux points' });
  await pair.getByRole('tab', { name: 'Activité' }).click();
  await pair.locator('.flow-proofs button').first().click();
  await btn('Fiche précédente').click();
  await pair.waitFor();
  assert.equal(await pair.getByRole('tab', { name: 'Activité' }).getAttribute('aria-selected'), 'true');
  await pair.getByRole('button', { name: /Modifier le point B/ }).click();
  const input = pair.getByRole('textbox', { name: 'Rechercher le point B' });
  await input.fill('Trésorerie');
  await pair.locator('.flow-options button').filter({ hasText: 'Trésorerie' }).waitFor();
  await input.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await pair.getByRole('button', { name: /Modifier le point B/ }).evaluate(el => el === document.activeElement), true);

  await page.locator('.exploration-trigger').click();
  const exploration = page.getByRole('region', { name: 'Exploration', exact: true });
  await exploration.getByRole('tab', { name: 'Branches' }).click();
  await exploration.getByRole('button', { name: 'Localiser', exact: true }).first().click();
  await btn('Fiche précédente').click();
  await pair.waitFor();
  await btn('Fiche précédente').click();
  await proof.getByRole('button', { name: /Ouvrir la fiche de destination/ }).click();
  await panel.getByRole('button', { name: 'Retour à l’exploration' }).click();
  await exploration.getByRole('button', { name: 'Retour à l’inspection' }).click();
  await pair.waitFor();
  assert.equal(await pair.getByRole('button', { name: /Modifier le point B/ }).getAttribute('title'), b.value);
});

test('Recherche et Journal · une transaction sans nœud correspondant, une relance et un filtre vide', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const { page, b } = await openProject(t);
  const locator = page.locator('.atlas-locator'), search = locator.getByRole('combobox');
  const journal = page.locator('.journal'), lookups: string[] = [];
  let fail = true;
  await page.route('**/events?*', route => {
    lookups.push(new URL(route.request().url()).searchParams.get('search') ?? '');
    return fail ? route.fulfill({ status: 503, json: { error: 'Lecture temporairement indisponible' } }) : route.continue();
  });
  const tx = '0x' + 'a'.repeat(64);
  // Opening the project is asynchronous. The shortcut is registered when the locator mounts.
  await search.waitFor();
  await page.keyboard.press('/');
  assert.equal(await search.evaluate(el => document.activeElement === el), true);
  await search.fill(tx);
  await locator.getByText(/Aucun nœud correspondant/).waitFor();
  assert.deepEqual(lookups, []);
  await search.press('Enter');
  const retry = journal.getByRole('button', { name: 'Réessayer' });
  await retry.waitFor();
  assert.equal(await journal.getByText('Aucun événement pour cette sélection.').count(), 0);
  assert.deepEqual(lookups, [tx]);
  fail = false;
  await retry.click();
  await journal.locator('tbody tr').first().waitFor();
  assert.deepEqual(lookups, [tx, tx]);
  assert.equal(await journal.getByRole('alert').count(), 0);
  for (const width of [320, 390, 840, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await journal.locator('.filter-pill').evaluate(el => {
      const row = el.getBoundingClientRect(), parent = el.closest('.dock')!.getBoundingClientRect();
      return row.left >= parent.left && row.right <= parent.right;
    }));
  }
  await search.fill(b.value);
  await locator.getByRole('option').first().waitFor();
  await search.press('Control+Enter');
  await journal.locator('.filter-pill').filter({ hasText: b.value }).waitFor();
  await journal.locator('tbody tr').first().waitFor();
  assert.equal(lookups.at(-1), b.value);
  await search.fill('preuve-introuvable');
  await locator.getByRole('button', { name: 'Rechercher dans le journal' }).click();
  await journal.getByText(/Aucun événement/).waitFor();
  await journal.getByRole('button', { name: 'Effacer les filtres' }).click();
  await journal.locator('tbody tr').first().waitFor();
  assert.equal(lookups.at(-1), '');
});

test('Coller et valider avant la réponse attend la bonne recherche et abandonne la précédente', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const { page, b } = await openProject(t);
  const search = page.locator('.atlas-locator input');
  const pasteAndSubmit = async (value: string) => search.evaluate((el, text) => {
    const field = el as HTMLInputElement;
    field.focus();
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }, value);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const delayed = '**/nodes?*search=ancienne*';
  await page.route(delayed, async route => { await pending; await route.continue(); });
  const started = page.waitForRequest(delayed);
  await pasteAndSubmit('ancienne');
  await started;
  await search.fill('nouvelle');
  release();
  await page.locator('.atlas-locator').getByText(/Aucun nœud correspondant/).waitFor();
  assert.equal(await page.locator('.journal').isVisible(), false);
  await pasteAndSubmit(b.value);
  await page.locator('.inspection-panel').getByRole('heading', { name: b.label! }).waitFor();
  await pasteAndSubmit('0x' + 'a'.repeat(64));
  await page.locator('.journal tbody tr').first().waitFor();
  assert.equal(await search.inputValue(), '');
});

test('Les outils se relaient sur petit écran sans perdre le brouillon, la fiche ni les contrôles de la carte', {
  skip: !executablePath, timeout: 45000,
}, async t => {
  const { page } = await openProject(t);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const settled = () => page.evaluate(() => new Promise<void>(done => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await btn('Plan').click();
  await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption('chronology');
  await page.locator('.map-time-key').getByText(/Première activité observée/).waitFor();
  await btn('Flux').click();
  await page.locator('.flow-toolbar[aria-busy=false] .flow-launch').waitFor();
  for (const [width, height] of [[375, 812], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await settled();
    const visible = await page.locator('.flow-launch').evaluate(button => {
      const rect = button.getBoundingClientRect();
      const body = button.closest('.flow-body')!.getBoundingClientRect();
      return rect.top >= body.top && rect.bottom <= body.bottom + 1 &&
        button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 2));
    });
    assert.ok(visible, 'Relecture doit tenir dans Flux sans défilement à ' + width + '×' + height);
  }
  await btn('Filtrer par montant').click();
  const minimum = page.getByLabel('Montant minimum');
  await minimum.fill('7.454');
  await btn('Inspection').click();
  const profile = page.locator('.inspection-panel');
  await profile.getByRole('button', { name: 'Activité' }).click();
  await btn('Ouvrir le panneau Flux').click();
  await minimum.waitFor();
  assert.equal(await minimum.inputValue(), '7.454');
  assert.equal(await profile.isVisible(), false);
  await btn('Réduire le panneau Flux').click();
  await profile.waitFor();
  assert.equal(await profile.getByRole('button', { name: 'Activité' }).getAttribute('aria-current'), 'page');
  await btn('Journal').click();
  for (const [width, height] of [[320, 568], [320, 800], [390, 844], [740, 390], [840, 820], [1280, 720], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await settled();
    const result = await page.evaluate(() => {
      const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const area = bounds('.map-window'), foot = bounds('.map-foot'), panel = bounds('.dock-bottom');
      const heading = bounds('.flow-heading');
      const usable = area.width - heading.width >= 260 ? area.height : area.bottom - Math.max(heading.bottom, area.top);
      const visible = [...document.querySelectorAll<HTMLElement>('.map-foot button, .flow-heading')].every(button => {
        if (!button.offsetWidth) return true;
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
          (rect.bottom <= panel.top + 1 || rect.right <= panel.left + 1) && button.contains(hit);
      });
      return { width: area.width, height: area.height, usable, visible, separate: foot.bottom <= panel.top || foot.right <= panel.left,
        heading: heading.bottom <= foot.top, overflow: document.body.scrollWidth > innerWidth };
    });
    const label = width + '×' + height + ' ' + JSON.stringify(result);
    assert.ok(result.width >= 260 && result.height >= 160 && result.usable >= (height < 700 ? 145 : 160), label);
    assert.ok(result.separate && result.heading && result.visible && !result.overflow, label);
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await btn('Détails de la vue').click();
  await page.locator('.map-time-key').waitFor();
  await btn('Détails de la vue').click();
  await btn('Ouvrir le panneau Flux').click();
  await minimum.waitFor();
  assert.equal(await minimum.inputValue(), '7.454');
  await btn('Réduire le panneau Flux').click();
  await page.locator('.dock-bottom .journal').waitFor();
});

test('Sur écran très court, Flux garde le focus visible après un filtre ou une relecture', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const { page } = await openProject(t);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const focused = async (target: string) => {
    const state = await page.locator(target).evaluate(async el => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { focused: el === document.activeElement, visible: el.contains(hit) };
    });
    assert.deepEqual(state, { focused: true, visible: true }, target + ' ' + JSON.stringify(state));
  };
  await page.setViewportSize({ width: 320, height: 568 });
  await btn('Plan').click();
  await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption('chronology');
  await btn('Flux').click();
  await btn('Filtrer par montant').click();
  await page.getByLabel('Montant minimum').fill('7');
  await page.keyboard.press('Escape');
  await focused('.amount-field .scope-trigger');
  await btn('Rejouer cette vue').click();
  await page.locator('.play-scrub').waitFor();
  await focused('.flow-playhead strong');
  await btn('Quitter la relecture').click();
  await focused('.flow-launch');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
});

test('Les commandes de la carte restent cliquables entre les trois panneaux, y compris à 260 px de largeur utile', {
  skip: !executablePath, timeout: 35000,
}, async t => {
  const { page } = await openProject(t);
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const name of ['Orbite', 'Flux', 'Inspection', 'Navigateur', 'Journal']) await btn(name).click();
  const counts = btn('Effectifs des groupes');
  let enabled = false;
  for (const mode of ['orbit', 'relations', 'chronology']) {
    if (mode === 'relations') await btn('Plan').click();
    if (mode !== 'orbit') await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption(mode);
    for (const width of [1024, 980, 912, 881]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const report = await page.evaluate(() => {
        const area = document.querySelector('.map-viewport')!.getBoundingClientRect();
        const hidden = [...document.querySelectorAll<HTMLButtonElement>('.map-foot button')].filter(button => {
          const b = button.getBoundingClientRect();
          return b.left < area.left - 1 || b.right > area.right + 1 ||
            !button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
        });
        const footer = document.querySelector('.map-foot')!.getBoundingClientRect();
        const result = document.querySelector('.map-result')!;
        return { width: area.width, height: footer.height, hidden: hidden.map(b => b.getAttribute('aria-label')),
          truncated: result.scrollWidth > result.clientWidth || result.scrollHeight > result.clientHeight + 1 };
      });
      assert.ok(report.width >= 260);
      assert.ok(report.height <= 74, mode + ' · ' + width + ' · ' + report.height);
      assert.equal(report.truncated, false, mode + ' · ' + width);
      assert.deepEqual(report.hidden, [], mode + ' · ' + width);
    }
    assert.equal(await counts.getAttribute('aria-pressed'), String(enabled));
    await counts.click();
    enabled = !enabled;
    assert.equal(await counts.getAttribute('aria-pressed'), String(enabled));
    await btn('Types de liens').click();
    await page.getByRole('radio', { name: 'Complet', exact: true }).check();
    await page.keyboard.press('Escape');
    assert.ok(await counts.isDisabled());
    await btn('Types de liens').click();
    await page.getByRole('radio', { name: 'Auto', exact: true }).check();
    await page.keyboard.press('Escape');
    assert.equal(await counts.getAttribute('aria-pressed'), String(enabled));
    if (mode === 'orbit') continue;
    await btn('Espacement du plan').click();
    const popup = await page.locator('.plan-spacing').boundingBox();
    assert.ok(popup && popup.width <= 260);
    await page.keyboard.press('Escape');
    await btn('Libellés').click();
    await btn('Libellés').click();
  }
});

test('Les branches, les formulaires et le retour de fiche suivent le point de collecte actif', {
  skip: !executablePath, timeout: 40000,
}, async t => {
  const { page, api, first, second, wallet } = await openProject(t, true);
  const panel = page.getByRole('region', { name: 'Exploration', exact: true });
  const profile = page.waitForRequest(r => new URL(r.url()).pathname.endsWith('/profile'));
  await page.getByRole('button', { name: 'Inspection', exact: true }).click();
  await page.locator('.inspection-panel .profile-nav').waitFor();
  const node = new URL((await profile).url()).searchParams.get('node');
  assert.ok([wallet('1', '').id, wallet('3', '').id].includes(node!));
  await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
  const collect = async (name: string) => {
    await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Détails de collecte · ' + name }).click();
    await panel.getByRole('tab', { name: 'Branches' }).click();
  };
  await collect('Départ');
  const input = panel.getByRole('textbox', { name: 'Ajouter une entrée de collecte' });
  await input.fill('brouillon du premier point');
  await collect('Arrivée');
  assert.equal(await input.inputValue(), '');
  await panel.locator('.cv-row').filter({ hasText: 'Autre source' }).getByRole('button', { name: 'Localiser' }).waitFor();
  const c = wallet('4', 'Nouvelle entrée');
  await input.fill(c.value);
  await panel.getByLabel('Réseau et type').selectOption(c.id);
  const write = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/seeds'));
  await panel.getByRole('button', { name: 'Ajouter seulement' }).click();
  assert.ok((await write).url().endsWith('/runs/' + second + '/seeds'));
  await panel.getByText('Entrée de collecte enregistrée.').waitFor();
  for (const run of [first, second]) {
    const result = await api.inject('/api/v1/runs/' + run + '/seeds');
    assert.equal(result.json<{ id: string }[]>().some(n => n.id === c.id), run === second);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('.workspace-header-slot').evaluate(el => (el as HTMLElement).inert), true);
  await panel.locator('.cv-row').filter({ hasText: 'Autre source' }).getByRole('button', { name: 'Localiser' }).click();
  await page.getByRole('button', { name: 'Retour à l’exploration' }).click();
  assert.equal(await panel.getByRole('tab', { name: 'Branches' }).getAttribute('aria-selected'), 'true');
  await page.getByRole('button', { name: 'Retour à la carte' }).click();
  assert.equal(await page.locator('.dock-right:visible').count(), 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { executablePath } from './browser-support.ts';

test('La démo embarquée reste isolée de la console et des projets', async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const demo = await api.inject('/demo.html');
  assert.equal(demo.statusCode, 200);
  assert.match(String(demo.headers['content-security-policy']), /connect-src 'none'/);
  assert.match(String((await api.inject('/')).headers['content-security-policy']), /script-src 'self';/);
  const metadata = demo.body.match(/id="archive-meta"[^>]*>([^<]+)<\/script>/)?.[1];
  assert.ok(metadata);
  const { manifest } = JSON.parse(Buffer.from(metadata, 'base64').toString('utf8'));
  assert.equal(manifest.run.id, 'atlas-local');
  assert.equal(manifest.project.id, 'atlas-example');
  assert.equal(manifest.kind, 'transmission');
  assert.equal(manifest.run.nodes, 43);
  assert.equal(manifest.run.events, 49);
  assert.deepEqual((await api.inject('/api/v1/projects')).json(), []);
});

test('Le fichier de démonstration ouvre la carte et son inspection sans réseau', {
  skip: !executablePath && 'Chromium absent',
}, async t => {
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, locale: 'en-US' });
  page.setDefaultTimeout(12_000);
  const requests: string[] = [];
  page.on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
  await page.goto(pathToFileURL('dist/web/demo.html').href);
  await page.getByText('Demo project', { exact: true }).waitFor();
  await page.getByText('43 nodes', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Assets', exact: true }).click();
  await page.getByText('0.25 ETH', { exact: true }).waitFor();
  assert.deepEqual(requests, []);
});

test('Premier démarrage mobile, démo au clavier et exemple Bitcoin avec accord avant collecte', {
  skip: !executablePath && 'Chromium absent',
}, async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({
    locale: 'fr-FR', viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(12_000);
  const origin = await api.listen({ host: '127.0.0.1', port: 0 });
  await page.goto(origin);
  await page.getByText('Base active · SQLite').waitFor();
  const link = page.getByRole('link', { name: /Explorer la démo/ });
  await link.focus();
  const [demo] = await Promise.all([page.waitForEvent('popup'), link.press('Enter')]);
  await demo.getByText('Intégrité vérifiée').waitFor({ timeout: 12_000 });
  await demo.getByText('43 nœuds', { exact: true }).waitFor();
  await demo.close();
  assert.deepEqual((await api.inject('/api/v1/projects')).json(), []);

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  for (const viewport of [{ width: 320, height: 510 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    assert.ok(await page.locator('.atlas-welcome').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await button('Créer un projet').click();
  await page.getByLabel('Nom du projet').fill('Test Bitcoin');
  await button('Créer le projet').click();
  await button('Ajouter un nœud principal').click();
  await button('Utiliser l’exemple Bitcoin').click();
  assert.equal(await page.getByLabel('Mode d’exploration').inputValue(), 'manual');
  assert.equal(await page.getByLabel('Profondeur initiale').inputValue(), '1');
  await button('Tracer').click();
  const bitcoin = page.getByRole('button', { name: /Bitcoin.*Transaction/ });
  await bitcoin.waitFor();
  const [project] = (await api.inject('/api/v1/projects')).json();
  assert.equal(project.points, 0);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/primary-nodes')),
    bitcoin.click(),
  ]);
  assert.equal(response.ok(), true);
  const payload = response.request().postDataJSON();
  assert.equal(payload.depth, 1);
  assert.equal(payload.options.explorationMode, 'manual');
  assert.equal((await response.json()).root.chain, 'btc');
  await button('Nœuds principaux').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ajouter un nœud principal' }).click();
  assert.equal(await page.getByLabel('Mode d’exploration').inputValue(), 'auto');
  assert.equal(await page.getByLabel('Identifiant public à tracer').inputValue(), '');
});

test('Le guide extrait du ZIP fonctionne hors ligne en français et en anglais', {
  skip: !executablePath && 'Chromium absent',
}, async t => {
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, locale: 'fr-FR', viewport: { width: 360, height: 740 } });
  await page.goto(pathToFileURL('START.html').href);
  assert.equal(await page.locator('h1:visible').innerText(), 'Explorez votre première carte');
  await page.getByRole('link', { name: /Commencer l’installation/ }).click();
  assert.equal(new URL(page.url()).hash, '#setup');
  assert.equal(await page.getByText('Explorer la démo', { exact: true }).isVisible(), true);
  const commands = page.locator('.command:visible code');
  await page.locator('#system').selectOption('sh');
  assert.deepEqual(await commands.allTextContents(), ['sh ./cryptotracer.sh start', 'sh ./cryptotracer.sh stop']);
  await page.locator('#language').selectOption('en');
  await page.locator('#system').selectOption('win');
  assert.equal(await page.locator('h1:visible').innerText(), 'Explore your first map');
  assert.equal(await page.getByText('Explore the demo', { exact: true }).isVisible(), true);
  assert.deepEqual(await commands.allTextContents(), [
    'docker compose -p gen-cryptotracer build console',
    'docker compose -p gen-cryptotracer up -d --wait --no-build --no-recreate',
    'docker compose -p gen-cryptotracer stop',
  ]);
  assert.equal(await page.locator('.open').getAttribute('href'), 'http://127.0.0.1:18473/');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.images].every(image => image.naturalWidth > 0)));
});

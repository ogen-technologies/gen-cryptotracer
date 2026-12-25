import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { control, createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { executablePath } from './browser-support.ts';
import { payment } from './simulation-store.ts';

test('La console recharge son point d’entrée et conserve uniquement les ressources versionnées', async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const index = await api.inject('/');
  assert.equal(index.headers['cache-control'], 'no-cache');
  const resources = [...index.body.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(match => match[1]);
  assert.ok(resources.some(url => url.startsWith('/assets/renderer-')));
  assert.ok(resources.some(url => url.startsWith('/assets/runtime-')));
  for (const url of resources) {
    const response = await api.inject(url);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'private, max-age=31536000, immutable');
  }
  const projects = await api.inject('/api/v1/projects');
  assert.doesNotMatch(String(projects.headers['cache-control']), /immutable/);
});

test('Une seconde visite réutilise le moteur de rendu et Vue sans transfert', {
  skip: !executablePath && 'Chromium absent',
}, async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR' });
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const visit = async (target: string) => {
    await page.goto(target);
    await page.locator('.welcome-card').waitFor();
    return page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(entry => /\/assets\/(runtime|renderer)-/.test(entry.name))
      .map(entry => ({ url: entry.name, transferred: entry.transferSize, bytes: entry.decodedBodySize }))
      .sort((a, b) => a.url.localeCompare(b.url)));
  };
  const first = await visit(url);
  assert.equal(first.length, 2);
  assert.ok(first.every(asset => asset.bytes > 0 && asset.transferred > 0));
  assert.deepEqual(await visit(url + '/?visit=2'), first.map(asset => ({ ...asset, transferred: 0 })));
});

test('Le logo d’accueil est centré au-dessus du titre sur ordinateur et mobile', {
  skip: !executablePath && 'Chromium absent',
}, async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR' });
  await page.addInitScript(() => localStorage.setItem('tracer.dossier', ''));
  await page.goto(await api.listen({ host: '127.0.0.1', port: 0 }));
  const welcome = page.locator('.welcome-card');
  await welcome.getByRole('heading', { name: 'Atlas des relations' }).waitFor();
  for (const viewport of [{ width: 1529, height: 1349 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const logo = await welcome.getByRole('img', { name: 'CryptoTracer' }).boundingBox();
    const title = await welcome.getByRole('heading').boundingBox();
    assert.ok(logo && title);
    const logoCenter = logo.x + logo.width / 2;
    assert.ok(Math.abs(logoCenter - (title.x + title.width / 2)) <= 1, 'centré sur le titre');
    assert.ok(Math.abs(logoCenter - viewport.width / 2) <= 1, 'centré dans la vue');
    assert.ok(logo.y + logo.height <= title.y, 'placé au-dessus du titre');
  }
});

test(
  'Les actions, la légende Flux et le cadrage restent distincts aux largeurs de l’Atlas',
  {
    skip: !executablePath && 'Chromium absent',
  },
  async (t) => {
    const db = await database('', ':memory:');
    const api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
    });
    const events = [payment(1, 'R', 'A', 500000001n), payment(2, 'R', 'B', 120000000n)];
    const id = await createRun(
      db,
      events[0].from,
      {},
      'Dossier TRON · ' + 'Analyse multichaîne '.repeat(5),
    );
    for (const event of events) {
      await insertNode(db, id, event.to, 1, event.from.id, event.id);
      await insertEvent(db, id, event);
    }
    await control(db, id, 'pause');
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({
        locale: 'fr-FR',
      viewport: { width: 2381, height: 1351 },
      reducedMotion: 'reduce',
    });
    await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://atlas.test') return route.abort();
      if (url.pathname.endsWith('/stream'))
        return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n\n' });
      const response = await api.inject({ method: 'GET', url: url.pathname + url.search });
      await route.fulfill({
        status: response.statusCode,
        contentType: String(response.headers['content-type']),
        body: response.rawPayload,
      });
    });
    await page.goto('http://atlas.test/');
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await btn('Flux').click();
    await page.getByLabel('Mesure des liens').selectOption('volume');
    await btn('Filtres de la carte').click();
    await btn('Arbre de découverte').click();
    await page.keyboard.press('Escape');
    await btn('Navigateur').click();
    await btn('Inspection').click();
    await page.locator('.map-summary').waitFor();
    for (const [width, height] of [
      [2381, 1351],
      [1440, 900],
      [1280, 800],
      [1200, 800],
      [1024, 768],
      [761, 800],
      [760, 800],
      [540, 360],
      [390, 844],
      [320, 740],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      const issues = await page.evaluate(() => {
        const issues: string[] = [];
        const header = document.querySelector<HTMLElement>('.atlas-header')!;
        const elements = [
          ...header.querySelectorAll<HTMLElement>(
            '.case-switcher,.status,.atlas-icon,.atlas-locator,.new-trace,.language-control',
          ),
        ];
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const bounds = header.getBoundingClientRect();
        const overlaps = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        for (const [index, item] of elements.entries()) {
          const rect = item.getBoundingClientRect();
          const name = item.ariaLabel ?? item.className;
          if (
            rect.left < bounds.left - 1 ||
            rect.right > bounds.right + 1 ||
            rect.top < bounds.top - 1 ||
            rect.bottom > bounds.bottom + 1
          )
            issues.push(name + ' hors du bandeau');
          if (
            elements.slice(0, index).some((other) => overlaps(other.getBoundingClientRect(), rect))
          )
            issues.push(name + ' superposé');
          const label = item.querySelector('.utility-label');
          if (!label) continue;
          const visible = label.checkVisibility();
          const expectLabel = innerWidth > 760;
          if (visible !== expectLabel) issues.push(name + ' libellé');
          if (!visible) continue;
          const range = document.createRange();
          range.selectNodeContents(label);
          const text = range.getBoundingClientRect();
          if (
            text.left < rect.left - 1 ||
            text.right > rect.right + 1 ||
            !item.contains(
              document.elementFromPoint(text.left + text.width / 2, text.top + text.height / 2),
            )
          )
            issues.push(name + ' texte hors de sa cible');
        }
        if (box('.atlas-locator input').width < (innerWidth >= 761 ? 150 : 45)) issues.push('Recherche trop étroite');
        if (box('.map-strip').bottom > box('.map-viewport').top + 1)
          issues.push('Commandes sur la carte');
        if (box('.map-summary').height && box('.flow-toolbar').bottom > box('.map-summary').top + 1)
          issues.push('Légende sur le résumé');
        if (!box('.map-summary').height && !document.querySelector('.map-details[aria-expanded=false]'))
          issues.push('Résumé inaccessible');
        const mapHeight = box('.map-viewport').height;
        if (mapHeight < 1 || box('.map-window').height < Math.min(20, mapHeight * 0.2))
          issues.push('Espace de cadrage insuffisant (' + box('.map-window').height + ' / ' + mapHeight + ', pied ' + box('.map-foot').height + ')');
        if (overlaps(box('.map-nav'), box('.map-mini'))) issues.push('Minicarte sur la navigation');
        return issues;
      });
      assert.deepEqual(issues, [], width + ' × ' + height + ' · ' + issues.join(', '));
    }
    await page.setViewportSize({ width: 2381, height: 1351 });
    for (const [action, title] of [
      ['Sources', 'Sources'],
      ['Réglages', 'Limites du dossier'],
      ['Exporter', 'Exporter le dossier'],
      ['Supprimer le dossier ouvert', 'Supprimer ce dossier'],
    ]) {
      if (action !== 'Exporter') await btn('Outils du projet').click();
      await btn(action).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.ok((await dialog.getByRole('heading').first().textContent())?.includes(title), action);
      await page.keyboard.press('Escape');
    }
  },
);

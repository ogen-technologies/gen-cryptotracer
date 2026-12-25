import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { database } from '../apps/server/db.ts';
import { seedExample } from '../apps/server/example.ts';
import { app } from '../apps/server/app.ts';
import { executablePath } from './browser-support.ts';
import { createRun, setStatus } from '../apps/server/store.ts';
import { vertex } from '../packages/core/model.ts';
const screenshots = process.env.TRACER_SCREENSHOTS;
test(
  'Chromium, graphe 3D, preuve, chronologie, note, réglages et nouveau traçage',
  {
    skip: executablePath ? false : 'Installer Chromium avec npx playwright install chromium.',
    timeout: 90000,
  },
  async () => {
    const db = await database('', ':memory:');
    await seedExample(db);
    const api = app(db);
    let browser;
    try {
      const address = await api.listen({ host: '127.0.0.1', port: 0 });
      browser = await chromium.launch({
        executablePath,
        args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
      });
      const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1440, height: 960 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(() => {
        const stats = { programs: 0, uploads: 0, draws: 0 };
        Object.assign(window, { mapStats: stats });
        const proto = WebGL2RenderingContext.prototype;
        const program = proto.createProgram,
          upload = proto.bufferSubData,
          draw = proto.drawArraysInstanced;
        proto.createProgram = function () {
          stats.programs++;
          return program.call(this);
        };
        proto.bufferSubData = function (...args: unknown[]) {
          stats.uploads++;
          return Reflect.apply(upload, this, args);
        };
        proto.drawArraysInstanced = function (...args: Parameters<typeof draw>) {
          stats.draws++;
          return draw.apply(this, args);
        };
      });
      await page.goto(address, { waitUntil: 'domcontentloaded' });
      await page.getByText('43 nœuds', { exact: true }).waitFor();
      await page.locator('.map-stage canvas.overlay').waitFor();
      const map = page.getByRole('region', { name: /^Carte (tridimensionnelle des relations|en plan par relations|chronologique)$/ });
      const stats = () =>
        page.evaluate(() => ({
          ...(window as unknown as { mapStats: { programs: number; uploads: number; draws: number } })
            .mapStats,
        }));
      await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
      const before = await stats();
      await map.getByRole('button', { name: 'Plan', exact: true }).click();
      await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
      const planar = await stats();
      await map.getByRole('button', { name: 'Zoom avant' }).click();
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const zoomed = await stats();
      assert.ok(zoomed.draws > planar.draws);
      assert.equal(zoomed.uploads, planar.uploads);
      assert.equal(zoomed.programs, before.programs);
      await map.getByRole('button', { name: 'Filtres de la carte' }).click();
      await map.getByRole('button', { name: 'Pont', exact: true }).click();
      await map.getByRole('button', { name: 'Liens directs' }).click();
      await map.getByRole('button', { name: 'Liens directs' }).click();
      await map.getByRole('button', { name: 'Tout', exact: true }).click();
      await map.getByRole('button', { name: 'Orbite' }).click();
      const family = map.getByRole('button', { name: 'Arbre de découverte' });
      await family.click();
      assert.equal(await family.getAttribute('aria-pressed'), 'true');
      await map.locator('.map-result').filter({ hasText: '42 liens' }).waitFor();
      await family.click();
      await page.keyboard.press('Escape');
      assert.ok(
        await map
          .getByRole('button', { name: 'Filtres de la carte' })
          .evaluate((el) => document.activeElement === el),
      );
      const original = await map.locator('canvas.surface').elementHandle();
      assert.deepEqual(await map.locator('canvas.overlay').boundingBox(), {
        x: 0,
        y: 0,
        width: 1440,
        height: 960,
      });
      await page.getByRole('button', { name: 'Outils du projet' }).click();
      await page.getByRole('button', { name: 'Sources', exact: true }).click();
      const bnbSources = page.getByRole('dialog').getByRole('region', {name:'BNB Smart Chain'});
      await bnbSources.getByText('Blocs confirmés', {exact:true}).waitFor();
      await bnbSources.getByText('Reçus de transaction', {exact:true}).waitFor();
      await bnbSources.getByText('Historique des adresses', {exact:true}).waitFor();
      await page
        .getByRole('dialog', { name: 'Sources de données' })
        .getByRole('button', { name: 'Fermer' })
        .click();
      assert.ok(await original?.evaluate((el) => el === document.querySelector('canvas.surface')));
      await map.getByRole('button', { name: 'Guide de lecture' }).click();
      await map.getByText('Lire la carte').waitFor();
      await page.keyboard.press('Escape');
      assert.equal((await stats()).programs, before.programs);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => document.fonts.check('14px "Instrument Sans"')), true);
      await page.getByRole('button', { name: 'Zoom avant' }).click();
      await page.getByRole('button', { name: 'Vue globale' }).click();
      if (screenshots) {
        await page.locator('.map-stage[data-motion="idle"]').waitFor();
        mkdirSync(screenshots, { recursive: true });
        await page.screenshot({ path: join(screenshots, 'explorateur.png') });
      }
      await page.getByRole('button', { name: 'Journal', exact: true }).click();
      await page
        .getByRole('button', { name: /Voir la preuve/ })
        .first()
        .click();
      await page.getByRole('heading', { name: 'Preuve de la relation' }).waitFor();
      await page.getByRole('button', { name: 'Suivre la chronologie' }).click();
      await page.getByRole('heading', { name: 'Relations et chronologie' }).waitFor();
      await page.getByRole('button', { name: 'Toutes les relations' }).click();
      await page.getByRole('button', { name: 'Table des nœuds', exact: true }).click();
      const item = page.locator('.node-table tbody tr').nth(1).getByRole('button');
      await item.click();
      await page.getByRole('button', { name: 'Note privée' }).click();
      await page.getByLabel('Note privée', { exact: true }).fill('Vérification locale');
      const savedAnnotation = page.waitForResponse(async (response) =>
        new URL(response.url()).pathname.endsWith('/atlas/annotations') && response.request().method() === 'PUT' && response.ok()
          ? (await response.json()).some((layer: { note: string }) => layer.note === 'Vérification locale')
          : false,
      );
      await page.getByRole('button', { name: 'Enregistrer la note' }).click();
      await savedAnnotation;
      await page.evaluate(
        () =>
          new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      await page.getByText('Note enregistrée.').waitFor();
      assert.equal(
        await page.getByLabel('Note privée', { exact: true }).inputValue(),
        'Vérification locale',
      );
      await page.getByRole('button', { name: 'Créer un projet', exact: true }).click();
      await page.getByLabel('Nom du projet').fill('Reconstitution');
      await page.getByRole('button', { name: 'Créer le projet', exact: true }).click();
      await page.getByRole('button',{name:'Ajouter un nœud principal',exact:true}).click();
      await page.getByRole('button', { name: /Réglages de collecte/ }).click();
      await page.getByLabel('Profondeur', { exact: true }).fill('0');
      await page.getByRole('button', { name: 'Appliquer' }).click();
      await page
        .getByLabel('Identifiant public à tracer')
        .fill('0xfAbA6f8e4a5E8Ab82F62fe7C39859FA577269BE3');
      await page.getByRole('button', { name: 'Tracer', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /ETH Ethereum Adresse EVM/ })
        .click();
      await page.getByRole('button', { name: /^Exploration ·/ }).click();
      await page.getByRole('button', { name: 'Mettre en pause' }).click();
      await page.getByText('En pause', { exact: true }).waitFor();
      await page.reload();
      await page.getByText('En pause', { exact: true }).waitFor();
      await page.getByRole('button', { name: /^Exploration ·/ }).click();
      await page.getByRole('button', { name: 'Reprendre', exact: true }).click();
      await page.getByRole('button', { name: 'Mettre en pause' }).waitFor();
      await page.getByRole('button', { name: 'Retour à la carte', exact: true }).click();
      await page.getByRole('button', { name: 'Exporter', exact: true }).click();
      const exporting = page.getByRole('dialog', { name: 'Exporter le projet' });
      await exporting.getByLabel('Carte entière', { exact: true }).check();
      const download = page.waitForEvent('download');
      await exporting.getByRole('link', { name: /Graphe et preuves/ }).click();
      const json = await download;
      assert.match(json.suggestedFilename(), /\.json$/);
      assert.equal(await json.failure(), null);
      await exporting.getByRole('button', { name: 'Fermer' }).click();
      await page.getByRole('button', { name: 'Outils du projet' }).click();
      await page.getByRole('button', { name: 'Sources', exact: true }).click();
      await page.getByText('Sources de données', { exact: true }).waitFor();
      await page.getByRole('dialog').getByRole('button', { name: 'Fermer' }).click();
      const legacyProject = 'ancien-projet-tron';
      await db.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,$3)', [
        legacyProject, 'Archives TRON', Date.now(),
      ]);
      const empty = await createRun(
        db,
        vertex('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'),
        {},
        'Dossier TRON à revérifier',
        false,
        1,
        legacyProject,
      );
      await setStatus(db, empty, 'complete');
      await page.locator('.atlas-header').getByRole('button', { name: 'Ouvrir un projet', exact: true }).click();
      await page.getByRole('button', { name: /^Archives TRON/ }).click();
      await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
      await page.getByRole('button', { name: 'Détails de collecte · Dossier TRON à revérifier' }).click();
      await page.getByRole('button', { name: 'Revérifier ce dossier' }).click();
      await page.getByRole('button', { name: 'Mettre en pause' }).waitFor();
      await page.getByRole('button', { name: 'Nœuds principaux',exact:true }).click();
      await page.getByRole('button', { name: 'Supprimer Dossier TRON à revérifier' }).click();
      await page.getByRole('button', { name: 'Annuler', exact: true }).click();
      assert.equal((await page.request.get(address + '/api/v1/runs/' + empty)).status(), 200);
      await page.getByRole('button', { name: 'Supprimer Dossier TRON à revérifier' }).click();
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/runs/' + empty + '?background=1', async route => {
        await hold;
        await route.continue();
      });
      const accepted = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().includes(empty));
      void accepted.catch(() => {});
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Supprimer le point d’enquête', exact: true })
        .click();
      try {
        await page.getByRole('heading', { name: 'Nœuds principaux' }).waitFor();
        await page.getByText('Envoi de la demande…', { exact: true }).waitFor();
        await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
        await page
          .locator('.atlas-header')
          .getByRole('button', { name: 'Ouvrir un projet', exact: true })
          .click();
        await page.getByRole('button', { name: /^Atlas de démonstration/ }).click();
        await page.getByText('43 nœuds', { exact: true }).waitFor();
      } finally { release(); }
      assert.equal((await accepted).status(), 202);
      assert.equal((await page.request.get(address + '/api/v1/runs/' + empty)).status(), 404);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByText('43 nœuds', { exact: true }).waitFor();
      const overflow = await page.evaluate(() =>
        Array.from(document.querySelectorAll('body *'))
          .filter(
            (e) =>
              e.getBoundingClientRect().right > innerWidth + 1 &&
              getComputedStyle(e).position !== 'absolute' &&
              !e.closest('.table-wrap,.node-scroll'),
          )
          .map((e) => [e.tagName, e.className, Math.round(e.getBoundingClientRect().width)])
          .slice(0, 20),
      );
      if (screenshots) {
        await page.locator('.map-stage[data-motion="idle"]').waitFor();
        await page.screenshot({ path: join(screenshots, 'mobile.png'), fullPage: true });
      }
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        JSON.stringify(overflow),
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await api.close();
      await db.close();
    }
  },
);

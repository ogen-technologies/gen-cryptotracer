import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, firefox, type Page } from 'playwright';
import { join } from 'node:path';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode, getRun } from '../apps/server/store.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { executablePath } from './browser-support.ts';
import { payment, recursiveFixture } from './simulation-store.ts';
import { fundingFixture } from './funding-fixture.ts';
import { explore } from '../apps/server/scheduler.ts';
import type { Adapters } from '../apps/server/engine.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';

async function completedCalculation(page: Page) {
  try {
    await page.locator('.sim-status').filter({ hasText: 'terminée' }).waitFor();
  } catch (e) {
    throw Error(
      (await page
        .locator('.scenarios')
        .textContent({ timeout: 300 })
        .catch(() => 'Panneau fermé')) +
        ' · ' +
        String(e),
    );
  }
}

test(
  '500 TRX depuis une adresse ou un reçu, variantes, sous-nœuds et preuve sur mobile',
  {
    skip: !executablePath,
    timeout: 55_000,
  },
  async (t) => {
    const db = await database('', ':memory:'),
      server = app(db);
    const { events, seed } = fundingFixture(),
      id = await createRun(db, seed.to);
    await db.atomic(async (q) => {
      for (const e of events) {
        await insertNode(q, id, e.from, 1);
        await insertNode(q, id, e.to, 1);
        await insertEvent(q, id, e);
      }
    });
    const stop = new AbortController(),
      worker = simulate(db, { threads: 2, signal: stop.signal });
    t.after(async () => {
      stop.abort();
      await worker;
      await server.close();
      await db.close();
    });
    const base = await server.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage({
        locale: 'en-US',
        viewport: { width: 1250, height: 840 },
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(7500);
      await page.addInitScript((run) => localStorage.setItem('tracer.dossier', run), id);
      await page.goto(base);
      await page.getByRole('button', { name: 'Scenarios', exact: true }).click();
      assert.equal(
        await page
          .getByRole('button', { name: 'Trace the origin of a payment' })
          .getAttribute('aria-pressed'),
        'true',
      );
      await page.getByRole('button', { name: 'By address and amount' }).click();
      await page.getByLabel('Case address').fill('A');
      await page.getByRole('button', { name: 'Load assets' }).click();
      await page.getByLabel('Target amount').fill('500');
      await page.getByRole('button', { name: 'Find transfers' }).click();
      await page
        .locator('.sim-address .sim-lookup-leg')
        .filter({ hasText: 'Exact amount' })
        .click();
      assert.equal(await page.getByLabel('Amount to trace').inputValue(), '500');
      await page.getByRole('button', { name: 'Start reconstruction' }).click();
      await page.locator('.sim-status[data-state=complete]').waitFor();
      const original = await page.locator('.sim-history select').inputValue();
      const group = page
        .locator('.sim-candidate')
        .filter({ hasText: 'C · 300 TRX' })
        .filter({ hasText: 'D · 200 TRX' });
      await group.locator('.sim-result').click();
      const tree = page.locator('.sim-funding-tree');
      await tree.waitFor();
      const sections = page.getByRole('navigation', { name: 'Scenario sections' });
      await sections.getByRole('link', { name: 'Chronology' }).click();
      assert.equal(await page.locator('.sim-timeline').evaluate(el => (el as HTMLDetailsElement).open), true);
      await sections.getByRole('link', { name: 'Funding' }).click();
      assert.equal(await tree.locator('[data-depth="1"]').count(), 2);
      assert.equal(await tree.locator('[data-depth="2"]').count(), 0);
      await tree.getByRole('button', { name: 'Expand one level' }).click();
      const sources = tree.locator('[data-depth="2"]');
      assert.equal(await sources.count(), 2);
      assert.match((await sources.allTextContents()).join(' '), /180 TRX/);
      if (process.env.TRACER_SCREENSHOTS)
        await tree.screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'scenario-funding.png') });
      await tree.getByRole('button', { name: 'C', exact: true }).click();
      const inspector = page.locator('.inspection-toggle');
      if (await inspector.getAttribute('aria-pressed') === 'true') await inspector.click();
      await inspector.click();
      const passages = page.getByRole('region', { name: 'Movements at this address' });
      await passages.waitFor();
      assert.equal(await passages.locator('.sim-passages li').count(), 3);
      assert.equal(await passages.locator('.passage-count').innerText(), '3 passages');
      const sheet = (await page.locator('.dock-right').boundingBox())!;
      const drawer = (await page.locator('.dock-bottom').boundingBox())!;
      assert.ok(drawer.x + drawer.width <= sheet.x && sheet.y + sheet.height >= drawer.y + drawer.height - 1);
      if (process.env.TRACER_SCREENSHOTS)
        await page.locator('.dock-right').screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'scenario-passages.png') });
      await passages.getByRole('button', { name: 'Evidence', exact: true }).first().click();
      await page.getByText('Evidence archived with simulation').waitFor();
      await page.getByRole('button', { name: 'Previous profile' }).click();
      await passages.waitFor();
      await page.locator('.inspection-toggle').click();
      await group.getByRole('button', { name: /View variants/ }).click();
      await page.getByRole('heading', { name: 'Funding variants' }).waitFor();
      await page.getByRole('button', { name: 'Back to direct funding' }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      if (!(await tree.isVisible()))
        await page.getByRole('button', { name: 'Scenarios', exact: true }).click();
      if (!(await sources.count()))
        await tree.getByRole('button', { name: 'Expand one level' }).click();
      await sources.first().getByRole('button', { name: 'Evidence', exact: true }).click();
      await page.getByText('Evidence archived with simulation').waitFor();
      await page.getByRole('button', { name: /Find what funded (X|Y)$/ }).click();
      await page.getByRole('button', { name: 'Start reconstruction' }).click();
      await page.locator('.sim-status[data-state=complete]').waitFor();
      const fr = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1150, height: 820 } });
      await fr.addInitScript((run) => localStorage.setItem('tracer.dossier', run), id);
      await fr.goto(base);
      await fr.getByRole('button', { name: 'Scénarios', exact: true }).click();
      await fr.getByLabel('Calcul conservé').selectOption(original);
      await fr.getByRole('button', { name: 'Suivre les fonds reçus par B' }).click();
      assert.equal(
        await fr.getByRole('button', { name: 'Suivre un envoi' }).getAttribute('aria-pressed'),
        'true',
      );
      await fr.getByRole('button', { name: 'Lancer la reconstitution' }).click();
      await completedCalculation(fr);
      await fr.getByRole('button', { name: 'Rechercher ce qui a financé A' }).click();
      assert.equal(
        await fr
          .getByRole('button', { name: 'Rechercher l’origine d’une réception' })
          .getAttribute('aria-pressed'),
        'true',
      );
      await fr.close();
    } finally {
      await browser.close();
    }
  },
);

test(
  'réception TRON, collecte ciblée et retour au calcul initial depuis la carte sur mobile',
  { skip: !executablePath, timeout: 40_000 },
  async (t) => {
    const db = await database('', ':memory:'),
      server = app(db);
    const known = payment(1, 'Premier', 'Payeur', 350_000_000),
      more = payment(2, 'Second', 'Payeur', 150_000_000),
      seed = payment(5, 'Payeur', 'Racine', 500_000_000);
    const id = await createRun(db, seed.to, {});
    await db.atomic(async (q) => {
      for (const e of [seed, known]) {
        await insertNode(q, id, e.from, 1, e.to.id, e.id);
        await insertEvent(q, id, e);
      }
    });
    const stop = new AbortController(),
      worker = simulate(db, { threads: 2, signal: stop.signal });
    t.after(async () => {
      stop.abort();
      await worker;
      await server.close();
      await db.close();
    });
    const url = await server.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage({
        locale: 'fr-FR',
        viewport: { width: 1280, height: 820 },
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(7500);
      await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
      await page.goto(url);
      await page.getByRole('button', { name: 'Scénarios', exact: true }).click();
      await page
        .getByRole('button', { name: 'Rechercher l’origine d’une réception', exact: true })
        .click();
      await page.getByLabel('Transfert de référence').waitFor();
      await page.getByLabel('Autoriser une collecte complémentaire').check();
      await page.getByRole('button', { name: 'Lancer la reconstitution' }).click();
      await completedCalculation(page);
      await page.locator('.sim-result').filter({ hasText: '350 TRX' }).first().click();
      await page.locator('.relation-map[data-trace-direction=backward]').waitFor();
      const original = await page.getByLabel('Calcul conservé').inputValue();
      await page.getByRole('button', { name: 'Compléter cette branche et recalculer' }).click();
      await page.getByRole('heading', { name: 'Collecte ciblée', exact: true }).waitFor();
      await page.getByRole('button', { name: /^Exploration ·/ }).click();
      await page.getByText('File et processus', { exact: true }).click();
      await page.getByRole('heading', { name: 'Collectes ciblées de provenance' }).waitFor();
      await page.keyboard.press('Escape');
      const adapter: Adapter = {
        chain: 'tron',
        anchor: async () => {
          throw Error('Ancre déjà enregistrée');
        },
        block: async (height) => ({ height, time: height, hash: 'b' + height }),
        history: async () => ({ ids: [more.proof.tx], next: null }),
        transaction: async (tx) => {
          const e = tx === seed.proof.tx ? seed : more;
          return { proof: e.proof, events: [e] };
        },
      };
      await explore(db, { tron: adapter } as Adapters, { untilIdle: true, pollMs: 5 });
      await page.getByRole('button', { name: 'Ouvrir le calcul enrichi' }).click();
      await completedCalculation(page);
      await page.getByLabel('Financements combinés uniquement').check();
      await page.locator('.sim-result').first().click();
      const amounts = page.locator('.sim-holdings strong');
      await amounts.nth(1).waitFor();
      assert.deepEqual(await amounts.allTextContents(), ['350 TRX', '150 TRX']);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.atlas-workspace[data-compact=true]').waitFor();
      if (!(await page.getByRole('tab', { name: 'Sources possibles' }).isVisible()))
        await page.getByRole('button', { name: 'Scénarios', exact: true }).click();
      await page.getByRole('tab', { name: 'Sources possibles' }).click();
      await page.getByRole('button', { name: 'Vérifier une contribution exacte' }).click();
      await page.getByLabel('Adresse source').fill('Premier');
      await page.getByRole('textbox', { name: /^Montant en/ }).fill('350');
      await page.getByRole('button', { name: 'Vérifier', exact: true }).click();
      await page.locator('.sim-notice').filter({ hasText: '350 TRX' }).waitFor();
      assert.ok(
        await page.locator('.scenarios').evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      );
      await page.getByLabel('Calcul conservé').selectOption(original);
      await page.locator('.sim-result').filter({ hasText: '350 TRX' }).first().click();
      await page.locator('.sim-branch').filter({ hasText: '150 TRX' }).first().waitFor();
    } finally {
      await browser.close();
    }
  },
);

test(
  'Atlas, pause et simulation, projection, preuve archivée et retour à la carte du dossier',
  { skip: !executablePath, timeout: 30000 },
  async (t) => {
    const db = await database('', ':memory:'),
      server = app(db),
      events = recursiveFixture();
    const id = await createRun(db, events[0].from, {});
    await db.atomic(async (q) => {
      for (const [i, e] of events.entries()) {
        await insertNode(q, id, e.from, 1);
        await insertNode(q, id, e.to, i + 1, e.from.id, e.id);
        await insertEvent(q, id, e);
      }
    });
    const stop = new AbortController(),
      service = simulate(db, { threads: 2, signal: stop.signal });
    t.after(async () => {
      stop.abort();
      await service;
      await server.close();
      await db.close();
    });
    const url = await server.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage({
        locale: 'fr-FR',
        viewport: { width: 1280, height: 820 },
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(7500);
      await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
      await page.goto(url);
      await page.getByRole('button', { name: 'Scénarios', exact: true }).click();
      await page.getByRole('button', { name: 'Chercher des pistes' }).click();
      const hint = page.locator('.sim-hints .cv-row').filter({ hasText: '500 TRX' }).first();
      await hint.getByText(/preuves$/).click();
      assert.ok((await hint.locator('details button').count()) >= 3);
      await hint.getByRole('button', { name: 'Choisir cette piste' }).click();
      assert.deepEqual(await db.rows('SELECT id FROM simulations'), []);
      assert.equal(
        (await db.rows('SELECT scenario_used FROM storage_cases WHERE run=$1', [id]))[0]
          .scenario_used,
        0,
      );
      assert.equal(
        await page.getByLabel('Autoriser une collecte complémentaire').isChecked(),
        false,
      );
      await page.getByRole('button', { name: 'Lancer la reconstitution' }).click();
      await completedCalculation(page);
      assert.equal((await getRun(db, id))?.status, 'running');
      await page.getByLabel('Fragmentations uniquement').check();
      await page.locator('.sim-result').filter({ hasText: '3 fractionnements' }).first().waitFor();
      await page.locator('.sim-result').first().click();
      await page.locator('.relation-map[data-scenario=true]').waitFor();
      await page.getByRole('heading', { name: 'Destinations de cette répartition' }).waitFor();
      assert.deepEqual(await page.locator('.sim-holdings strong').allTextContents(), [
        '120 TRX',
        '60 TRX',
        '320 TRX',
      ]);
      await page.getByRole('button', { name: /Niveau 4/ }).click();
      const inputs = page.locator('.sim-level[data-depth="4"] .sim-funding li');
      assert.equal(await inputs.count(), 2);
      assert.match(await inputs.allTextContents().then((v) => v.join(' ')), /180 TRX.*140 TRX/);
      await page.locator('.dock-bottom .pane-body').evaluate((el) => {
        el.scrollTop = 0;
      });
      if (process.env.TRACER_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.TRACER_SCREENSHOTS, 'scenario-fragmentation.png'),
        });
      await page.getByRole('button', { name: 'Carte seule' }).click();
      await page.locator('.scenarios').waitFor({ state: 'hidden' });
      const proofMap = page.locator('.relation-map[data-scenario=true]');
      const overlay = proofMap.locator('canvas.overlay');
      await overlay.evaluate(canvas => {
        const ctx = (canvas as HTMLCanvasElement).getContext('2d')!;
        const clear = ctx.clearRect.bind(ctx), write = ctx.fillText.bind(ctx);
        ctx.clearRect = (...args) => {
          canvas.dataset.amounts = '0';
          clear(...args);
        };
        ctx.fillText = (...args) => {
          if (/^\d.*TRX$/.test(args[0])) canvas.dataset.amounts = String(Number(canvas.dataset.amounts) + 1);
          write(...args);
        };
      });
      const proofLayer = (name: string) => proofMap.getByRole('button', { name, exact: true });
      await proofLayer('Nœuds').click();
      for (const mode of ['Plan', 'Orbite']) {
        await proofLayer(mode).click();
        await proofMap.locator('canvas.overlay[data-amounts]:not([data-amounts="0"])').waitFor();
        await proofLayer('Libellés').click();
        await proofMap.locator('canvas.overlay[data-amounts="0"]').waitFor();
        await proofLayer('Libellés').click();
      }
      await proofLayer('Nœuds').click();
      await page.getByRole('button', { name: 'Ouvrir les résultats' }).click();
      await page.getByRole('heading', { name: 'Bilan du scénario affiché' }).waitFor();
      await page.getByRole('tab', { name: 'Preuves et couverture' }).click();
      await page.getByRole('heading', { name: 'Preuves du calcul' }).waitFor();
      await page.getByRole('tab', { name: 'Bilan et branches' }).click();
      await page.getByRole('button', { name: 'Plan', exact: true }).click();
      await page.getByRole('button', { name: 'Preuve', exact: true }).first().click();
      await page.getByText('Preuve archivée avec la simulation').waitFor();
      assert.ok(await page.locator('a[download][href$="/export/json"]').count());
      await page.getByRole('button', { name: 'Quitter le scénario' }).click();
      await page.locator('.relation-map[data-scenario=false]').waitFor();
      await page.getByRole('button', { name: 'Attribution partielle', exact: true }).click();
      assert.equal(
        await page
          .getByRole('button', { name: 'Attribution partielle', exact: true })
          .getAttribute('aria-pressed'),
        'true',
      );
      await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
      await page.getByText('Vérifier un montant à une adresse', { exact: true }).click();
      const destination = '0x' + 'Ab'.repeat(20);
      await page.getByLabel('Réseau de l’adresse').selectOption('bsc');
      await page.getByLabel('Adresse finale', { exact: true }).fill(destination);
      await page.getByRole('textbox', { name: /^Montant en/ }).fill('0,000001');
      await page.getByRole('button', { name: 'Vérifier', exact: true }).click();
      await page
        .locator('.sim-notice')
        .filter({ hasText: 'bsc:account:' + destination.toLowerCase() })
        .waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.atlas-workspace[data-compact=true]').waitFor();
      if (!(await page.getByRole('tab', { name: 'Preuves et couverture' }).isVisible()))
        await page.getByRole('button', { name: 'Scénarios', exact: true }).click();
      const panel = page.locator('.scenarios');
      await page.getByRole('tab', { name: 'Preuves et couverture' }).click();
      await page.getByRole('heading', { name: 'Preuves du calcul' }).waitFor();
      assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    } finally {
      await browser.close();
    }
  },
);

for (const engine of ['Chromium', 'Firefox'] as const) {
  const binary =
    engine === 'Chromium'
      ? executablePath
      : process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath();
  test(
    engine + ' chooses a known receipt, compares two allocations and reopens a bound witness',
    { skip: !binary || !existsSync(binary), timeout: 45_000 },
    async (t) => {
      const db = await database('', ':memory:'),
        server = app(db);
      const seed = payment(1, 'Origin', 'Mix', 500_000_000);
      seed.proof.tx = 'a'.repeat(64);
      seed.id = ['tron', seed.proof.tx, seed.proof.position, 'transfer'].join('/');
      const id = await createRun(db, seed.from, {});
      await db.atomic(async (q) => {
        for (const e of [
          seed,
          payment(2, 'Mix', 'DestinationA', 200_000_000),
          payment(3, 'Mix', 'DestinationB', 200_000_000),
        ])
          await insertEvent(q, id, e);
        await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
          id,
          seed.proof.chain,
          seed.proof.tx,
          JSON.stringify({ proof: seed.proof, events: [seed] }),
        ]);
      });
      const stop = new AbortController(),
        service = simulate(db, { threads: 1, signal: stop.signal });
      t.after(async () => {
        stop.abort();
        await service;
        await server.close();
        await db.close();
      });
      const url = await server.listen({ host: '127.0.0.1', port: 0 });
      const browser = await (engine === 'Chromium' ? chromium : firefox).launch({
        executablePath: binary,
        ...(engine === 'Chromium'
          ? { args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'] }
          : {}),
      });
      try {
        const page = await browser.newPage({
          locale: 'en-US',
          viewport: { width: 1250, height: 840 },
          reducedMotion: 'reduce',
        });
        page.setDefaultTimeout(7500);
        await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
        await page.goto(url);
        await page.getByRole('button', { name: 'Scenarios', exact: true }).click();
        await page
          .getByRole('button', { name: 'Follow an outgoing transfer', exact: true })
          .click();
        await page.getByText('Start from a known transaction', { exact: true }).click();
        await page.getByLabel('Transaction ID', { exact: true }).fill(seed.proof.tx);
        await page.getByLabel('Transaction network').selectOption('tron');
        await page.getByRole('button', { name: 'Read receipt', exact: true }).click();
        await page.locator('.sim-lookup-leg').click();
        await page.getByLabel('Amount to trace').fill('501');
        assert.equal(
          await page.getByRole('button', { name: 'Start reconstruction' }).isDisabled(),
          true,
        );
        await page.getByLabel('Amount to trace').fill('200');
        await page.getByRole('button', { name: 'Start reconstruction' }).click();
        await page.locator('.sim-status[data-state=complete]').waitFor();
        await page.locator('.sim-result').filter({ hasText: 'DestinationA' }).first().click();
        await page.getByRole('button', { name: 'Pin as hypothesis A' }).click();
        await page.locator('.sim-result').filter({ hasText: 'DestinationB' }).first().click();
        await page.getByRole('heading', { name: 'First difference' }).waitFor();
        await page.getByRole('columnheader', { name: 'Account', exact: true }).waitFor();
        await page.getByText('1 shared movement with the same allocation').waitFor();
        assert.equal(await page.locator('.sim-divergence button').count(), 2);
        if (process.env.TRACER_SCREENSHOTS && engine === 'Chromium')
          await page
            .locator('.dock-bottom')
            .screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'scenario-comparison.png') });
        await page.reload();
        if (!(await page.locator('.scenarios').isVisible()))
          await page.getByRole('button', { name: 'Scenarios', exact: true }).click();
        await page.getByRole('heading', { name: 'First difference' }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        if (!(await page.locator('.scenarios').isVisible()))
          await page.getByRole('button', { name: 'Scenarios', exact: true }).click();
        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await page
          .locator('.sim-range')
          .filter({ hasText: 'DestinationA' })
          .getByRole('button', { name: /Minimum/ })
          .click();
        await page.locator('.sim-holdings').filter({ hasText: 'DestinationB' }).waitFor();
        assert.ok(
          await page.locator('.scenarios').evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
        );
      } finally {
        await browser.close();
      }
    },
  );
}

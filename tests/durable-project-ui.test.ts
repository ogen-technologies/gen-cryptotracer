import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { packageSnapshot } from '../apps/server/archives/container.ts';
import { makeSnapshot } from '../apps/server/archives/snapshot.ts';
import { database } from '../apps/server/db.ts';
import { invalidProjectFacts, removeInvalidFacts } from '../apps/server/project-forks.ts';
import { publishScenarioReceipt } from '../apps/server/simulation/project-evidence.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { nativeAsset, relation, vertex } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';
import { denseProject } from './dense-project-fixture.ts';
import { fundingFixture } from './funding-fixture.ts';

declare global {
  interface Window { atlasReview: { layouts: number } }
}

test(
  'Plan et Orbite gardent leur caméra et leur topologie après la suppression du dernier dossier',
  { skip: !executablePath && 'Chromium absent', timeout: 90000 },
  async (t) => {
    const db = await database('', ':memory:');
    const api = app(db),
      browser = await chromium.launch({ executablePath });
    t.after(async () => {
      await browser.close();
      await api.close();
      await db.close();
    });
    const fixture = await denseProject(db);
    const positionsUrl = '/api/v1/projects/' + fixture.project + '/atlas/positions';
    const selected = 'tron:account:wallet-9';
    for (const [revision, mode] of ['plan', 'orbit'].entries()) {
      const saved = await api.inject({ method: 'PUT', url: positionsUrl, payload: {
        mode, revision, changes: [{ node: selected, position: { x: 8, y: 4, z: 2 } }],
      } });
      assert.equal(saved.statusCode, 200);
    }
    const positions = (await api.inject(positionsUrl)).json();
    const page = await browser.newPage({ locale: 'fr-FR' });
    const origin = await api.listen({ host: '127.0.0.1', port: 0 });
    await page.addInitScript(({ project, selected }) => {
      localStorage.setItem('tracer.project', project);
      localStorage.setItem('tracer.atlas.v1.' + project, JSON.stringify({
        version: 1, selected, detail: { mode: 'compact', groups: { 'group:tron:1:address': 80 } },
      }));
      const counters = window.atlasReview = { layouts: 0 };
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (data, ...args: unknown[]) {
        if (data?.graph && data?.generation) counters.layouts++;
        return Reflect.apply(post, this, [data, ...args]);
      };
    }, { project: fixture.project, selected });
    await page.goto(origin);
    const surface = page.locator('canvas.surface').first();
    await surface.waitFor();
    const layouts = () => page.evaluate(() => window.atlasReview.layouts);
    for (const [index, mode] of ['Plan', 'Orbite'].entries()) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      const measure = page.getByRole('combobox', { name: 'Mesure des liens' });
      const asset = page.getByRole('combobox', { name: 'Actif des flux' });
      let chosenAsset = '';
      if (index === 1) {
        const flow = page.getByRole('button', { name: 'Flux', exact: true });
        if (!(await measure.isVisible())) {
          const reading = page.waitForResponse(r => /\/atlas\/flows(?:\?|$)/.test(r.url()) && r.ok());
          await flow.click();
          const { pairs } = await (await reading).json();
          assert.equal(pairs.reduce((sum: number, pair: { events: number }) => sum + pair.events, 0), 25000);
        }
        await measure.selectOption('volume');
        await asset.locator('option').nth(1).waitFor({ state: 'attached' });
        await asset.selectOption({ index: 1 });
        chosenAsset = await asset.inputValue();
      }
      await page.locator('canvas.overlay').first().hover();
      await page.mouse.wheel(0, -150);
      await page.waitForTimeout(500);
      const canvas = await surface.elementHandle();
      const camera = () =>
        surface.evaluate((el) => {
          const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
          const program = gl.getParameter(gl.CURRENT_PROGRAM);
          return ['center', 'scale', 'rotation'].map((key) => {
            const value = gl.getUniform(program, gl.getUniformLocation(program, key)!);
            return typeof value === 'number' ? value : Array.from(value as Float32Array);
          });
        });
      const before = await camera();
      const beforeLayouts = await layouts();
      const graphReads: string[] = [];
      const observe = (r: { url(): string }) => {
        if (/\/atlas\/(graph|flows)(\?|$)/.test(r.url())) graphReads.push(r.url());
      };
      page.on('request', observe);
      await page.getByRole('button', { name: 'Dossiers d’enquête', exact: true }).click();
      const folder = ['A', 'B'][index];
      const saved = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/folders/') && r.ok());
      await page.getByRole('checkbox', { name: 'Afficher les annotations · ' + folder, exact: true }).uncheck();
      assert.equal((await (await saved).json()).visible, false);
      assert.equal((await api.inject('/api/v1/projects/' + fixture.project)).json().folders.find((f: { name: string }) => f.name === folder).visible, false);
      await page
        .getByRole('button', { name: 'Supprimer le dossier ' + ['A', 'B'][index], exact: true })
        .click();
      await page.getByRole('button', { name: 'Supprimer le dossier', exact: true }).click();
      await page
        .getByRole('button', { name: 'Supprimer le dossier ' + ['A', 'B'][index], exact: true })
        .waitFor({ state: 'detached' });
      await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
      await page.waitForTimeout(1100);
      page.off('request', observe);
      assert.ok(await canvas!.evaluate((el) => el.isConnected));
      assert.deepEqual(await camera(), before);
      assert.deepEqual(graphReads, []);
      assert.equal(await layouts(), beforeLayouts);
      const view = await page.evaluate(id => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!), fixture.project);
      assert.equal(view.detail.groups['group:tron:1:address'], 80);
      assert.equal(view.selected, selected);
      assert.deepEqual((await api.inject(positionsUrl)).json(), positions);
      if (index === 1) {
        assert.equal(await measure.inputValue(), 'volume');
        assert.equal(await asset.inputValue(), chosenAsset);
      }
    }
  },
);

test(
  'La même preuve reste consultable en ligne puis hors ligne après le retrait des dossiers et de la collecte',
  { skip: !executablePath && 'Chromium absent', timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'atlas-folder-browser-'));
    const db = await database('', ':memory:'),
      api = app(db),
      browser = await chromium.launch({ executablePath });
    t.after(async () => {
      await browser.close();
      await api.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const project = (
      await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Preuves' } })
    ).json();
    const base = '/api/v1/projects/' + project.id;
    const a = vertex('tron', 'TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76'),
      b = vertex('tron', 'Receiver');
    const e = relation(
      {
        chain: 'tron',
        height: 2,
        blockHash: 'block2',
        time: 2000,
        index: 0,
        position: '0',
        tx: 'payment',
        source: 'fixture',
        raw: {},
      },
      a,
      b,
      'transfer',
      nativeAsset('tron'),
      '500',
    );
    const primary = await createRun(db, a, {}, 'Source', false, 1, project.id);
    for (const name of ['Recettes', 'Dépenses']) {
      const folder = (
        await api.inject({ method: 'POST', url: base + '/folders', payload: { name } })
      ).json();
      assert.equal(
        (
          await api.inject({
            method: 'PUT',
            url: base + '/folders/' + folder.id + '/nodes/' + encodeURIComponent(a.id),
          })
        ).statusCode,
        204,
      );
    }
    await db.atomic(async (q) => {
      await insertNode(q, primary, b, 1, a.id, e.id);
      await insertEvent(q, primary, e, project.id);
      await insertEvent(q, primary, e, project.id);
    });
    const origin = await api.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ locale: 'fr-FR' });
    await page.addInitScript((id) => localStorage.setItem('tracer.project', id), project.id);
    await page.goto(origin);
    async function inspect(p: typeof page) {
      const search = p.getByRole('combobox', { name: 'Localiser une adresse dans la carte' });
      await search.fill(a.value.slice(0, 12));
      await p.getByRole('listbox').getByRole('option').first().click();
      await p
        .getByLabel('Fiche du nœud', { exact: true })
        .getByRole('heading', { name: 'Kraken: Hot Wallet' })
        .waitFor();
    }
    await inspect(page);
    await page.getByRole('button', { name: 'Dossiers d’enquête', exact: true }).click();
    for (const name of ['Recettes', 'Dépenses']) {
      const row = page.getByRole('button', { name: 'Supprimer le dossier ' + name, exact: true });
      await row.click();
      await page.getByRole('button', { name: 'Supprimer le dossier', exact: true }).click();
      await row.waitFor({ state: 'detached' });
    }
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
    assert.equal((await api.inject(base)).json().primaryNodes[0].status, 'running');
    await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
    await page
      .getByRole('button', { name: 'Retirer le statut principal Source', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Retirer le statut principal', exact: true })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
    await page
      .getByLabel('Fiche du nœud', { exact: true })
      .getByRole('heading', { name: 'Kraken: Hot Wallet' })
      .waitFor();
    assert.equal((await api.inject(base)).json().primaryNodes.length, 0);
    await page.locator('.layer-memberships').filter({ hasText: 'Source' }).waitFor();
    const sqlite = join(dir, 'copy.sqlite'),
      html = join(dir, 'project.html'),
      signal = new AbortController().signal;
    const manifest = await makeSnapshot(
      db,
      project.atlas.id,
      sqlite,
      'transmission',
      false,
      {},
      signal,
      () => {},
      undefined,
      undefined,
      { wholeMap: true },
    );
    await packageSnapshot(sqlite, html, 'dist/web/portable.html', manifest, signal, () => {});
    const offline = await browser.newContext({ locale: 'fr-FR', offline: true });
    const reader = await offline.newPage(),
      outgoing: string[] = [];
    reader.on('request', (r) => {
      if (/^https?:/.test(r.url())) outgoing.push(r.url());
    });
    await reader.goto(pathToFileURL(html).href);
    await inspect(reader);
    await reader.locator('.layer-memberships').filter({ hasText: 'Source' }).waitFor();
    await reader.getByRole('button', { name: 'Flux', exact: true }).click();
    await reader.getByRole('combobox', { name: 'Mesure des liens' }).waitFor();
    assert.deepEqual(outgoing, []);
  },
);

test('Un scénario du dossier rouvre son reçu de bloc après une réorganisation, en ligne et hors ligne',
  { skip: !executablePath && 'Chromium absent', timeout: 60000 }, async (t) => {
    const db = await database('', ':memory:');
    const api = app(db), browser = await chromium.launch({ executablePath });
    const dir = await mkdtemp(join(tmpdir(), 'atlas-frozen-browser-'));
    const stop = new AbortController();
    const worker = simulate(db, { threads: 1, signal: stop.signal });
    t.after(async () => {
      stop.abort();
      await worker;
      await browser.close();
      await api.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const project = (await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Archive' } })).json();
    const base = '/api/v1/projects/' + project.id;
    const folder = (await api.inject({ method: 'POST', url: base + '/folders', payload: { name: 'Analyse' } })).json();
    const { events, seed } = fundingFixture();
    for (const e of events) await db.atomic(q => publishScenarioReceipt(q, project.id, { proof: e.proof, events: [e] }, [e]));
    const analysis = await start(db, folder.id, { seed: seed.id, direction: 'backward' });
    const origin = await api.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ locale: 'en-US' });
    page.setDefaultTimeout(7500);
    await page.addInitScript(id => localStorage.setItem('tracer.project', id), project.id);
    await page.goto(origin);
    async function openCalculation(p: typeof page) {
      await p.getByRole('button', { name: 'Scenarios', exact: true }).click();
      await p.locator('.sim-history select').selectOption(analysis.id);
      await p.locator('.sim-status[data-state=complete]').waitFor();
    }
    await openCalculation(page);
    const stale = await invalidProjectFacts(db, project.atlas.id, ['tron'], async () => ({ hash: 'replacement' }));
    await db.atomic(q => removeInvalidFacts(q, project.atlas.id, stale));
    async function readFrozen(p: typeof page) {
      await p.locator('.sim-candidate').filter({ hasText: 'C · 300 TRX' }).filter({ hasText: 'D · 200 TRX' }).locator('.sim-result').click();
      const tree = p.locator('.sim-funding-tree');
      await tree.getByRole('button', { name: 'Expand one level' }).click();
      await tree.locator('[data-depth="2"]').first().getByRole('button', { name: 'Evidence', exact: true }).click();
      await p.getByText('Evidence archived with simulation', { exact: true }).waitFor();
      const receipt = p.locator('.evidence-content details').filter({ has: p.locator('summary', { hasText: 'TRON' }) }).first();
      await receipt.locator('summary').click();
      await receipt.locator('pre').waitFor();
      return JSON.parse((await receipt.locator('pre').textContent())!).proof;
    }
    const proof = await readFrozen(page);
    assert.ok(events.some(e => e.proof.tx === proof.tx && e.proof.blockHash === proof.blockHash));
    assert.equal((await api.inject(base + '/atlas/receipt?chain=tron&tx=' + proof.tx)).json().available, false);
    const sqlite = join(dir, 'version.sqlite'), html = join(dir, 'version.html');
    const manifest = await makeSnapshot(db, project.atlas.id, sqlite, 'transmission', false, {}, stop.signal, () => {},
      undefined, undefined, { folders: [folder.id] });
    await packageSnapshot(sqlite, html, 'dist/web/portable.html', manifest, stop.signal, () => {});
    const offline = await browser.newContext({ locale: 'en-US', offline: true });
    const reader = await offline.newPage();
    reader.setDefaultTimeout(7500);
    await reader.goto(pathToFileURL(html).href);
    await openCalculation(reader);
    assert.deepEqual(await readFrozen(reader), proof);
    await page.getByRole('button', { name: 'Investigation folders', exact: true }).click();
    await page.getByRole('button', { name: 'Delete folder Analyse', exact: true }).click();
    await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
    await page.getByText('Evidence archived with simulation', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.sim-funding-tree').count(), 0);
  });

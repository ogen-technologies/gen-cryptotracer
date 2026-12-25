import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database, type Conn } from '../apps/server/db.ts';
import { createRun, insertNode, insertEvent, setStatus } from '../apps/server/store.ts';
import { vertex, relation, type Graph } from '../packages/core/model.ts';
import { layoutGraph } from '../apps/web/src/map/layout.ts';
import {
  fitScale,
  planAxes,
  projection,
  project,
  onCurve,
  route,
} from '../apps/web/src/map/geometry.ts';
import { executablePath, screenPoint } from './browser-support.ts';

test(
  'Chromium conserve la scène pendant les révisions, coalesce les lectures lentes, restaure WebGL et sélectionne la preuve en Canvas',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    const server = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    t.after(async () => {
      await browser.close();
      await api.close();
      await db.close();
    });
    const page = await browser.newPage({
        locale: 'fr-FR',
      viewport: { width: 1280, height: 940 },
      reducedMotion: 'reduce',
    });
    const root = vertex('eth', 'root'),
      id = await createRun(db, root, {}, 'Enquête éphémère');
    const add = async (q: Conn, i: number) => {
      const n = vertex('eth', 'peer' + i),
        proof = {
          chain: 'eth' as const,
          tx: 'tx' + i,
          height: i + 1,
          blockHash: 'b',
          time: i + 1,
          index: 0,
          source: 'Fixture',
          position: 'log/0',
          raw: {},
        };
      const e = relation(proof, root, n, 'call');
      await insertNode(q, id, n, 1, root.id, e.id);
      await insertEvent(q, id, e);
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
    };
    await db.atomic((q) => add(q, 0));
    await page.addInitScript((run) => {
      localStorage.setItem('tracer.dossier', run);
      const stats = { points: 0, edges: 0, programs: 0 },
        gl = WebGL2RenderingContext.prototype,
        clear = gl.clear,
        drawEdges = gl.drawArraysInstanced,
        draw = gl.drawArrays,
        program = gl.createProgram;
      Object.assign(window, { sceneStats: stats });
      gl.clear = function (mask) {
        stats.points = stats.edges = 0;
        return clear.call(this, mask);
      };
      gl.drawArraysInstanced = function (mode, first, count, instances) {
        if (mode === this.TRIANGLE_STRIP) stats.edges += instances;
        return drawEdges.call(this, mode, first, count, instances);
      };
      gl.drawArrays = function (mode, first, count) {
        if (mode === this.POINTS) stats.points += count;
        return draw.call(this, mode, first, count);
      };
      gl.createProgram = function () {
        stats.programs++;
        return program.call(this);
      };
    }, id);
    let graphReads = 0,
      pauseRead = false,
      signal!: () => void,
      release!: () => void;
    const waiting = new Promise<void>((r) => (signal = r)),
      gate = new Promise<void>((r) => (release = r));
    await page.route('**/graph?*', async (req) => {
      graphReads++;
      const response = await req.fetch();
      if (pauseRead) {
        pauseRead = false;
        signal();
        await gate;
      }
      await req.fulfill({ response });
    });
    await page.goto(server);
    const map = page.locator('.map-stage');
    await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    const original = await map.locator('.surface').elementHandle();
    const initialReads = graphReads;
    await setStatus(db, id, 'paused');
    await page
      .getByRole('button', { name: 'Exploration · Automatique · En pause', exact: true })
      .waitFor();
    assert.equal(graphReads, initialReads);
    pauseRead = true;
    try {
      await db.atomic((q) => add(q, 1));
      await waiting;
      await db.atomic((q) => add(q, 2));
      await page.getByText('4 nœuds').waitFor();
      assert.equal(graphReads, initialReads + 1);
    } finally {
      release();
    }
    type Stats = { sceneStats: { points: number; edges: number; programs: number } };
    await page.waitForFunction(() => (window as unknown as Stats).sceneStats.points === 4);
    assert.equal(graphReads, initialReads + 2);
    assert.equal(
      await page.evaluate((el) => el === document.querySelector('.surface'), original),
      true,
    );
    assert.equal(await page.evaluate(() => (window as unknown as Stats).sceneStats.programs), 2);
    const tools = page.getByRole('toolbar', { name: 'Affichage de la carte' });
    const nodes = tools.getByRole('button', { name: 'Nœuds' });
    const links = tools.getByRole('button', { name: 'Liens', exact: true });
    const drawing = (points: number, edges: number) => page.waitForFunction(([n, e]) => {
      const stats = (window as unknown as Stats).sceneStats;
      return stats.points === n && stats.edges === e;
    }, [points, edges]);
    for (const mode of ['Orbite', 'Plan']) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      await nodes.click();
      await drawing(0, 3);
      await map.locator('.overlay').press('ArrowRight');
      assert.equal(await page.locator('.inspection-panel').isVisible(), false);
      await links.click();
      await drawing(0, 0);
      await nodes.click();
      await drawing(4, 0);
      await links.click();
      await drawing(4, 3);
    }
    assert.equal(graphReads, initialReads + 2);
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Vue globale' }).click();
    const full = (await api.inject('/api/v1/runs/' + id + '/graph')).json<Graph>();
    const l = layoutGraph(full, root.id),
      box = (await map.boundingBox())!,
      area = await page.locator('.map-window').evaluate((el) => el.getBoundingClientRect().toJSON()),
      axes = planAxes(l, area.width, area.height);
    const v = projection(
      box.width,
      box.height,
      fitScale(l, area.width, area.height, axes.vertical, axes.horizontal),
      { yaw: 0, pitch: 0, dx: 0, dy: 0, zoom: 1 },
      axes.vertical, 0, axes.horizontal,
    );
    v.cx = area.x + area.width / 2;
    v.cy = area.y + area.height / 2;
    const edge = l.links.find((e) => e.data.to === vertex('eth', 'peer0').id)!;
    const point = onCurve(
      route(project(l.nodes[edge.a].point, v), project(l.nodes[edge.b].point, v), edge.lane, false),
      0.68,
    );
    await map.locator('.overlay').hover({ position: point });
    await map
      .locator('.map-hint')
      .filter({ hasText: /Appel.*root.*→.*peer0/ })
      .waitFor();
    await page.evaluate(() => {
      const gl = document.querySelector<HTMLCanvasElement>('.surface')!.getContext('webgl2')!;
      const ext = gl.getExtension('WEBGL_lose_context')!;
      Object.assign(window, { restoreMap: () => ext.restoreContext() });
      ext.loseContext();
    });
    await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
    const pair = page.getByRole('region', { name: 'Flux entre deux points' });
    await links.click();
    await map.locator('.overlay').click({ position: point });
    assert.equal(await pair.isVisible(), false);
    await nodes.click();
    await links.click();
    await map.locator('.overlay').click({ position: point });
    await pair.getByRole('tab', { name: 'Activité' }).click();
    await pair.locator('.flow-proofs button').first().click();
    await page.getByRole('heading', { name: 'Preuve de la relation' }).waitFor();
    await page.getByRole('button', { name: 'Fiche précédente' }).click();
    await pair.getByText('Preuves des événements').waitFor();
    await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
    await nodes.click();
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await page.locator('.flow-legend').waitFor();
    const flowArea = await page
      .locator('.map-window')
      .evaluate((el) => el.getBoundingClientRect().toJSON());
    const flowAxes = planAxes(l, flowArea.width, flowArea.height);
    const flowProjection = {
      ...v,
      scale: fitScale(l, flowArea.width, flowArea.height, flowAxes.vertical, flowAxes.horizontal),
      spread: flowAxes.vertical, horizontal: flowAxes.horizontal,
      cx: flowArea.x + flowArea.width / 2,
      cy: flowArea.y + flowArea.height / 2,
    };
    const flowPoint = onCurve(
      route(
        project(l.nodes[edge.a].point, flowProjection),
        project(l.nodes[edge.b].point, flowProjection),
        edge.lane,
        false,
      ),
      0.68,
    );
    await map.locator('.overlay').click({ position: flowPoint });
    await pair.locator('.flow-stats').waitFor();
    const emptyPoint = async () => {
      const { x, y, width, height } = await page.locator('.map-window').evaluate((el) => el.getBoundingClientRect().toJSON());
      return { x: x + width * 0.08, y: y + height * 0.88 };
    };
    const clearOnBackground = async () => {
      const p = await emptyPoint();
      await page.mouse.move(p.x, p.y);
      await map.locator('.map-hint').waitFor({ state: 'hidden' });
      await page.mouse.click(p.x, p.y);
      await page.locator('.inspection-panel').waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('button', { name: 'Centrer sur le nœud sélectionné' }).isDisabled(), true);
    };
    const overlay = map.locator('.overlay');
    await overlay.press('ArrowRight');
    await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
    const blank = await emptyPoint();
    await page.mouse.move(blank.x, blank.y);
    await page.mouse.down();
    await page.mouse.move(blank.x + 24, blank.y, { steps: 4 });
    await page.mouse.up();
    assert.ok(await page.getByRole('heading', { name: 'Fiche du nœud' }).isVisible());
    await clearOnBackground();
    await map.locator('.overlay').evaluate(el => {
      const ink = (el as HTMLCanvasElement).getContext('2d')!;
      ink.stroke = new Proxy(ink.stroke, {
        apply(stroke, ctx, args) {
          if (ctx.strokeStyle === '#86939e' && ctx.globalAlpha > 0.1 && ctx.globalAlpha < 0.5)
            Object.assign(window, { paintedNeutralLink: true });
          return Reflect.apply(stroke, ctx, args);
        },
      });
    });
    await page.getByRole('button', { name: 'Filtrer le spectre des flux' }).click();
    await page.getByRole('slider', { name: 'Couleur maximale' }).press('Home');
    await page.getByText('Aucun lien dans cette plage.').waitFor();
    await page.waitForFunction(() => Reflect.get(window, 'paintedNeutralLink') === true);
    await page.locator('.map-result').filter({ hasText: /4 nœuds · 3 liens/ }).waitFor();
    await page.getByRole('button', { name: 'Rétablir le spectre' }).click();
    await page.locator('.map-result').filter({ hasText: /4 nœuds · 3 liens/ }).waitFor();
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await page.evaluate(() => (window as unknown as { restoreMap: () => void }).restoreMap());
    await page.locator('.map-stage[data-renderer="webgl2"]').waitFor();
    await page.getByRole('button', { name: 'Orbite', exact: true }).click();
    await page.getByRole('button', { name: 'Vue globale', exact: true }).click();
    const painted = () => page.evaluate(
      () =>
        new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    await painted();
    const a = await screenPoint(map.locator('.surface'), l.nodes[edge.a].orbit);
    const b = await screenPoint(map.locator('.surface'), l.nodes[edge.b].orbit);
    await map
      .locator('.overlay')
      .click({ position: onCurve(route(a, b, edge.lane, false, true), 0.56) });
    await pair.locator('.flow-stats').waitFor();
    await clearOnBackground();
    // Both endpoints and the neutral curve keep their own inspection targets.
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await page.getByRole('button', { name: 'Filtrer le spectre des flux' }).click();
    await page.getByRole('slider', { name: 'Couleur minimale' }).press('End');
    const emptyResult = page.getByText('Aucun lien dans cette plage.');
    await emptyResult.waitFor();
    await painted();
    const surface = map.locator('.surface');
    const peer = l.nodes[l.index.get(vertex('eth', 'peer0').id)!];
    await overlay.click({ position: await screenPoint(surface, peer.orbit) });
    await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
    await emptyResult.waitFor();
    await painted();
    const from = await screenPoint(surface, l.nodes[edge.a].orbit);
    const to = await screenPoint(surface, l.nodes[edge.b].orbit);
    await overlay.click({ position: onCurve(route(from, to, 0, false, true), 0.56) });
    await pair.locator('.flow-stats').waitFor();
    await clearOnBackground();
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    const worker = page.waitForEvent('worker');
    await db.atomic(async (q) => {
      for (let i = 3; i < 162; i++) await add(q, i);
    });
    await worker;
    // Auto keeps the entire live scene accessible, even when some vertices share a marker.
    const total = (n: number) => page.waitForFunction(expected => {
      const grouped = document.querySelector<HTMLButtonElement>('.visual-groups')?.title.split(' nœuds')[0];
      return (window as unknown as Stats).sceneStats.points + Number(grouped?.replace(/\s/g, '') || 0) === expected;
    }, n);
    await total(163);
    let report!: (same: boolean) => void;
    const recovered = new Promise<boolean>((resolve) => {
      report = resolve;
    });
    await page.route(
      '**/flows?*',
      async (req) => {
        await db.atomic((q) => add(q, 162));
        const response = await req.fetch();
        const result = await response.json();
        await req.fulfill({ response });
        report(
          result.topology?.graphRevision === result.revision && result.topology?.nodes.length === 164,
        );
      },
      { times: 1 },
    );
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    assert.ok(await recovered);
    await page.locator('.flow-legend').waitFor();
    assert.equal(await page.locator('.flow-legend.applied').count(), 0);
    await total(164);
    await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + id });
    await page.getByRole('heading', { name: 'Dossiers d’enquête' }).waitFor();
    await page.getByText('Aucun dossier enregistré.').waitFor();
  },
);

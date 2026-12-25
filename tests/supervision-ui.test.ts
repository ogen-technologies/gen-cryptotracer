import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Locator } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertNode, queue, control } from '../apps/server/store.ts';
import { vertex, type Graph } from '../packages/core/model.ts';
import { layoutGraph } from '../apps/web/src/map/layout.ts';
import { executablePath, screenPoint } from './browser-support.ts';

async function verifyWave(wave: Locator) {
  const [early, late] = await wave.evaluate((el) => {
    const animation = el.getAnimations()[0];
    const timing = animation.effect!.getTiming();
    animation.pause();
    const samples = [0.18, 0.85].map((progress) => {
      animation.currentTime = Number(timing.delay) + Number(timing.duration) * (1 + progress);
      const rect = el.getBoundingClientRect();
      return {
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        width: rect.width,
        height: rect.height,
        opacity: Number(getComputedStyle(el).opacity),
      };
    });
    animation.play();
    return samples;
  });
  assert.ok(late.width > early.width + 8, 'Le front de l’onde se propage vers l’extérieur');
  assert.ok(Math.abs(late.width - late.height) < 0.1, 'Le front reste circulaire');
  assert.ok(Math.hypot(late.x - early.x, late.y - early.y) < 0.5, 'Le centre reste ancré au nœud');
  assert.ok(early.opacity > 0.75 && late.opacity < 0.5, 'L’onde visible s’atténue en périphérie');
}

test(
  'La carte et la couverture partagent les nœuds actifs, les repères et la localisation',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
    });
    const server = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const address = (i: number) => vertex('eth', '0x' + i.toString(16).padStart(40, '0'));
    const root = address(1),
      hot = address(490),
      id = await createRun(db, root, {}, 'Suivi de la collecte');
    await db.atomic(async (q) => {
      for (let i = 2; i <= 490; i++) await insertNode(q, id, address(i), 1, root.id);
      await queue(q, id, hot.id, 'history', 1);
    });
    const page = await browser.newPage({
        locale: 'fr-FR',
      viewport: { width: 1400, height: 900 },
      reducedMotion: 'reduce',
    });
    await page.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
      if (!localStorage.getItem('tracer.atlas.v1.' + id))
        localStorage.setItem(
          'tracer.atlas.v1.' + id,
          JSON.stringify({
            version: 1,
            projection: 'plan',
            detail: { mode: 'compact', groups: {} },
            cameras: {},
          }),
        );
    }, id);
    let graphReads = 0,
      layouts = 0;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.endsWith('/graph')) graphReads++;
    });
    await page.exposeFunction('countLayout', () => {
      layouts++;
    });
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = new Proxy(post, {
        apply(target, worker, args) {
          if (args[0]?.graph) void (window as any).countLayout();
          return Reflect.apply(target, worker, args);
        },
      });
    });
    await page.goto(server);
    const stage = page.locator('.map-stage'),
      groupId = 'group:eth:1:address';
    await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    await page.getByRole('button', { name: /^Exploration ·/ }).click();
    const dialog = page.getByRole('region', { name: 'Exploration', exact: true });
    await dialog.getByText('File et processus', { exact: true }).click();
    await dialog.getByText('Aucun nœud en cours d’exploration.').waitFor();
    await dialog.getByRole('button', { name: 'Retour à la carte', exact: true }).click();
    const counts = [graphReads, layouts];
    const start = performance.now();
    await db.rows("UPDATE jobs SET state='leased',token='test',wake=$3 WHERE run=$1 AND node=$2", [
      id,
      hot.id,
      Date.now() + 60000,
    ]);
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>('.signal-live')?.dataset.count === '1',
    );
    t.diagnostic(
      'Délai du signal avec 490 nœuds découverts : ' + Math.round(performance.now() - start) + ' ms',
    );
    assert.deepEqual([graphReads, layouts], counts);
    const wave = stage.locator('.signal-wave');
    assert.equal(await wave.count(), 1);
    assert.equal(await wave.evaluate((el) => el.getAnimations().length), 0);
    const graph = (
      await api.inject({ url: '/api/v1/runs/' + id + '/graph?mode=compact' })
    ).json<Graph>();
    const layout = layoutGraph(graph, root.id);
    const group = layout.nodes[layout.index.get(groupId)!];
    const pos = await screenPoint(stage.locator('.surface'), group.point);
    const anchor = await wave.evaluate((el) => {
      const ring = el.getBoundingClientRect();
      const stage = el.closest('.map-stage')!.getBoundingClientRect();
      return { x: ring.x + ring.width / 2 - stage.x, y: ring.y + ring.height / 2 - stage.y };
    });
    assert.ok(Math.hypot(anchor.x - pos.x, anchor.y - pos.y) < 1);
    const ink = await stage.locator('canvas.signal-marks').evaluate((el, point) => {
      const canvas = el as HTMLCanvasElement;
      const ratio = canvas.width / canvas.getBoundingClientRect().width;
      return Array.from(canvas.getContext('2d')!.getImageData(
        Math.floor(point.x * ratio), Math.floor(point.y * ratio), 1, 1,
      ).data);
    }, pos);
    assert.deepEqual(ink, [204, 255, 72, 255], 'Le centre reste lumineux');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await verifyWave(wave);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await stage.locator('.overlay').click({ position: pos });
    const signals = page.getByRole('region', { name: 'Activité et repères' });
    await signals.getByRole('button', { name: /Tout le dossier/ }).waitFor();
    await signals.locator('.signal-list > button').first().click();
    const sheet = page.getByRole('complementary', { name: 'Fiche du nœud' });
    const heading = page.locator('.inspection-panel .investigation-heading');
    await sheet.getByText(hot.value, { exact: true }).waitFor();
    const priority = heading.getByRole('button', { name: 'Prioriser cette branche' });
    const star = heading.getByRole('button', { name: 'Mettre en évidence' });
    assert.ok((await priority.boundingBox())!.x < (await star.boundingBox())!.x);
    const savedMark = page.waitForResponse(r => r.url().endsWith('/highlights') && r.request().method() === 'PUT', {timeout: 3500});
    await star.click();
    const saved = await savedMark.catch(async e => { throw Error((await heading.innerText()) + ' · ' + (e as Error).message); });
    assert.ok(saved.ok(), await saved.text());
    assert.equal((await saved.json()).mark.id, hot.id);
    await heading.getByRole('button', { name: 'Retirer le repère' }).waitFor({timeout:4000});
    const colors = heading.getByRole('button', { name: 'Choisir la couleur du repère' });
    await colors.click();
    const palette = heading.getByRole('group', {name:'Couleur du repère'});
    assert.equal(await palette.getByRole('button').count(), 16);
    await page.keyboard.press('Escape');
    assert.equal(await colors.evaluate(el => el === document.activeElement), true);
    await colors.click();
    await palette.getByRole('button', {name:'Azur'}).click();
    await palette.waitFor({state:'hidden'});
    assert.equal((await db.rows('SELECT color FROM highlights WHERE run=$1 AND node=$2',[id,hot.id]))[0].color, '#7ba5ff');
    await stage.locator('.signal-marks[data-count="1"]').waitFor();
    await page.getByRole('button', { name: 'Orbite', exact: true }).click();
    await stage.locator('.signal-live[data-count="1"]').waitFor();
    await page.getByRole('button', { name: /^Exploration ·/ }).click();
    assert.equal(
      await dialog.getByRole('tab', { name: 'Suivi' }).getAttribute('aria-selected'),
      'true',
    );
    await dialog.getByRole('button', { name: 'Localiser sur la carte ' + hot.value }).click();
    await sheet.getByText(hot.value, { exact: true }).waitFor();
    await control(db, id, 'pause');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.signal-live')?.hidden);
    assert.equal(await wave.count(), 0);
    await priority.click();
    await heading.getByText('Branche préparée pour la reprise.', { exact: true }).waitFor();
    const withdraw = heading.getByRole('button', {name:'Retirer la priorité de cette branche'});
    assert.equal(await withdraw.getAttribute('aria-pressed'), 'true');
    await withdraw.click();
    await priority.waitFor();
    assert.equal((await db.rows('SELECT status FROM runs WHERE id=$1', [id]))[0].status, 'paused');
    await page.reload();
    await stage.locator('.signal-marks[data-count="1"]').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /^Exploration ·/ }).click();
    await dialog.getByRole('tab', { name: 'Suivi' }).focus();
    await page.keyboard.press('End');
    await dialog.getByRole('heading', { name: /Transactions sans reçu/ }).waitFor();
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(
      await dialog.getByRole('tab', { name: 'Couverture' }).getAttribute('aria-selected'),
      'true',
    );
    await page.close();

    const fallback = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'no-preference' });
    await fallback.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = new Proxy(get, {
        apply(target, canvas, args) {
          return args[0] === 'webgl2' ? null : Reflect.apply(target, canvas, args);
        },
      });
    }, id);
    await control(db, id, 'resume');
    await db.rows("UPDATE jobs SET state='leased',token='test',wake=$3 WHERE run=$1 AND node=$2", [
      id,
      hot.id,
      Date.now() + 60000,
    ]);
    await fallback.goto(server);
    await fallback
      .locator('.map-stage[data-renderer="canvas2d"][data-motion="idle"] .signal-live[data-count="1"]')
      .waitFor();
    await verifyWave(fallback.locator('.signal-wave'));
    await api.inject({method:'PUT', url:'/api/v1/runs/'+id+'/highlights', payload:{node:address(489).id, enabled:true, color:'#ffc857'}});
    // Both bookmarks are collapsed in the same group; its one ring must contain both colors.
    await fallback.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.signal-marks[data-count="1"]');
      if (!canvas) return false;
      const pixels = canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
      let blue = false, amber = false;
      for (let i=0; i<pixels.length; i+=4) if (pixels[i+3] > 160) {
        blue ||= Math.abs(pixels[i]-123)<6 && Math.abs(pixels[i+1]-165)<6 && pixels[i+2]>249;
        amber ||= pixels[i]>249 && Math.abs(pixels[i+1]-200)<6 && Math.abs(pixels[i+2]-87)<6;
        if (blue && amber) return true;
      }
      return false;
    }, undefined, {timeout: 5000});
    await fallback.close();
  },
);

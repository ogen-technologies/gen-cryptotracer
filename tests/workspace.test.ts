import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { nativeAsset, relation, vertex } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';

async function camera(page: Page, origin: 'canvas' | 'viewport' = 'canvas') {
  return page.locator('canvas.surface').evaluate(async (el, origin) => {
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    const get = (name: string) => gl.getUniform(program, gl.getUniformLocation(program, name)!);
    const center = Array.from(get('center')) as number[];
    if (origin === 'viewport') {
      const area = el.closest('.map-stage')!.querySelector('.map-window')!.getBoundingClientRect();
      const canvas = el.getBoundingClientRect();
      center[0] -= area.left - canvas.left + area.width / 2;
      center[1] -= area.top - canvas.top + area.height / 2;
    }
    return {
      scale: get('scale') as number,
      center,
      rotation: Array.from(get('rotation')) as number[],
    };
  }, origin);
}
test('Orbite, Plan par relations et Chronologique dézooment librement, gardent le point visé et retrouvent leur cadrage', {
  skip: !executablePath,
}, async t => {
  const db = await database('', ':memory:'), server = app(db);
  t.after(async () => { await server.close(); await db.close(); });
  const id = await createRun(db, vertex('tron', 'origine'), {}, 'Navigation', true);
  const url = await server.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', hasTouch: true, reducedMotion: 'reduce' });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), id);
  await page.goto(url);
  const ready = page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]');
  await ready.waitFor();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const scale = async () => (await camera(page)).scale;
  const overlay = page.locator('canvas.overlay');
  const viewport = page.locator('.map-window');
  const cdp = await page.context().newCDPSession(page);
  async function wheelOut(x: number, y: number) {
    await page.mouse.move(x, y);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 600);
  }
  async function exerciseZoom() {
    const box = (await viewport.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const initial = await camera(page, 'viewport');
    await wheelOut(x + 75, y - 40);
    const far = await camera(page, 'viewport'), ratio = far.scale / initial.scale;
    assert.ok(ratio > 0 && ratio < 0.01, 'la molette dépasse 1 % de l’échelle initiale');
    assert.ok(Math.abs(far.center[0] - (75 + (initial.center[0] - 75) * ratio)) < 1);
    assert.ok(Math.abs(far.center[1] - (-40 + (initial.center[1] + 40) * ratio)) < 1);
    await button('Zoom arrière').click();
    await overlay.press('-');
    assert.ok(Math.abs((await scale()) / far.scale - 0.64) < 0.001);
    const touches = (radius: number) => [{ x: x - radius, y, id: 1 }, { x: x + radius, y, id: 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touches(80) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touches(40) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const pinched = await scale();
    assert.ok(Math.abs(pinched / far.scale - 0.32) < 0.001);
    return { initial: initial.scale, pinched };
  }
  const orbit = await exerciseZoom();
  await button('Plan').click();
  const disposition = page.getByRole('combobox', { name: 'Disposition du plan' });
  assert.equal(await disposition.inputValue(), 'relations');
  const plan = await exerciseZoom();
  await page.reload();
  await ready.waitFor();
  assert.equal(await scale(), plan.pinched);
  await disposition.selectOption('chronology');
  await page.locator('.map-time-key').getByText(/Première activité observée|Aucune activité datée/).waitFor();
  await ready.waitFor();
  const chrono = await exerciseZoom();
  await page.reload();
  await page.locator('.map-time-key').getByText(/Première activité observée|Aucune activité datée/).waitFor();
  await ready.waitFor();
  assert.equal(await scale(), chrono.pinched);
  await button('Zoom avant').click();
  assert.ok(Math.abs((await scale()) / chrono.pinched - 1.25) < 0.001);
  await button('Vue globale').click();
  assert.equal(await scale(), chrono.initial);
  await disposition.selectOption('relations');
  assert.equal(await scale(), plan.pinched);
  await button('Vue globale').click();
  assert.equal(await scale(), plan.initial);
  await button('Orbite').click();
  assert.equal(await scale(), orbit.pinched);
  await page.reload();
  await ready.waitFor();
  assert.equal(await scale(), orbit.pinched);
  await button('Zoom avant').click();
  assert.ok(Math.abs((await scale()) / orbit.pinched - 1.25) < 0.001);
  await button('Vue globale').click();
  assert.equal(await scale(), orbit.initial);
});

test('La molette anime les trois projections autour du curseur et cumule les crans', {
  skip: !executablePath,
}, async t => {
  const db = await database('', ':memory:'), server = app(db);
  t.after(async () => { await server.close(); await db.close(); });
  const id = await createRun(db, vertex('tron', 'origine'), {}, 'Zoom progressif', true);
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'no-preference' });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), id);
  await page.goto(await server.listen({ host: '127.0.0.1', port: 0 }));
  const overlay = page.locator('canvas.overlay');
  const idle = page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]');
  for (const mode of ['orbit', 'relations', 'chronology']) {
    if (mode === 'relations') await page.getByRole('button', { name: 'Plan', exact: true }).click();
    if (mode === 'chronology') {
      await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption(mode);
      await page.locator('.map-time-key').waitFor();
    }
    await idle.waitFor();
    const initial = await camera(page);
    for (const delta of [-100, 100]) {
      const { samples, x, y } = await overlay.evaluate(async (el, deltaY) => {
        const stage = el.closest<HTMLElement>('.map-stage')!;
        const gl = stage.querySelector<HTMLCanvasElement>('canvas.surface')!.getContext('webgl2')!;
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const scale = gl.getUniformLocation(program, 'scale')!, center = gl.getUniformLocation(program, 'center')!;
        const box = el.getBoundingClientRect();
        const clientX = Math.round(box.left + box.width * .64), clientY = Math.round(box.top + box.height * .38);
        for (let i = 0; i < 2; i++)
          el.dispatchEvent(new WheelEvent('wheel', { clientX, clientY, deltaY, cancelable: true }));
        const samples = [];
        do {
          await new Promise(requestAnimationFrame);
          const [cx, cy] = gl.getUniform(program, center);
          samples.push({ scale: Number(gl.getUniform(program, scale)), cx, cy });
        } while (stage.dataset.motion === 'navigating' && samples.length < 100);
        return { samples, x: clientX - box.left, y: clientY - box.top };
      }, delta);
      assert.ok(samples.length > 1 && samples.length < 100, mode);
      let previous = delta < 0 ? 1 : Math.exp(.36);
      for (const sample of samples) {
        const ratio = sample.scale / initial.scale;
        assert.ok((ratio - previous) * Math.sign(delta) <= 1e-6, mode);
        assert.ok(Math.abs(sample.cx - (x + (initial.center[0] - x) * ratio)) < .01, mode);
        assert.ok(Math.abs(sample.cy - (y + (initial.center[1] - y) * ratio)) < .01, mode);
        previous = ratio;
      }
      assert.ok(samples.some(s => s.scale > initial.scale * 1.001 && s.scale < initial.scale * Math.exp(.36) * .999), mode);
      assert.ok(Math.abs(previous - (delta < 0 ? Math.exp(.36) : 1)) < 1e-6, mode);
    }
  }
});

test(
  'Atlas conserve le canevas, les deux caméras, le détail et la page de preuve à travers les panneaux et une réouverture',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const db = await database('', ':memory:'),
      server = app(db);
    const a = vertex('tron', 'racine-atlas', 'address', 'Racine Atlas'),
      b = vertex('tron', 'branche-atlas', 'address', 'Branche Atlas');
    const id = await createRun(db, a, {}, 'Atlas de test', true);
    await db.atomic(async (q) => {
      for (let i = 0; i < 21; i++) {
        const transfer = relation(
          {
            chain: 'tron',
            tx: 'payment-' + i,
            height: i + 1,
            index: 0,
            time: 1700000000000 + i,
            source: 'Exemple',
            position: 'log/0',
            blockHash: 'block-' + i,
            raw: {},
          },
          a,
          b,
          'transfer',
          nativeAsset('tron'),
          '1500000',
        );
        if (!i) await insertNode(q, id, b, 1, a.id, transfer.id);
        await insertEvent(q, id, transfer);
      }
    });
    const url = await server.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    t.after(async () => {
      await browser.close();
      await server.close();
      await db.close();
    });
    const context = await browser.newContext({
        locale: 'fr-FR',
      viewport: { width: 1366, height: 900 },
      reducedMotion: 'reduce',
    });
    await context.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
    }, id);
    let page = await context.newPage();
    const requests: string[] = [];
    page.on('request', (req) => requests.push(new URL(req.url()).pathname.split('/').at(-1)!));
    await page.addInitScript(() => {
      const original = WebGL2RenderingContext.prototype.createProgram;
      let count = 0;
      WebGL2RenderingContext.prototype.createProgram = function () {
        count++;
        return original.call(this);
      };
      Object.defineProperty(window, 'programCount', { get: () => count });
    });
    await page.goto(url);
    const ready = () =>
      page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    await ready();
    const canvas = await page.locator('canvas.surface').elementHandle();
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    assert.equal(await page.locator('.dock:visible').count(), 0);
    assert.deepEqual(
      requests.filter((s) => ['profile', 'events', 'peers', 'pair', 'flows', 'nodes'].includes(s)),
      [],
    );
    await btn('Zoom avant').click();
    // The branch summary takes space above the map when this orbit is reopened.
    const orbit = await camera(page, 'viewport');
    await btn('Plan').click();
    await btn('Zoom arrière').click();
    const plan = await camera(page);
    await btn('Navigateur').click();
    await btn('Journal').click();
    await btn('Inspection').click();
    await page.getByRole('heading', { name: 'Racine Atlas' }).waitFor();
    assert.equal(await page.locator('.dock:visible').count(), 3);
    const graphReads = requests.filter((s) => s === 'graph').length;
    const separator = page.getByRole('separator', { name: 'Redimensionner l’inspection' });
    const grip = (await separator.boundingBox())!,
      from = grip.x + grip.width / 2,
      y = grip.y + grip.height / 2;
    const pane = page.locator('.dock-right'),
      old = (await pane.boundingBox())!;
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move(from - 45, y, { steps: 10 });
    await page.mouse.up();
    assert.ok((await pane.boundingBox())!.width >= old.width + 40);
    await separator.focus();
    await page.keyboard.press('ArrowRight');
    assert.ok((await pane.boundingBox())!.width < old.width + 40);
    assert.equal((await camera(page)).scale, plan.scale);
    await btn('Fermer le navigateur').click();
    await btn('Fermer le tiroir').click();
    await btn('Fermer l’inspection').click();
    assert.deepEqual(await camera(page), plan);
    await btn('Comparer deux points').click();
    const pair = page.getByRole('region', { name: 'Flux entre deux points' });
    await pair.getByTitle(b.value, { exact: true }).click();
    await pair.getByText('31,5 TRX', { exact: true }).first().waitFor();
    const download = page.waitForEvent('download');
    await pair.getByRole('button', { name: 'Exporter la comparaison' }).click();
    const file = await download;
    const exported = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'));
    assert.equal(exported.proofs.length, 21);
    assert.equal(exported.pair.events, 21);
    assert.equal(new Set(exported.proofs.map((p: { id: string }) => p.id)).size, 21);
    assert.equal(exported.criteria.a, a.id);
    await pair.getByRole('tab', { name: 'Activité' }).click();
    await pair.getByRole('button', { name: 'Page suivante' }).click();
    await pair.getByText('9–16 sur 21').waitFor();
    const proof = pair.locator('.flow-proofs button').last();
    await proof.scrollIntoViewIfNeeded();
    const panelScroll = page.locator('.dock-right .pane-body'),
      beforeScroll = await panelScroll.evaluate((el) => el.scrollTop);
    const evidence = await proof.textContent();
    await proof.click();
    await page.getByRole('region', { name: 'Preuve de la relation' }).waitFor();
    await btn('Fiche précédente').click();
    await pair.getByText('9–16 sur 21').waitFor();
    assert.equal(await pair.locator('.flow-proofs button').last().textContent(), evidence);
    await page.waitForFunction(
      (scroll) => Math.abs(document.querySelector('.dock-right .pane-body')!.scrollTop - scroll) < 3,
      beforeScroll,
    );
    assert.ok(beforeScroll > 0);
    await btn('Fermer l’inspection').click();
    assert.ok(await canvas!.evaluate((el) => el === document.querySelector('canvas.surface')));
    assert.equal(requests.filter((s) => s === 'graph').length, graphReads);
    assert.equal(requests.filter((s) => s === 'flows').length, 0);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'programCount')), 2);

    for (const viewport of [
      { width: 820, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await btn('Table des nœuds').click();
      await page.locator('.node-entry').filter({ hasText: 'Branche Atlas' }).click();
      assert.equal(await page.locator('.dock:visible').count(), 1);
      await btn('Comparer deux points').click();
      await pair.getByRole('button', { name: 'Choisir le point B sur la carte' }).click();
      assert.equal(await page.locator('.dock:visible').count(), 0);
      // The test wallet is the root of the layout, whose model coordinates are (0,0,0).
      await btn('Vue globale').click();
      const [x, y] = (await camera(page)).center;
      await page.locator('canvas.overlay').click({ position: { x, y } });
      await pair
        .getByRole('button', { name: 'Modifier le point B · ' + a.value, exact: true })
        .waitFor();
      await pair.getByText('31,5 TRX', { exact: true }).first().waitFor();
      const usable = await page
        .locator('.map-window')
        .evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(usable > 100);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await btn('Fermer l’inspection').click();
      await btn('Fermer le tiroir').click();
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    await btn('Zoom avant').click();
    const savedPlan = await camera(page);
    await page.waitForFunction(
      (id) => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!).cameras.plan?.manual,
      id,
    );
    await page.close();
    page = await context.newPage();
    await page.goto(url);
    await ready();
    assert.equal(await btn('Plan').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.dock:visible').count(), 0);
    assert.deepEqual(await camera(page), savedPlan);
    await btn('Orbite').click();
    assert.deepEqual(await camera(page, 'viewport'), orbit);
    await btn('Inspection').click();
    await page.getByRole('heading', { name: 'Branche Atlas' }).waitFor();

    // An old selection can disappear while a dossier is repaired.
    await page.evaluate((id) => {
      const key = 'tracer.atlas.v1.' + id,
        saved = JSON.parse(localStorage.getItem(key)!);
      saved.selected = 'tron:address:missing';
      localStorage.setItem(key, JSON.stringify(saved));
    }, id);
    await page.reload();
    await ready();
    await page.waitForFunction(
      ({ id, root }) => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!).selected === root,
      { id, root: a.id },
    );
    await page.evaluate((id) => {
      localStorage.removeItem('tracer.atlas.v1.' + id);
      sessionStorage.setItem(
        'tracer.carte.' + id,
        JSON.stringify({ mode: 'compact', groups: { 'group:tron:1:address': -1 } }),
      );
    }, id);
    // A fresh tab only has durable preferences, while legacy preferences migrate from the current tab.
    await page.reload();
    await ready();
    await btn('Navigateur').click();
    const saved = await page.evaluate(
      (id) => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!),
      id,
    );
    assert.equal(saved.version, 1);
    assert.equal(saved.detail.mode, 'compact');
    assert.equal(saved.detail.groups['group:tron:1:address'], -1);
  },
);

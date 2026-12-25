import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { vertex, type Graph } from '../packages/core/model.ts';
import { layoutGraph } from '../apps/web/src/map/layout.ts';
import { onCurve, route } from '../apps/web/src/map/geometry.ts';
import { buildTimePlan, chronologicalLayout } from '../apps/web/src/map/chronological-plan.ts';
import type { MapDates } from '../packages/core/map-view.ts';
import { payment } from './simulation-store.ts';
import { executablePath, screenPoint } from './browser-support.ts';

type Probe = { text: string[]; fills: number[] };
declare global {
  interface Window {
    projectionProbe: Probe;
  }
}

test('Les types de liens se combinent avec Flux et changent pendant la relecture en conservant la preuve et le curseur', {
  skip: !executablePath, timeout: 90000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const root = vertex('tron', 'origine'), id = await createRun(db, root, {}, 'Types de liens');
  const [a, b, d] = ['Alice', 'Bob', 'Dana'].map(name => vertex('tron', name));
  const shared = payment(2, root.value, a.value, 20);
  const events = [payment(1, b.value, d.value, 10), shared, payment(3, a.value, b.value, 30), payment(4, b.value, b.value, 40)];
  await db.atomic(async q => {
    await insertNode(q, id, a, 1, root.id, shared.id);
    await insertNode(q, id, b, 1, root.id);
    await insertNode(q, id, d, 2, a.id);
    for (const e of events) {
      e.proof.time = Date.UTC(2026, 11, e.proof.height);
      await insertEvent(q, id, e);
    }
  });
  await control(db, id, 'pause');
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const reads: string[] = [], errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/\/(graph|flows)([/?]|$)/.test(r.url())) reads.push(r.url()); });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), id);
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const menu = button('Types de liens'), links = page.getByRole('button', { name: /^Liens(?: · .*)?$/ });
  const radio = (name: string) => page.getByRole('radio', { name, exact: true });
  const change = async (name: string) => {
    await menu.click();
    await radio(name).check();
    await radio(name).press('Escape');
    assert.ok(await menu.evaluate(el => el === document.activeElement));
  };
  const counts = (n: number) => page.locator('.map-result').filter({ hasText: new RegExp('4 nœuds · ' + n + ' liens?$') }).waitFor();
  await page.locator('.map-stage[data-motion="idle"]').waitFor();
  await menu.focus();
  await menu.press('ArrowUp');
  assert.ok(await radio('Les deux').isChecked());
  await radio('Les deux').press('ArrowDown');
  await counts(3);
  assert.equal(await page.locator('.map-link-count').innerText(), '3 liens');
  await radio('Relations').press('Escape');
  await links.click();
  await counts(0);
  await page.reload();
  await counts(0);
  assert.equal(await links.getAttribute('aria-description'), 'Relations');
  await links.click();
  await button('Plan').click();
  await counts(3);
  const graphReads = reads.length;
  await change('Transactions et appels');
  await counts(4);
  assert.equal(reads.length, graphReads);
  await button('Flux').click();
  await page.locator('.flow-heading-count').filter({ hasText: '4 liens' }).waitFor();
  const flowReads = reads.length;
  await change('Les deux');
  await counts(6);
  await change('Relations');
  await counts(3);
  assert.equal(reads.length, flowReads);
  await button('Rejouer cette vue').click();
  const scrub = page.getByRole('slider', { name: 'Position dans la relecture' });
  await scrub.press('End');
  await page.locator('.moment-proof').filter({ hasText: '4 / 4' }).waitFor();
  await counts(1);
  const cursor = await scrub.inputValue(), captureReads = reads.length;
  await change('Transactions et appels');
  await counts(4);
  await change('Relations');
  await counts(1);
  assert.equal(await scrub.inputValue(), cursor);
  assert.equal(reads.length, captureReads);
  await button('Orbite').click();
  await button('Explorer la branche').click();
  await page.locator('.orbit-batch').getByText(/Descendants directs 2 \/ 2/).waitFor();
  await change('Transactions et appels');
  await page.locator('.map-result').filter({ hasText: /3 nœuds · 3 liens/ }).waitFor();
  assert.equal(await scrub.inputValue(), cursor);
  await scrub.press('Home');
  await button('Mouvement précédent').click();
  await page.locator('.map-result').filter({ hasText: /0 nœuds · 0 liens/ }).waitFor();
  await page.locator('.orbit-trail').waitFor({ state: 'hidden' });
  await scrub.press('End');
  await change('Relations');
  await button('Plan').click();
  assert.equal(reads.length, captureReads);
  await button('Réduire le panneau Flux').click();
  await button('Vue globale').click();
  const graph = (await api.inject('/api/v1/runs/' + id + '/graph')).json<Graph>();
  const layout = layoutGraph(graph, root.id);
  const surface = page.locator('canvas.surface'), box = (await surface.boundingBox())!;
  const ends = await Promise.all([root, a].map(n => screenPoint(surface, layout.nodes[layout.index.get(n.id)!].point)));
  const mid = onCurve(route(ends[0], ends[1], 0, false), 0.5);
  await page.mouse.click(box.x + mid.x, box.y + mid.y);
  await page.locator('.evidence-content').getByText(shared.proof.tx, { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});

test('Le plan chronologique charge les preuves à la demande, permet de pointer une date et mémorise son propre cadrage', {
  skip: !executablePath, timeout: 60000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(() => db.close());
  t.after(() => api.close());
  const root = vertex('tron', 'origine'), id = await createRun(db, root, {}, 'Dates');
  const start = Date.UTC(2026, 11, 1, 14), day = 86400000;
  await db.atomic(async q => {
    for (let i = 0; i < 168; i++) {
      const event = payment(i + 1, root.value, 'wallet-' + i, 1);
      event.proof.time = start + (i === 167 ? 9 : i % 8) * day;
      await insertNode(q, id, event.to, 1, root.id, event.id);
      await insertEvent(q, id, event);
    }
    await insertNode(q, id, vertex('tron', 'inconnu'), 1);
  });
  await control(db, id, 'pause');
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), id);
  const errors: string[] = [], requests: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.url().includes('/graph/dates')) requests.push(r.url()); });
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Plan').click();
  const select = page.getByRole('combobox', { name: 'Disposition du plan' });
  assert.equal(await select.inputValue(), 'relations');
  const idle = page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]');
  await idle.waitFor();
  await button('Zoom avant').click();
  const surface = page.locator('canvas.surface');
  const zoom = () => surface.evaluate(el => {
    const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    return gl.getUniform(program, gl.getUniformLocation(program, 'scale')!);
  });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const relationZoom = await zoom();
  assert.equal(requests.length, 0);
  await select.selectOption('chronology');
  const legend = page.locator('.map-time-key');
  await legend.getByText('Première activité observée').waitFor();
  assert.match(await legend.innerText(), /1 sans date/);
  await idle.waitFor();
  const prefix = '/api/v1/runs/' + id + '/graph';
  const structural = layoutGraph((await api.inject(prefix)).json<Graph>(), root.id);
  const dates = (await api.inject(prefix + '/dates')).json<MapDates>();
  const plan = chronologicalLayout(structural, buildTimePlan(structural, dates));
  const node = plan.nodes.find(n => n.data.value === 'wallet-167')!;
  const p = await screenPoint(surface, node.point), box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.locator('.map-hint').getByText(/2026-12-10 14:00:00 UTC/).waitFor();
  const top = plan.nodes.reduce((a, b) => a.point.y < b.point.y ? a : b);
  const bottom = plan.nodes.reduce((a, b) => a.point.y > b.point.y ? a : b);
  const topBefore = await screenPoint(surface, top.point), bottomBefore = await screenPoint(surface, bottom.point);
  const requestsBefore = requests.length;
  await button('Espacement du plan').click();
  const vertical = page.getByRole('spinbutton', { name: 'Hauteur en pourcentage' });
  await vertical.fill('800');
  await vertical.press('Enter');
  await vertical.press('Escape');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const topAfter = await screenPoint(surface, top.point), bottomAfter = await screenPoint(surface, bottom.point);
  assert.ok(Math.abs((bottomAfter.y - topAfter.y) - 8 * (bottomBefore.y - topBefore.y)) < 0.1);
  assert.ok(Math.abs(topAfter.x - topBefore.x) < 0.1 && Math.abs(bottomAfter.x - bottomBefore.x) < 0.1);
  assert.equal(requests.length, requestsBefore);
  await button('Zoom arrière').click();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const chronoZoom = await zoom();
  await select.selectOption('relations');
  await idle.waitFor();
  assert.equal(await zoom(), relationZoom);
  await select.selectOption('chronology');
  await legend.getByText('Première activité observée').waitFor();
  await idle.waitFor();
  assert.equal(await zoom(), chronoZoom);
  await page.reload();
  await legend.getByText('Première activité observée').waitFor();
  await idle.waitFor();
  assert.equal(await select.inputValue(), 'chronology');
  assert.equal(await zoom(), chronoZoom);
  await button('Espacement du plan').click();
  assert.equal(await vertical.inputValue(), '800');
  await button('Réinitialiser').click();
  await vertical.press('Escape');
  await button('Vue globale').click();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const fitted = await screenPoint(surface, node.point);
  await surface.evaluate(el => (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"][data-motion="idle"]').waitFor();
  const overlay = (await page.locator('.map-stage .overlay').boundingBox())!;
  await page.mouse.move(overlay.x + fitted.x, overlay.y + fitted.y);
  await page.locator('.map-hint').getByText(/2026-12-10 14:00:00 UTC/).waitFor();
  await button('Orbite').click();
  assert.equal(await select.count(), 0);
  assert.deepEqual(errors, []);
});

test(
  'Plan and Orbit keep public names and layer switches, with a subdued orbital overview in WebGL and Canvas',
  {
    skip: !executablePath,
    timeout: 60000,
  },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    const root = vertex('tron', 'root', 'address', 'Origin'),
      id = await createRun(db, root);
    const names: string[] = [];
    await db.atomic(async (q) => {
      for (let i = 0; i < 112; i++) {
        const e = payment(i + 1, root.value, 'wallet-' + String(i).padStart(3, '0'), 10);
        if (i % 8 === 0) {
          e.to.label = 'Desk ' + i;
          names.push(e.to.label);
        } else if (i === 55) e.to.label = e.to.value;
        await insertNode(q, id, e.to, 1, root.id, e.id);
        await insertEvent(q, id, e);
      }
    });
    await control(db, id, 'pause');
    const url = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    });
    t.after(async () => {
      await browser.close();
      await api.close();
      await db.close();
    });
    const page = await browser.newPage({
      locale: 'fr-FR',
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 960 },
    });
    await page.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
      if (!localStorage.getItem('tracer.atlas.v1.' + id)) localStorage.setItem(
        'tracer.atlas.v1.' + id,
        JSON.stringify({ version: 1, selected: '', projection: 'plan' }),
      );
      const probe: Probe = (window.projectionProbe = {
        text: [],
        fills: [],
      });
      const ctx = CanvasRenderingContext2D.prototype,
        clear = ctx.clearRect,
        text = ctx.fillText,
        fill = ctx.fill;
      ctx.clearRect = function (...args) {
        if (this.canvas.classList.contains('overlay')) {
          probe.text = [];
          probe.fills = [];
        }
        return clear.apply(this, args);
      };
      ctx.fillText = function (...args) {
        if (this.canvas.classList.contains('overlay')) probe.text.push(args[0]);
        return text.apply(this, args);
      };
      ctx.fill = new Proxy(fill, {
        apply(method, context, args) {
          if (context.canvas.classList.contains('overlay')) probe.fills.push(context.globalAlpha);
          return Reflect.apply(method, context, args);
        },
      });
      // Label toggles repaint only the overlay. Retain the actual WebGL pixels
      // for sampling even if the last point draw happened before the click.
      HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
        apply(fn, canvas, args) {
          if (args[0] === 'webgl2') args[1] = { ...args[1], preserveDrawingBuffer: true };
          return Reflect.apply(fn, canvas, args);
        },
      });
    }, id);
    await page.goto(url);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const toolbar = page.getByRole('toolbar', { name: 'Affichage de la carte' });
    const toggle = (name: string) => toolbar.getByRole('button', { name, exact: true });
    const visibleNames = () =>
      page.waitForFunction(
        (names) => names.every((n) => window.projectionProbe.text.includes(n)),
        names,
        { timeout: 6000 },
      );
    await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    for (const mode of ['Plan', 'Orbite']) {
      await button(mode).click();
      await visibleNames();
      await toggle('Libellés').click();
      await page.waitForFunction(() => window.projectionProbe.text.length === 0);
      await toggle('Libellés').click();
    }
    await button('Plan').click();
    await visibleNames();
    assert.ok(!(await page.evaluate(() => window.projectionProbe.text)).some(t => t.includes('wallet-')));
    const graph = (await api.inject('/api/v1/runs/' + id + '/graph?mode=full')).json<Graph>();
    const plan = layoutGraph(graph, root.id), origin = plan.nodes[plan.root].point;
    const wallet = plan.nodes.find(n => n.data.value === 'wallet-055')!.point;
    const offCenter = plan.nodes.find(n => n.point.x !== origin.x && n.point.y !== origin.y)!.point;
    const surface = page.locator('.surface'), overlayCanvas = page.locator('.map-stage .overlay');
    const spacing = button('Espacement du plan');
    const slider = page.getByRole('slider', { name: 'Largeur', exact: true });
    const height = page.getByRole('slider', { name: 'Hauteur', exact: true });
    const separation = async () => {
      // The preference is persisted before the scheduled WebGL paint updates its uniforms.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const a = await screenPoint(surface, origin), b = await screenPoint(surface, offCenter);
      return { x: b.x - a.x, y: b.y - a.y };
    };
    const before = await separation();
    await spacing.click();
    await slider.press('ArrowRight');
    await slider.press('ArrowRight');
    await page.waitForFunction(id => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!).planSpacing === 120, id);
    const after = await separation();
    assert.ok(Math.abs(after.x - before.x * 1.2) < 0.1 && Math.abs(after.y - before.y) < 0.1);
    await height.press('End');
    await page.waitForFunction(id => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!).planVerticalSpacing === 10_000, id);
    const taller = await separation();
    assert.ok(Math.abs(taller.x - after.x) < 0.1 && Math.abs(taller.y - before.y * 100) < 0.1);
    await slider.press('End');
    await page.waitForFunction(id => JSON.parse(localStorage.getItem('tracer.atlas.v1.' + id)!).planSpacing === 10_000, id);
    const wider = await separation();
    assert.ok(Math.abs(wider.x - before.x * 100) < 0.1 && Math.abs(wider.y - taller.y) < 0.1);
    await slider.press('Escape');
    await button('Orbite').click();
    assert.equal(await spacing.count(), 0);
    await page.waitForFunction(() => {
      const gl = document.querySelector<HTMLCanvasElement>('canvas.surface')!.getContext('webgl2')!;
      const program = gl.getParameter(gl.CURRENT_PROGRAM);
      return ['rowSpread', 'horizontalSpacing'].every(k => gl.getUniform(program, gl.getUniformLocation(program, k)!) === 1);
    });
    await button('Plan').click();
    await page.reload();
    await spacing.click();
    assert.equal(await slider.getAttribute('aria-valuenow'), '10000');
    assert.equal(await height.getAttribute('aria-valuenow'), '10000');
    await slider.press('Escape');
    await button('Vue globale').click();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const extent = (await overlayCanvas.boundingBox())!;
    for (const axis of ['x', 'y'] as const) {
      const [min, max] = [plan.nodes.reduce((a, b) => a.point[axis] < b.point[axis] ? a : b),
        plan.nodes.reduce((a, b) => a.point[axis] > b.point[axis] ? a : b)];
      assert.ok((await screenPoint(surface, min.point))[axis] >= 0);
      assert.ok((await screenPoint(surface, max.point))[axis] <= (axis === 'x' ? extent.width : extent.height));
    }
    await spacing.click();
    await button('Réinitialiser').click();
    await slider.press('Escape');
    await button('Vue globale').click();
    await visibleNames();
    const near = await screenPoint(surface, wallet);
    await overlayCanvas.evaluate((el, near) => {
      const rect = el.getBoundingClientRect();
      el.dispatchEvent(new WheelEvent('wheel', { clientX: rect.left + near.x, clientY: rect.top + near.y,
        deltaY: -550, bubbles: true, cancelable: true }));
    }, near);
    await page.waitForFunction(() => window.projectionProbe.text.some(t => t.startsWith('TRX wallet-')) &&
      window.projectionProbe.text.some(t => t.startsWith('Desk ')));
    await button('Vue globale').click();
    await visibleNames();
    assert.ok(!(await page.evaluate(() => window.projectionProbe.text)).some(t => t.includes('wallet-')));
    await toggle('Nœuds').click();
    await page.waitForFunction(() => window.projectionProbe.text.length === 0);
    assert.equal(await toggle('Liens').getAttribute('aria-pressed'), 'true');
    await button('Orbite').click();
    assert.equal(await toggle('Libellés').isDisabled(), true);
    await toggle('Nœuds').click();
    await visibleNames();
    await toggle('Liens').click();
    async function sample() {
      await toggle('Libellés').click();
      return surface.evaluate(async element => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
        const w = gl.drawingBufferWidth,
          h = gl.drawingBufferHeight;
        const pixels = new Uint8Array(w * h * 4),
          bins = new Uint32Array(256);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let total = 0;
        for (let i = 3; i < pixels.length; i += 4) {
          if (pixels[i]) {
            bins[pixels[i]]++;
            total++;
          }
        }
        if (!total) throw Error('Aucun pixel WebGL à mesurer');
        let area = 0;
        for (let alpha = 1; alpha < bins.length; alpha++) {
          area += bins[alpha];
          if (area >= total * 0.9) return alpha;
        }
        throw Error('Opacité introuvable');
      });
    }
    const neutral = await sample();
    const overlay = page.locator('.map-stage .overlay');
    await overlay.press('ArrowRight');
    await overlay.press('ArrowRight');
    await button('Fermer l’inspection').click();
    const focus = await sample();
    assert.ok(
      neutral < 110 && focus < neutral && neutral - focus < 24,
      JSON.stringify({ neutral, focus }),
    );
    await button('Plan').click();
    assert.equal(await toggle('Liens').getAttribute('aria-pressed'), 'false');
    assert.equal(await toggle('Libellés').getAttribute('aria-pressed'), 'true');
    await toggle('Nœuds').click();
    assert.equal(await toggle('Libellés').isDisabled(), true);
    await button('Orbite').click();
    await page.getByText('Nœuds et liens masqués').waitFor();
    await toggle('Nœuds').click();
    await page
      .locator('.surface')
      .evaluate((el) =>
        (el as HTMLCanvasElement)
          .getContext('webgl2')!
          .getExtension('WEBGL_lose_context')!
          .loseContext(),
      );
    await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
    await page.waitForFunction(
      () => window.projectionProbe.fills.filter((a) => a === 0.28).length > 20,
    );
    const empty = await page.locator('.map-window').boundingBox();
    await page.mouse.click(empty!.x + 2, empty!.y + 2);
    await page.waitForFunction(
      () => window.projectionProbe.fills.filter((a) => a === 0.32).length > 20,
    );
    await visibleNames();
    await button('Plan').click();
    await visibleNames();
    await page.waitForFunction(() => window.projectionProbe.fills.every((a) => a === 1));
    await page.setViewportSize({ width: 410, height: 844 });
    for (const mode of ['Plan', 'Orbite']) {
      await button(mode).click();
      await button('Vue globale').click();
      await page.waitForFunction(
        () => window.projectionProbe.text.filter((t) => t.startsWith('Desk ')).length >= 3,
      );
    }
    t.diagnostic(
      'Orbital node alpha (90th percentile, 0–255): overview ' + neutral + ', selection ' + focus,
    );
  },
);

test('Le plan par relations utilise la largeur du tracé dense et conserve le point cadré quand un panneau change sa taille', {
  skip: !executablePath, timeout: 60000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const root = vertex('tron', 'origine'), id = await createRun(db, root, {}, 'Largeur des générations');
  await db.atomic(async q => {
    for (let i = 0; i < 160; i++) {
      const first = payment(2 * i + 1, root.value, 'branche-' + i, 1);
      const second = payment(2 * i + 2, first.to.value, 'feuille-' + i, 1);
      await insertNode(q, id, first.to, 1, root.id, first.id);
      await insertNode(q, id, second.to, 2, first.to.id, second.id);
      await insertEvent(q, id, first);
      await insertEvent(q, id, second);
    }
  });
  await control(db, id, 'pause');
  const graph = (await api.inject('/api/v1/runs/' + id + '/graph?mode=full')).json<Graph>();
  const layout = layoutGraph(graph, root.id), xs = layout.nodes.map(n => n.point.x), ys = layout.nodes.map(n => n.point.y);
  const x = Math.max(...xs) - Math.min(...xs), y = Math.max(...ys) - Math.min(...ys);
  assert.ok(y > x * 10);
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  await page.addInitScript(id => {
    localStorage.setItem('tracer.dossier', id);
    localStorage.setItem('tracer.atlas.v1.' + id, JSON.stringify({
      version: 1, detail: { mode: 'full', groups: {} }, projection: 'plan', display: { linkFamily: 'relations' },
    }));
  }, id);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.locator('canvas.surface'), plot = page.locator('.map-window');
  async function measure() {
    return canvas.evaluate(async (el, span) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const surface = el as HTMLCanvasElement, gl = surface.getContext('webgl2')!, pr = gl.getParameter(gl.CURRENT_PROGRAM);
      const read = (key: string) => gl.getUniform(pr, gl.getUniformLocation(pr, key)!);
      const view = el.closest('.map-stage')!.querySelector('.map-window')!.getBoundingClientRect(), box = el.getBoundingClientRect();
      const sx = read('scale') * read('horizontalSpacing'), sy = read('scale') * read('rowSpread'), center = read('center');
      return { w: view.width, h: view.height, drawnW: span.x * sx, drawnH: span.y * sy,
        worldX: (view.x + view.width / 2 - box.x - center[0]) / sx,
        worldY: (view.y + view.height / 2 - box.y - center[1]) / sy };
    }, { x, y });
  }
  async function overview() {
    await button('Vue globale').click();
    const m = await measure();
    assert.ok(Math.abs(m.drawnW - (m.w - 80)) < 1, 'les générations occupent la largeur entre les marges');
    assert.ok(Math.abs(m.drawnH - (m.h - 65)) < 1, 'les deux extrémités verticales restent visibles');
    return m;
  }
  await page.goto(url);
  await page.locator('.map-result').filter({ hasText: '321 nœuds' }).waitFor();
  await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
  const wide = await overview();
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .64);
  await page.mouse.wheel(0, -180);
  const manual = await measure();
  await button('Inspection').click();
  await page.getByRole('region', { name: 'Inspection', exact: true }).waitFor();
  const docked = await measure();
  assert.ok(docked.w < wide.w);
  assert.ok(Math.abs(docked.worldX - manual.worldX) < .01 && Math.abs(docked.worldY - manual.worldY) < .01);
  await overview();
  await button('Fermer l’inspection').click();
  await page.setViewportSize({ width: 840, height: 690 });
  const narrow = await overview();
  assert.ok(narrow.w < wide.w);
  await button('Espacement du plan').click();
  const width = page.getByRole('spinbutton', { name: 'Largeur en pourcentage' });
  await width.fill('240');
  await width.press('Enter');
  const expanded = await measure();
  assert.ok(Math.abs(expanded.drawnW / narrow.drawnW - 2.4) < .001);
  assert.ok(Math.abs(expanded.drawnH - narrow.drawnH) < 1);
});

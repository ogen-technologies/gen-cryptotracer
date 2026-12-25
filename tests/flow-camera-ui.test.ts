import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { nativeAsset, relation, vertex, type Graph } from '../packages/core/model.ts';
import { layoutGraph } from '../apps/web/src/map/layout.ts';
import { onCurve, route } from '../apps/web/src/map/geometry.ts';
import { flowArrow } from '../apps/web/src/map/arrows.ts';
import { assetKey } from '../packages/core/flows.ts';
import { executablePath, screenPoint } from './browser-support.ts';
import { payment } from './simulation-store.ts';

test('zoom keeps the direction visible outside a heavy transfer stroke in WebGL and Canvas', {
  skip: !executablePath, timeout: 45000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const root = vertex('tron', 'source'), id = await createRun(db, root);
  const transfers = [1, 2, 3].map(i => payment(i, root.value, 'destination', i));
  await db.atomic(async q => {
    await insertNode(q, id, transfers[0].to, 1, root.id, transfers[0].id);
    for (const event of [...transfers, payment(4, root.value, root.value, 1)]) await insertEvent(q, id, event);
    // The map varies the stroke with zoom starting at 80 nodes.
    for (let i = 0; i < 80; i++) await insertNode(q, id, vertex('tron', 'peer' + i), 1);
  });
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  await page.addInitScript(id => {
    localStorage.setItem('tracer.dossier', id);
    localStorage.setItem('tracer.atlas.v1.' + id, JSON.stringify({
      version: 1, projection: 'plan', detail: { mode: 'full', groups: {} },
      display: { nodes: false, links: true, labels: false },
      cameras: { plan: { framing: '', manual: true, scale: 0.3, camera: { dx: 0, dy: 0, yaw: 0, pitch: 0, zoom: 1 } } },
    }));
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply(fn, canvas, args) {
        if (args[0] === 'webgl2') args[1] = { ...args[1], preserveDrawingBuffer: true };
        return Reflect.apply(fn, canvas, args);
      },
    });
  }, id);
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const surface = page.locator('canvas.surface'), overlay = page.locator('canvas.overlay');
  await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
  await button('Flux').click();
  await page.locator('.flow-heading-count').filter({ hasText: '2 liens' }).waitFor();
  const graph = (await api.inject('/api/v1/runs/' + id + '/graph?mode=full')).json<Graph>();
  const layout = layoutGraph(graph, root.id);
  async function center() {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const [a, b] = await Promise.all([root, transfers[0].to].map(n => screenPoint(surface, layout.nodes[layout.index.get(n.id)!].point)));
    return onCurve(route(a, b, 0, false), flowArrow.singleAt);
  }
  async function ink(canvas: typeof surface, point: { x: number; y: number }) {
    return canvas.evaluate(async (el, p) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const sample = document.createElement('canvas');
      sample.width = 32; sample.height = 28;
      const ctx = sample.getContext('2d')!;
      ctx.drawImage(el as HTMLCanvasElement, Math.round(p.x) - 16, Math.round(p.y) - 14, 32, 28, 0, 0, 32, 28);
      const pixels = ctx.getImageData(0, 0, 32, 28).data;
      let shaft = 0, head = 0, rim = 0;
      for (let y = 0; y < 28; y++) {
        const row = pixels.subarray(y * 32 * 4, (y + 1) * 32 * 4);
        if (row[0] > 100 && row[3] > 100) shaft++;
        if (row.some((v, i) => i % 4 === 3 && v > 100)) head++;
        if (row[0] > 100) for (let x = 4; x < row.length; x += 4) {
          if (row[x + 3] > 150 && Math.max(row[x], row[x + 1], row[x + 2]) < 100) rim++;
        }
      }
      return { shaft, head, rim };
    }, point);
  }
  const far = await ink(surface, await center());
  for (let i = 0; i < 7; i++) await button('Zoom avant').click();
  await page.locator('.map-stage[data-motion="idle"]').waitFor();
  const point = await center(), near = await ink(surface, point);
  assert.ok(near.shaft > far.shaft && near.head > far.head, JSON.stringify({ far, near }));
  await surface.evaluate(el => (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
  for (const sample of [near, await ink(overlay, point)]) {
    assert.ok(sample.shaft >= 8 && sample.head >= 2 * sample.shaft && sample.rim > 0, JSON.stringify(sample));
  }
});

test(
  'opening and updating Flows preserves the camera and the last drawing at every viewport size',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    const root = vertex('tron', 'origin'),
      id = await createRun(db, root);
    await db.atomic(async (q) => {
      for (let i = 1; i <= 180; i++) {
        const event = payment(i, root.value, 'wallet' + i, i);
        await insertNode(q, id, event.to, 1, root.id, event.id);
        await insertEvent(q, id, event);
      }
    });
    const url = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--enable-unsafe-swiftshader'],
    });
    t.after(async () => {
      await browser.close();
      await api.close();
      await db.close();
    });
    for (const [width, mode] of [
      [660, 'Orbite'],
      [390, 'Plan'],
      [1400, 'Plan'],
    ] as const) {
      const page = await browser.newPage({
        locale: 'fr-FR',
        viewport: { width, height: 880 },
        reducedMotion: 'reduce',
      });
      await page.addInitScript(
        ({ id, mode }) => {
          localStorage.setItem('tracer.dossier', id);
          localStorage.setItem(
            'tracer.atlas.v1.' + id,
            JSON.stringify({
              version: 1,
              projection: mode === 'Plan' ? 'plan' : 'orbit',
              flowPeriod: { from: 1, to: 2000 },
            }),
          );
          const post = Worker.prototype.postMessage;
          Worker.prototype.postMessage = new Proxy(post, {
            apply(fn, worker, args) {
              if (args[0]?.graph)
                document.documentElement.dataset.layouts = String(
                  Number(document.documentElement.dataset.layouts ?? 0) + 1,
                );
              return Reflect.apply(fn, worker, args);
            },
          });
        },
        { id, mode },
      );
      await page.goto(url);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const window = page.locator('.map-window'),
        surface = page.locator('canvas.surface');
      await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
      await button(mode).click();
      if (width === 390) await button('Zoom avant').click();
      const settle = () =>
        page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
      await settle();
      const camera = async () => ({
        area: await window.boundingBox(),
        anchor: await screenPoint(surface, { x: 10, y: 15, z: 5 }),
        layouts: await page.locator('html').getAttribute('data-layouts'),
      });
      const before = await camera();
      const loading = async (action: () => Promise<unknown>) => {
        let release!: () => void;
        const finish = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(
          '**/flows?*',
          async (route) => {
            await finish;
            await route.continue();
          },
          { times: 1 },
        );
        const arrived = page.waitForRequest('**/flows?*');
        await action();
        await arrived;
        try {
          await settle();
          assert.deepEqual(await camera(), before, 'camera during the request at ' + width + 'px');
          assert.match((await page.locator('.map-result').textContent())!, /[1-9][\d\s]* nœuds/);
          assert.equal(await page.locator('.flow-heading-icon[data-busy=true]').count(), 1);
          return await page.locator('.flow-toolbar').boundingBox();
        } finally {
          release();
        }
      };
      await loading(() => button('Flux').click());
      await page.locator('.flow-toolbar[aria-busy=false] .flow-legend').waitFor();
      await settle();
      assert.deepEqual(await camera(), before);
      const toolbar = await page.locator('.flow-toolbar').boundingBox();
      const during = await loading(() =>
        db.atomic(async (q) => {
          await insertEvent(q, id, payment(500 + width, root.value, 'wallet1', 42));
          await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
        }),
      );
      assert.deepEqual(during, toolbar);
      await page.locator('.flow-toolbar[aria-busy=false]').waitFor();
      assert.deepEqual(await camera(), before);
      const heading = page.locator('.flow-heading');
      const position = await heading.boundingBox();
      await button('Filtrer par montant').click();
      await page.getByLabel('Montant minimum').fill('1');
      const apply = button('Appliquer le filtre');
      await apply.scrollIntoViewIfNeeded();
      assert.equal(await apply.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), true, 'the map controls must leave the amount action reachable');
      await button('Période').click();
      assert.equal(await page.getByLabel('Montant minimum').count(), 0);
      await page.getByRole('slider', { name: 'Début de la période' }).waitFor();
      assert.deepEqual(await heading.boundingBox(), position);
      assert.deepEqual(await camera(), before);
      await button('Flux').click();
      await settle();
      assert.deepEqual(await camera(), before);
      await page.close();
    }
  },
);

test('mixed flow measures, linked assets and a locked scale follow the same evidence', { skip: !executablePath, timeout: 45000 }, async t => {
  const db = await database('', ':memory:'), api = app(db);
  const a = vertex('tron', 'a'), b = vertex('tron', 'b'), c = vertex('tron', 'c');
  const native = nativeAsset('tron'), token = { id: 'tron:usdt', symbol: 'USDT', decimals: 6 };
  const id = await createRun(db, a, { explorationMode: 'manual' }, 'Flow comparison', true);
  await db.atomic(async q => {
    await insertNode(q, id, b, 1, a.id);
    await insertNode(q, id, c, 1, a.id);
    for (const [target, asset, units, day] of [[b,native,'10000000',1],[c,native,'100000000',2],[b,token,'2000000',3]] as const) {
      await insertEvent(q, id, relation({ chain:'tron', tx:'t'+day, position:'0', height:day, index:0, blockHash:'x',
        time:Date.UTC(2025,0,day), source:'fixture', raw:{} }, a, target, 'transfer', asset, units));
    }
    await q.rows('INSERT INTO profile_assets(run,node,id,priority,lookup,data) VALUES($1,$2,$3,2,$4,$5)',
      [id, b.id, assetKey(token), token.symbol, JSON.stringify({ ...token, category:'token', amount:'3000000' })]);
  });
  const url = await api.listen({ host:'127.0.0.1', port:0 });
  const browser = await chromium.launch({ executablePath, args:['--enable-unsafe-swiftshader'] });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); });
  const page = await browser.newPage({ locale:'fr-FR', viewport:{ width:1400,height:950 }, reducedMotion:'reduce' });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier',id), id);
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name,exact:true });
  await button('Flux').click();
  await button('Filtrer par montant').click();
  await page.getByLabel('Actif du filtre').selectOption(assetKey(token));
  await page.getByLabel('Montant minimum').fill('1');
  await button('Appliquer le filtre').click();
  const measure = page.getByLabel('Mesure des liens'), asset = page.getByLabel('Actif des flux');
  await measure.selectOption('volume');
  const results = page.locator('.flow-results');
  await results.getByText('1 dans le spectre').waitFor();
  assert.equal(await asset.inputValue(), assetKey(token));
  await asset.selectOption(assetKey(native));
  await results.getByText('0 lien mesurable en TRX').waitFor();
  assert.equal(await button('Rejouer cette vue').isDisabled(), true);
  await page.getByRole('button', { name:/Colorer en USDT/ }).click();
  await results.getByText('1 dans le spectre').waitFor();
  assert.equal(await button('Rejouer cette vue').isEnabled(), true);
  await button('Effacer le filtre de montant').click();
  await asset.selectOption(assetKey(native));
  await results.getByText('2 dans le spectre').waitFor();
  await button('Filtrer le spectre des flux').click();
  await button('Verrouiller l’échelle').click();
  await button('Période').click();
  await page.getByLabel('Du (UTC)').fill('2025-01-02T00:00:00.000');
  await results.getByText('1 dans le spectre').waitFor();
  const legend = button('Filtrer le spectre des flux');
  assert.match((await legend.textContent())!, /10 TRX.*100 TRX/);
  await legend.click();
  await button('Déverrouiller l’échelle').click();
  await legend.filter({hasText:'par lien'}).waitFor();
  await button('Rétablir tout l’historique').click();
  await button('Filtrer par montant').click();
  await button('Wallets').click();
  const balance = page.getByRole('group',{ name:'Solde connu du wallet' });
  const volume = page.getByRole('group',{ name:'Volume observé du wallet' });
  await balance.getByLabel('Actif du filtre').selectOption(assetKey(token));
  await balance.getByLabel('Montant minimum').fill('3');
  await page.getByRole('checkbox',{name:'Volume observé du wallet'}).check();
  await volume.getByLabel('Actif du filtre').selectOption(assetKey(native));
  await volume.getByLabel('Montant minimum').fill('10');
  await volume.getByLabel('Montant maximum').fill('10');
  await button('Appliquer le filtre').click();
  await page.locator('.wallet-key small').filter({ hasText:/1 wallet/ }).waitFor();
  await page.locator('.map-result').filter({ hasText:/2 nœuds\s*·\s*1 lien/ }).waitFor();
  await button('Filtrer par montant').click();
  await page.getByRole('checkbox',{name:'Solde connu du wallet'}).uncheck();
  await button('Appliquer le filtre').click();
  await page.locator('.amount-field').getByText(/Volume = 10 TRX/).waitFor();
});

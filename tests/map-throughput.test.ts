import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import {
  control,
  createRun,
  insertEvent,
  insertNode,
  getRun,
  setStatus,
} from '../apps/server/store.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';
import { allChains, vertex, relation, nativeAsset } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';
import { visibleCurve, indexScene, visitVisible } from '../apps/web/src/map/visibility.ts';
import { layoutGraph } from '../apps/web/src/map/layout.ts';
import {
  projection,
  project,
  route,
  onCurve,
  initialCamera,
} from '../apps/web/src/map/geometry.ts';

test('viewport keeps crossing Béziers, loops, wide arrows and perspective bounds', () => {
  assert.equal(visibleCurve({ x: -100, y: 80 }, { x: 500, y: 80 }, 0, false, true, 400, 200), true);
  assert.equal(
    visibleCurve({ x: -100, y: 280 }, { x: 500, y: 280 }, 0, false, true, 400, 200),
    false,
  );
  assert.equal(
    visibleCurve({ x: 200, y: 220 }, { x: 200, y: 220 }, 0, true, false, 400, 200),
    true,
  );
  assert.equal(visibleCurve({ x: 100, y: -6 }, { x: 280, y: -6 }, 0, false, false, 400, 200), true);
  const pts = Array.from({ length: 350 }, (_, i) => ({
    ...vertex('eth', 'p' + i),
    depth: i === 0 ? 0 : 1,
  }));
  const shape = layoutGraph(
    {
      nodes: pts,
      edges: pts.slice(1).map((n, i) => ({
        from: pts[i >> 1].id,
        to: n.id,
        id: String(i),
        kind: 'transfer',
        count: 1,
      })),
      grouped: false,
      totalNodes: pts.length,
      totalEvents: pts.length - 1,
    },
    pts[0].id,
  );
  for (const orbit of [true, false]) {
    const index = indexScene(shape, orbit);
    for (let i = 0; i < 8; i++) {
      const v = projection(
        420,
        260,
        1.3,
        { ...initialCamera(), yaw: 0.6 * i, pitch: 0.16 * i, dx: 65 * i - 250, dy: -110 },
        1.7,
        orbit ? 0.32 / shape.orbitExtent : 0,
        orbit ? 1 : 1 + (i % 4),
      );
      const points = shape.nodes.map((n) => project(orbit ? n.orbit : n.point, v));
      const hits = new Set<number>();
      visitVisible(index.links, v, index.padding, (id) => hits.add(id));
      for (const [j, l] of shape.links.entries()) {
        const c = route(points[l.a], points[l.b], l.lane, l.a === l.b, orbit);
        for (let t = 0; t <= 20; t++) {
          const p = onCurve(c, t / 20);
          if (p.x >= 0 && p.x <= v.width && p.y >= 0 && p.y <= v.height) {
            assert.ok(hits.has(j));
            break;
          }
        }
      }
    }
  }
});

interface Measurements {
  points: number;
  curves: number;
  paints: number;
  layouts: number;
  rangeUpdates: number;
  discoveries: string[][];
  frames: number[];
  costs: number[];
  measuring: boolean;
  holdLayout?: boolean;
  releaseLayout?: () => void;
}
declare global {
  interface Window {
    scene: Measurements;
  }
}
const sceneNodes = Number(process.env.TRACER_SCENE_NODES ?? 1025);
const sceneDensity = process.env.TRACER_SCENE_DENSITY === 'auto' ? 'auto' : 'all';
test(
  'live flow burst coalesces money reads, keeps the layout and culls both projections',
  // The opt-in 50k scene also inserts and verifies every receipt in SQLite.
  { skip: !executablePath, timeout: Math.max(90000, sceneNodes * 5) },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'tracer-map-live-')),
      db = await database('', join(dir, 'case.sqlite')),
      api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const count = sceneNodes,
      root = vertex('eth', 'root'),
      id = await createRun(db, root);
    const points = [
      root,
      ...Array.from({ length: count - 1 }, (_, i) =>
        vertex('eth', 'peer' + String(i).padStart(6, '0')),
      ),
    ];
    const movement = (i: number, serial = i) =>
      relation(
        {
          chain: 'eth',
          tx: 'tx' + serial,
          height: serial,
          time: serial,
          index: 0,
          position: 'log/0',
          blockHash: 'b' + serial,
          source: 'Fixture',
          raw: {},
        },
        points[Math.floor((i - 1) / 8)],
        points[i],
        'transfer',
        nativeAsset('eth'),
        String(i),
      );
    await db.atomic(async (q) => {
      for (let i = 1; i < count; i++) {
        const e = movement(i);
        await insertNode(
          q,
          id,
          points[i],
          1 + Math.floor(Math.log(Math.max(1, i)) / Math.log(8)),
          e.from.id,
          e.id,
        );
        await insertEvent(q, id, e);
      }
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
    });
    const browser = await chromium.launch({
      executablePath,
      args: ['--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({
      locale: 'fr-FR',
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 840 },
    });
    await page.addInitScript(({ id, density }) => {
      localStorage.setItem('tracer.dossier', id);
      localStorage.setItem(
        'tracer.atlas.v1.' + id,
        JSON.stringify({
          version: 1,
          detail: { mode: 'full', groups: {} },
          density,
          projection: 'orbit',
          cameras: {},
        }),
      );
      const s: Measurements = {
        points: 0,
        curves: 0,
        paints: 0,
        layouts: 0,
        rangeUpdates: 0,
        discoveries: [],
        frames: [],
        costs: [],
        measuring: false,
      };
      window.scene = s;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (data, ...options: unknown[]) {
        if (data?.range && !data.graph && !data.data && !data.options) s.rangeUpdates++;
        if (data?.graph && data?.generation) {
          s.layouts++;
          // Inspect the exact nodes consumed by the worker. Large topology
          // responses can be evicted from Chromium's debugging cache.
          const newIds = data.graph.nodes
            .filter((n: { value: string }) => n.value.endsWith('-neighbor'))
            .map((n: { id: string }) => n.id);
          if (newIds.length) s.discoveries.push(newIds.sort());
          if (s.holdLayout) {
            s.releaseLayout = () => Reflect.apply(post, this, [data, ...options]);
            return;
          }
        }
        return Reflect.apply(post, this, [data, ...options]);
      };
      const gl = WebGL2RenderingContext.prototype,
        draw = gl.drawArrays,
        line = gl.drawArraysInstanced,
        raf = window.requestAnimationFrame.bind(window);
      gl.drawArrays = function (mode, first, count) {
        if (mode === this.POINTS) { s.points = count; s.paints++; }
        return draw.call(this, mode, first, count);
      };
      gl.drawArraysInstanced = function (mode, first, count, instances) {
        if (mode === this.TRIANGLE_STRIP) s.curves = instances;
        return line.call(this, mode, first, count, instances);
      };
      window.requestAnimationFrame = (cb) =>
        raf((time) => {
          const start = performance.now();
          cb(time);
          if (s.measuring) s.costs.push(performance.now() - start);
        });
    }, { id, density: sceneDensity });
    const issues: string[] = [];
    page.on('pageerror', (e) => issues.push(e.message));
    let graphReads = 0,
      flowReads = 0,
      lastRevision = 0,
      unexpectedShapes = 0,
      track = false;
    page.on('response', async (r) => {
      if (!track) return;
      if (r.url().includes('/graph?')) graphReads++;
      if (r.url().includes('/flows?')) {
        flowReads++;
        const f = await r.json();
        lastRevision = f.revision;
        if (f.topology) unexpectedShapes++;
      }
    });
    const url = await api.listen({ host: '127.0.0.1', port: 0 });
    // This fixture is a tree, with one receipt link per non-root node. In
    // Auto the counter includes bundled edges and its title reports the
    // number of projected strokes. Verify both against the actual WebGL draw.
    const overview = (nodes = count) => page.waitForFunction(({ nodes, density }) => {
      const { points, curves } = window.scene;
      if (density === 'all') return points === nodes && curves === nodes - 1;
      const title = document.querySelector<HTMLButtonElement>('.visual-groups')?.title;
      const grouped = Number(title?.split(' nœuds')[0].replace(/\s/g, '') ?? 0);
      const result = document.querySelector('.map-result')?.textContent?.replace(/\s/g, '');
      const links = result?.match(/·(\d+)(?:\/(\d+))?liens?$/);
      const strokes = document.querySelector<HTMLElement>('.map-result-links')?.title
        .replace(/\s/g, '').match(/^(\d+)tracés?àcezoom$/);
      return !!links && points > 0 && points + grouped === nodes &&
        Number(strokes?.[1] ?? links[1]) === curves && Number(links[1]) === nodes - 1 &&
        Number(links[2] ?? links[1]) === nodes - 1;
    }, { nodes, density: sceneDensity });
    await page.goto(url);
    await overview();
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await page.locator('.flow-legend').waitFor();
    const layouts = await page.evaluate(() => window.scene.layouts);
    assert.ok(layouts > 0);
    track = true;
    await page.getByRole('button', { name: 'Filtrer le spectre des flux' }).click();
    const initialRail = (await page.locator('.spectrum-rail').boundingBox())!;
    const min = page.getByRole('slider', { name: 'Couleur minimale' });
    await min.press('End');
    const result = page.locator('.map-result');
    const reading = page.locator('.spectrum-reading');
    await reading.getByText('Aucun lien dans cette plage.').waitFor();
    assert.ok(await page.getByRole('button', { name: 'Rejouer cette vue' }).isDisabled());
    await overview();
    assert.deepEqual(await page.locator('.spectrum-rail').boundingBox(), initialRail);
    for (const mode of ['Plan', 'Orbite']) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      assert.equal(await min.inputValue(), '128');
    }
    // Both handles meet at red. Drag the minimum back out to include the middle color.
    const rail = (await page.locator('.spectrum-rail').boundingBox())!;
    await page.mouse.move(rail.x + rail.width, rail.y + rail.height / 2);
    await page.mouse.down();
    await page.mouse.move(rail.x + rail.width * 0.4, rail.y + rail.height / 2, { steps: 4 });
    await page.mouse.up();
    const allLinks = (count - 1).toLocaleString('fr-FR').replace(/\s/g, '\\s');
    const separator = sceneDensity === 'auto' ? '(?:·|/)' : '·';
    await result.filter({ hasText: new RegExp(separator + '\\s*' + allLinks + ' liens$') }).waitFor();
    await reading.filter({ hasText: new RegExp(allLinks + ' liens dans le spectre') }).waitFor();
    await min.press('End');
    await reading.getByText('Aucun lien dans cette plage.').waitFor();
    assert.equal(graphReads + flowReads, 0);
    assert.ok(await page.evaluate(() => window.scene.rangeUpdates >= 3));
    track = false;
    let serial = count;
    for (const mode of ['Orbite', 'Plan']) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      await page.getByRole('button', { name: 'Vue globale', exact: true }).click();
      await overview();
      if (mode === 'Plan') await control(db, id, 'resume');
      flowReads = 0;
      graphReads = 0;
      unexpectedShapes = 0;
      track = true;
      for (let i = 0; i < 8; i++) {
        await db.atomic(async (q) => {
          await insertEvent(q, id, movement(1, serial++));
          await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
        });
        await delay(450);
      }
      await setStatus(db, id, 'paused');
      const latest = (await getRun(db, id))!.graphRevision;
      for (let i = 0; i < 100 && lastRevision !== latest; i++) await delay(60);
      track = false;
      assert.equal(lastRevision, latest);
      assert.equal(graphReads, 0);
      assert.equal(unexpectedShapes, 0);
      assert.equal(await page.evaluate(() => window.scene.layouts), layouts);
      assert.ok(flowReads > 0 && flowReads < 8, 'expected coalesced reads: ' + flowReads);
      if (mode === 'Orbite') {
        await reading.filter({ hasText: /1 lien dans le spectre/ }).waitFor();
        await overview();
        assert.equal(await min.inputValue(), '128');
        await page.getByRole('button', { name: 'Rétablir le spectre', exact: true }).click();
        await page.getByRole('button', { name: 'Filtrer le spectre des flux' }).click();
        await overview();
      }
      const before = await page.locator('.map-stage .overlay').evaluate((el) => {
        const { points, curves, paints } = window.scene;
        const rect = el.getBoundingClientRect();
        for (let i = 0; i < 10; i++)
          el.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: -190,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
              bubbles: true,
              cancelable: true,
            }),
          );
        return { points, curves, paints };
      });
      await page.waitForFunction(
        ({ count, paints }) => window.scene.paints > paints && window.scene.points < count && window.scene.curves < count - 1,
        { count, paints: before.paints },
      );
      const stats = await page.locator('.map-stage .overlay').evaluate(async (el) => {
        const s = window.scene,
          rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2,
          cy = rect.top + rect.height / 2;
        s.measuring = true;
        s.costs = [];
        s.frames = [];
        await new Promise<void>((resolve) => {
          let last = 0;
          function frame(time: number) {
            if (last) s.frames.push(time - last);
            last = time;
            el.dispatchEvent(
              new WheelEvent('wheel', {
                deltaY: s.frames.length % 2 ? -4 : 4,
                clientX: cx,
                clientY: cy,
                bubbles: true,
                cancelable: true,
              }),
            );
            if (s.frames.length < 64) requestAnimationFrame(frame);
            else resolve();
          }
          requestAnimationFrame(frame);
        });
        s.measuring = false;
        const p95 = (x: number[]) =>
          Number(x.sort((a, b) => a - b)[Math.floor(x.length * 0.95)].toFixed(2));
        return {
          points: s.points,
          curves: s.curves,
          frameP95: p95(s.frames),
          callbackP95: p95(s.costs),
        };
      });
      t.diagnostic(
        JSON.stringify({ nodes: count, mode, density: sceneDensity, overviewPoints: before.points,
          overviewCurves: before.curves, flowReads, graphReads, layoutRebuilds: 0, ...stats }),
      );
    }
    await page.evaluate(() => {
      window.scene.holdLayout = true;
    });
    const next = vertex('eth', 'new-neighbor'),
      second = vertex('eth', 'second-neighbor');
    const discoveries = [next, second].map((node) =>
      relation(movement(1, serial++).proof, root, node, 'transfer', nativeAsset('eth'), '17'),
    );
    const pin = { height: count + 100, hash: 'pin', time: count + 100 };
    const source: Adapter = {
      chain: 'eth',
      anchor: async () => pin,
      block: async () => pin,
      async history(n) {
        return { ids: n.id === root.id ? discoveries.map((e) => e.proof.tx) : [], next: null };
      },
      async transaction(tx) {
        const e = discoveries.find((e) => e.proof.tx === tx)!;
        return { proof: e.proof, events: [e] };
      },
    };
    const adapters = Object.fromEntries(allChains.map((c) => [c, source])) as Adapters;
    async function discover(node: string) {
      for (let i = 0; i < 32; i++) {
        if ((await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, node])).length)
          return;
        if (!(await tick(db, adapters))) break;
      }
      assert.fail('collector did not discover ' + node);
    }
    await control(db, id, 'resume');
    const changed = page.waitForResponse((r) => r.url().includes('/flows?') && r.ok());
    await discover(next.id);
    assert.equal(await (await changed).finished(), null);
    await page.waitForFunction((n) => window.scene.layouts > n, layouts);
    assert.deepEqual(await page.evaluate(() => window.scene.discoveries), [[next.id]]);
    // Keep a layout busy while a second structural revision arrives.
    const lastLegendVisible = await page.locator('.flow-legend').isVisible();
    const secondUpdate = page.waitForResponse((r) => r.url().includes('/flows?') && r.ok());
    await discover(second.id);
    assert.equal(await (await secondUpdate).finished(), null);
    assert.equal(await page.evaluate(() => window.scene.layouts), layouts + 1);
    await page.evaluate(() => {
      window.scene.holdLayout = false;
      window.scene.releaseLayout!();
      delete window.scene.releaseLayout;
    });
    assert.ok(
      lastLegendVisible,
      'completed flows must stay visible while the next topology is being placed',
    );
    await page.getByRole('button', { name: 'Vue globale', exact: true }).click();
    await overview(count + 2);
    assert.deepEqual(await page.evaluate(() => window.scene.discoveries), [[next.id], [next.id, second.id].sort()]);
    await page.locator('.flow-legend').waitFor();
    await control(db, id, 'pause');
    const disable = page.waitForResponse((r) => r.url().includes('/graph?') && r.ok());
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await disable;
    const totalLayouts = await page.evaluate(() => window.scene.layouts);
    // Pausing can deliver a final earlier count while the insertion commits.
    const expectedTotal = count - 1 + 16 + discoveries.length + 1;
    const nextCounts = page.waitForResponse(
      async (r) =>
        r.url().includes('/graph?') && r.ok() && (await r.json()).totalEvents === expectedTotal,
    );
    await db.atomic(async (q) => {
      await insertEvent(q, id, movement(1, serial++));
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
    });
    const delta = await (await nextCounts).json();
    assert.ok(delta.counts && !delta.nodes);
    assert.equal(delta.totalEvents, expectedTotal);
    assert.equal(await page.evaluate(() => window.scene.layouts), totalLayouts);
    assert.deepEqual(issues, []);
  },
);

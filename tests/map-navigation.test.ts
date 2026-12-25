import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser } from 'playwright';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from '../apps/server/app.ts';
import { database, type Conn } from '../apps/server/db.ts';
import { createRun, insertNode, insertEvent } from '../apps/server/store.ts';
import { relation, vertex, type Graph, type Vertex, type NodeType } from '../packages/core/model.ts';
import { describeGroups, mapGroupId, type MapDetail } from '../packages/core/map-view.ts';
import { layoutGraph, visibleGraph } from '../apps/web/src/map/layout.ts';
import { executablePath, screenPoint } from './browser-support.ts';
import { verifyPartialMap } from './partial-map-fixture.ts';

test('SQLite · dépliage partiel, variations et classements distincts par actif', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyPartialMap(db);
  } finally {
    await db.close();
  }
});

async function fixture() {
  const db = await database('', ':memory:'),
    api = app(db);
  const root = vertex('tron', 'racine'),
    id = await createRun(db, root, {}, 'Quatre groupes TRON', true),
    base = '/api/v1/runs/' + id;
  const first: Vertex[] = [],
    leaves: Vertex[] = [];
  let seq = 0;
  async function add(q: Conn, value: string, type: NodeType, depth: number, parent: Vertex) {
    const n = vertex('tron', value, type);
    const proof = {
      chain: 'tron' as const,
      tx: 'transaction-' + ++seq,
      height: seq,
      time: seq,
      index: 1,
      source: 'Exemple',
      position: 'log/0',
      blockHash: 'bloc',
      raw: {},
    };
    const e =
      seq % 3 === 0 ? relation(proof, n, parent, 'transfer') : relation(proof, parent, n, 'call');
    await insertNode(q, id, n, depth, parent.id, e.id);
    await insertEvent(q, id, e);
    return n;
  }
  await db.atomic(async (q) => {
    for (let i = 0; i < 28; i++)
      first.push(await add(q, 'parent-' + i, i < 24 ? 'address' : 'contract', 1, root));
    for (let i = 0; i < 391; i++)
      leaves.push(await add(q, 'wallet-' + String(9999 - i), 'address', 2, first[i % 28]));
  });
  async function grow() {
    await db.atomic(async (q) => {
      for (let i = 391; i < 600; i++)
        leaves.push(await add(q, 'wallet-' + String(9999 - i), 'address', 2, first[i % 28]));
      for (let i = 0; i < 3; i++) await add(q, 'script-' + i, 'script', 2, first[1]);
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
    });
  }
  const read = async (detail: MapDetail) => {
    const params = new URLSearchParams({ mode: detail.mode, groups: JSON.stringify(detail.groups) });
    if (detail.pin) params.set('pin', detail.pin);
    if (detail.near) params.set('near', detail.near);
    const response = await api.inject(base + '/graph?' + params);
    assert.equal(response.statusCode, 200, response.body.slice(0, 150));
    return response.json<Graph>();
  };
  return {
    api,
    db,
    base,
    root,
    id,
    first,
    leaves,
    grow,
    add,
    read,
    close: async () => {
      await api.close();
      await db.close();
    },
  };
}
const bucket = 'group:tron:2:address',
  compact: MapDetail = { mode: 'compact', groups: {} },
  auto: MapDetail = { mode: 'auto', groups: {} };

test('Dépliage progressif · reprise après erreur, pause et un seul retour à la vue initiale', {
  skip: !executablePath, timeout: 75000,
}, async t => {
  const f = await fixture();
  t.after(f.close);
  await f.db.atomic(async q => {
    for (let i = 0; i < 2200; i++) await f.add(q, 'dense-' + i, 'address', 2, f.first[i % 20]);
  });
  const url = await f.api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce' });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), f.id);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const requests: string[] = [];
  let release!: () => void;
  let retried!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const retry = new Promise<void>(resolve => { retried = resolve; });
  let releaseCancel!: () => void, cancelling!: () => void;
  const pendingRequest = new Promise<void>(resolve => { cancelling = resolve; });
  const cancelGate = new Promise<void>(resolve => { releaseCancel = resolve; });
  await page.route('**/graph?*', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('groups')) {
      requests.push(url.searchParams.get('groups')!);
      if (requests.length === 2) return route.fulfill({ status: 503, json: { message: 'Interruption simulée' } });
      if (requests.length === 3) { retried(); await wait; }
      if (requests.length === 5) { cancelling(); await cancelGate; }
    }
    return route.continue();
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const progress = page.locator('.nav-progress');
  await button('Navigateur').click();
  const result = page.locator('.map-result');
  await result.filter({ hasText: '420 nœuds' }).waitFor();
  assert.match(await result.locator('.map-folded').innerText(), /\+\s*1\s/);
  await button('Tout déplier').click();
  await progress.getByRole('alert').waitFor();
  const summary = page.locator('.map-summary b').first();
  const count = async () => Number((await summary.innerText()).replace(/\s/g, ''));
  assert.equal(await count(), 1444);
  await button('Fermer le navigateur').click();
  await progress.getByRole('button', { name: 'Réessayer' }).click();
  await retry;
  assert.equal(requests[2], requests[1]);
  await button('Suspendre le dépliage').click();
  release();
  await button('Reprendre le dépliage').waitFor();
  assert.equal(await count(), 1444);
  await button('Reprendre le dépliage').click();
  await progress.waitFor({ state: 'hidden' });
  assert.equal(await count(), 2620);
  assert.equal(await result.locator('.map-folded').count(), 0);
  await button('Navigateur').click();
  await button('Vue précédente').click();
  await summary.filter({ hasText: '420' }).waitFor();
  assert.equal(await count(), 420);
  assert.equal(requests.length, 4);
  await button('Tout déplier').click();
  await pendingRequest;
  await progress.getByRole('button', { name: 'Annuler' }).click();
  releaseCancel();
  await progress.waitFor({ state: 'hidden' });
  assert.equal(await count(), 420);
  await button('Vue suivante').click();
  await summary.filter({ hasText: /2\s*620/ }).waitFor();
  assert.equal(await count(), 2620);
});
test('un dossier SQLite existant reçoit un ordre stable, y compris pour un collecteur déjà démarré', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracer-map-order-')),
    file = join(dir, 'case.sqlite');
  let db = await database('', file);
  try {
    const root = vertex('tron', 'racine'),
      id = await createRun(db, root, {}, 'Migration', true);
    await db.atomic(async (q) => {
      await q.rows('DROP TRIGGER nodes_map_order_insert');
      await q.rows('DROP INDEX nodes_map_order');
      await q.rows('DROP INDEX nodes_parent_order');
      await q.rows('DROP VIEW atlas_node_records');
      await q.rows('DROP VIEW node_records');
      await q.rows('ALTER TABLE nodes DROP COLUMN map_order');
      await insertNode(q, id, vertex('tron', 'avant'), 1, root.id);
    });
    await db.close();
    db = await database('', file);
    await db.atomic((q) => insertNode(q, id, vertex('tron', 'après'), 1, root.id));
    const rows = await db.rows('SELECT value,map_order FROM nodes WHERE run=$1 ORDER BY map_order', [
      id,
    ]);
    assert.deepEqual(
      rows.map((n) => n.value),
      ['racine', 'avant', 'après'],
    );
    assert.ok(rows.every((n) => n.map_order > 0));
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('420 → 632 nœuds, ordre stable, projections mixtes, voisins, directions et conservation de chaque preuve', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const before = await f.read(auto);
  assert.equal(before.nodes.length, 420);
  await f.grow();
  const whole = await f.read({ mode: 'full', groups: {} }),
    oldest = await f.read(auto);
  assert.equal(whole.nodes.length, 632);
  assert.deepEqual(
    oldest.nodes
      .filter((n) => !n.count)
      .map((n) => n.id)
      .sort(),
    before.nodes.map((n) => n.id).sort(),
  );
  const hidden = whole.nodes.find((n) => n.id === f.leaves[599].id)!;
  const isolated = await f.api.inject(
    f.base + '/graph?mode=path&focus=' + encodeURIComponent(hidden.id),
  );
  assert.equal(isolated.statusCode, 200);
  for (const n of isolated.json<Graph>().nodes)
    assert.equal(n.orbitSlot, whole.nodes.find((other) => other.id === n.id)!.orbitSlot);
  const mixed = await f.read({ ...compact, groups: { [bucket]: 80 }, pin: hidden.id });
  const groups = describeGroups(mixed.nodes, f.root.id);
  assert.deepEqual(
    groups.map((g) => g.total).sort((a, b) => a - b),
    [3, 4, 24, 600],
  );
  assert.equal(groups.find((g) => g.id === bucket)?.shown, 81);
  assert.equal(mixed.nodes.find((n) => n.id === bucket)?.count, 519);
  const visible = new Set(mixed.nodes.filter((n) => !n.count).map((n) => n.id));
  const projected = new Map(whole.nodes.map((n) => [n.id, visible.has(n.id) ? n.id : mapGroupId(n)]));
  const treeLayout = layoutGraph(mixed, f.root.id);
  const tree = visibleGraph(treeLayout, '', f.root.id, false, true);
  for (const n of mixed.nodes.filter((n) => n.count)) {
    const parents = new Set(
      whole.nodes
        .filter((m) => projected.get(m.id) === n.id && m.parent)
        .map((m) => projected.get(m.parent!)!),
    );
    parents.delete(n.id);
    assert.deepEqual(n.groupParents ?? [], [...parents].sort());
    for (const p of parents)
      assert.ok(
        tree.links.some(
          (l) =>
            l.groupParent &&
            [l.data.from, l.data.to].includes(p) &&
            [l.data.from, l.data.to].includes(n.id),
        ),
      );
  }
  const key = (a: string, b: string, kind: string) => [a, b, kind].join('/');
  const expected = new Map<string, number>(),
    evidence = new Map(whole.edges.map((e) => [e.eventId, e]));
  for (const e of whole.edges) {
    const k = key(projected.get(e.from)!, projected.get(e.to)!, e.kind);
    expected.set(k, (expected.get(k) ?? 0) + e.count);
  }
  assert.equal(mixed.edges.length, expected.size);
  for (const e of mixed.edges) {
    assert.equal(e.count, expected.get(key(e.from, e.to, e.kind)));
    const raw = evidence.get(e.eventId)!;
    assert.equal(projected.get(raw.from), e.from);
    assert.equal(projected.get(raw.to), e.to);
  }
  const adjacent = await f.read({ ...compact, near: f.first[1].id });
  const individuals = new Set(adjacent.nodes.filter((n) => !n.count).map((n) => n.id));
  for (const edge of whole.edges)
    if (edge.from === f.first[1].id || edge.to === f.first[1].id)
      assert.ok(individuals.has(edge.from) && individuals.has(edge.to));
  assert.ok(individuals.size < 60);
  await f.db.atomic((q) => f.add(q, '000-new', 'address', 2, f.first[0]));
  const next = await f.read({ ...compact, groups: { [bucket]: 80 }, pin: hidden.id });
  assert.deepEqual(
    [...visible].sort(),
    next.nodes
      .filter((n) => !n.count)
      .map((n) => n.id)
      .sort(),
  );
  assert.equal(next.nodes.find((n) => n.id === bucket)?.count, 520);
  assert.equal(
    (
      await f.api.inject(
        f.base + '/graph?mode=compact&groups=' + encodeURIComponent('{"group:unlisted:1:address":-1}'),
      )
    ).statusCode,
    400,
  );
});

test('un chemin interrompu conserve la vraie racine, sans créer de relation', async (t) => {
  const f = await fixture();
  t.after(f.close);
  const detached = vertex('tron', 'adresse-sans-parent');
  await f.db.atomic((q) => insertNode(q, f.id, detached, 2, 'parent-absent', 'événement-absent'));
  const res = await f.api.inject(f.base + '/graph?mode=path&focus=' + encodeURIComponent(detached.id));
  assert.equal(res.statusCode, 200);
  const data = res.json<Graph>(),
    l = layoutGraph(data, f.root.id);
  assert.equal(l.nodes[l.root].data.id, f.root.id);
  assert.equal(data.nodes.length, 2);
  assert.equal(data.edges.length, 0);
  assert.equal(visibleGraph(l, '', detached.id, false).outsideRoot, 1);
});
test(
  'Chromium trace la filiation au-delà de 850 liens sur WebGL et sur Canvas',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const f = await fixture();
    let browser: Browser | undefined;
    t.after(async () => {
      await browser?.close();
      await f.close();
    });
    await f.db.atomic(async (q) => {
      for (let i = 0; i < 500; i++) await f.add(q, 'dense-' + i, 'address', 1, f.root);
    });
    const data = await f.read({ mode: 'full', groups: {} });
    assert.equal(data.nodes.length, 920);
    assert.equal(data.edges.length, 919);
    const url = await f.api.listen({ host: '127.0.0.1', port: 0 });
    browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce' });
    await page.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
      const gpu = WebGL2RenderingContext.prototype,
        draw = gpu.drawArraysInstanced;
      gpu.drawArraysInstanced = function (mode, start, count, instances) {
        if (mode === this.TRIANGLE_STRIP && this.canvas instanceof HTMLCanvasElement)
          this.canvas.dataset.drawnEdges = String(instances);
        return draw.call(this, mode, start, count, instances);
      };
      const cpu = CanvasRenderingContext2D.prototype,
        clear = cpu.clearRect,
        curve = cpu.bezierCurveTo;
      let edges = 0;
      cpu.clearRect = function (...args) {
        if (this.canvas.classList.contains('overlay')) edges = 0;
        return clear.apply(this, args);
      };
      cpu.bezierCurveTo = function (...args) {
        if (this.canvas.classList.contains('overlay')) edges++;
        return curve.apply(this, args);
      };
      Object.defineProperty(window, 'drawnCanvasEdges', { get: () => edges });
    }, f.id);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Navigateur', exact: true }).click();
    await page.getByRole('button', { name: 'Tout déplier', exact: true }).click();
    await page.getByRole('button', { name: 'Types de liens' }).click();
    assert.ok(await page.getByRole('radio', { name: 'Auto', exact: true }).isChecked());
    await page.getByRole('radio', { name: 'Complet', exact: true }).check();
    await page.keyboard.press('Escape');
    await page.locator('canvas.surface[data-drawn-edges="919"]').waitFor();
    await page.getByRole('button', { name: 'Filtres de la carte' }).click();
    await page.getByRole('button', { name: 'Arbre de découverte' }).click();
    await page.locator('.map-result').filter({ hasText: '920 nœuds · 919 liens' }).waitFor();
    await page
      .locator('canvas.surface')
      .evaluate((el) =>
        (el as HTMLCanvasElement)
          .getContext('webgl2')!
          .getExtension('WEBGL_lose_context')!
          .loseContext(),
      );
    await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
    await page.waitForFunction(() => Reflect.get(window, 'drawnCanvasEdges') === 919);
  },
);

function probeVisualGroups(id: string) {
  localStorage.setItem('tracer.dossier', id);
  const cpu = CanvasRenderingContext2D.prototype;
  const clear = cpu.clearRect, fill = cpu.fillText, arc = cpu.arc;
  const move = cpu.moveTo, curve = cpu.bezierCurveTo;
  let start = [0, 0];
  const curves: number[][] = [];
  Reflect.set(window, 'overlayCurves', curves);
  cpu.moveTo = function (x, y) {
    if (this.canvas.classList.contains('overlay')) start = [x, y];
    return move.call(this, x, y);
  };
  cpu.bezierCurveTo = function (...args) {
    if (this.canvas.classList.contains('overlay')) curves.push([...start, ...args]);
    return curve.apply(this, args);
  };
  cpu.clearRect = function (...args) {
    if (this.canvas.classList.contains('overlay')) {
      curves.length = 0;
      delete this.canvas.dataset.marker;
      delete this.canvas.dataset.ring;
      delete this.canvas.dataset.lastRing;
    }
    return clear.apply(this, args);
  };
  cpu.fillText = function (text, x, y, ...rest) {
    if (this.canvas.classList.contains('overlay') && /^\d+$/.test(text) && this.font.startsWith('600 11px'))
      this.canvas.dataset.marker ??= JSON.stringify({ x, y, count: Number(text) });
    return fill.call(this, text, x, y, ...rest);
  };
  cpu.arc = function (x, y, radius, ...rest) {
    if (this.canvas.classList.contains('overlay') && radius === 2.8) {
      const position = JSON.stringify({ x, y });
      this.canvas.dataset.ring ??= position;
      this.canvas.dataset.lastRing = position;
    }
    return arc.call(this, x, y, radius, ...rest);
  };
  const gpu = WebGL2RenderingContext.prototype, draw = gpu.drawArrays;
  gpu.drawArrays = function (...args) {
    if (this.canvas instanceof HTMLCanvasElement && args[0] === this.POINTS)
      this.canvas.dataset.draws = String(Number(this.canvas.dataset.draws ?? 0) + 1);
    return draw.apply(this, args);
  };
}

test('Navigation dense · tracés allégés pendant le geste, rétablis au repos dans WebGL et Canvas', {
  skip: !executablePath, timeout: 45000,
}, async t => {
  const f = await fixture();
  t.after(f.close);
  await f.db.atomic(async q => {
    const n = f.leaves.length;
    for (let i = 0; i < 5 * n; i++) {
      const proof = { chain: 'tron' as const, tx: 'cross-' + i, height: 1000 + i, time: 1000 + i,
        index: 1, source: 'Exemple', position: 'log/0', blockHash: 'bloc', raw: {} };
      await insertEvent(q, f.id, relation(proof, f.leaves[i % n], f.leaves[(i + 1 + Math.floor(i / n)) % n],
        i % 2 ? 'call' : 'transfer'));
    }
  });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(9000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(probeVisualGroups, f.id);
  await page.addInitScript(id => {
    localStorage.setItem('tracer.atlas.v1.' + id, JSON.stringify({
      version: 1, detail: { mode: 'full', groups: {} }, density: 'auto', projection: 'orbit', cameras: {},
    }));
    const gl = WebGL2RenderingContext.prototype, draw = gl.drawArraysInstanced;
    gl.drawArraysInstanced = function (...args) {
      if (this.canvas instanceof HTMLCanvasElement && args[0] === this.TRIANGLE_STRIP)
        this.canvas.dataset.strokes = String(args[3]);
      return draw.apply(this, args);
    };
  }, f.id);
  await page.goto(await f.api.listen({ host: '127.0.0.1', port: 0 }));
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const surface = page.locator('canvas.surface'), overlay = page.locator('canvas.overlay');
  const idle = () => page.locator('.map-stage[data-motion="idle"]').waitFor();
  const strokes = () => page.evaluate(() => document.querySelector<HTMLElement>('.map-stage')!.dataset.renderer === 'webgl2'
    ? Number(document.querySelector<HTMLCanvasElement>('canvas.surface')!.dataset.strokes)
    : Number(Reflect.get(window, 'overlayCurves').length));
  const gesture = () => overlay.evaluate(async el => {
    const area = document.querySelector('.map-window')!.getBoundingClientRect();
    const stage = document.querySelector<HTMLElement>('.map-stage')!;
    const frames = [];
    for (const deltaY of [-10, 10]) {
      el.dispatchEvent(new WheelEvent('wheel', { clientX: area.x + area.width / 2, clientY: area.y + area.height / 2,
        deltaY, bubbles: true, cancelable: true }));
      await new Promise(resolve => requestAnimationFrame(resolve));
      frames.push({ state: stage.dataset.motion, strokes: stage.dataset.renderer === 'webgl2'
        ? Number(document.querySelector<HTMLCanvasElement>('canvas.surface')!.dataset.strokes)
        : Number(Reflect.get(window, 'overlayCurves').length) });
    }
    return frames;
  });
  const check = async () => {
    await idle();
    const before = await strokes(), counts = await page.locator('.map-result').innerText();
    assert.ok(before > 800, String(before));
    for (const frame of await gesture()) {
      assert.equal(frame.state, 'navigating');
      assert.ok(frame.strokes > 0 && frame.strokes < before * .7, JSON.stringify({ before, frame }));
    }
    assert.equal(await page.locator('.map-result').innerText(), counts);
    await idle();
    assert.equal(await strokes(), before);
    assert.equal(await page.locator('.map-result').innerText(), counts);
  };
  await page.waitForFunction(() => Number(document.querySelector<HTMLCanvasElement>('canvas.surface')?.dataset.strokes) > 800);
  await check();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await check();
  const box = (await page.locator('.map-window').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 55, box.y + box.height / 2 + 12);
  await page.locator('.map-stage[data-motion="navigating"]').waitFor();
  await page.mouse.up();
  await idle();
  assert.ok(await strokes() > 800);
  await page.mouse.move(1, 1);
  await surface.evaluate(el =>
    (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
  await page.waitForFunction(() => Reflect.get(window, 'overlayCurves').length > 800);
  await check();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await check();
  await btn('Types de liens').click();
  const relations = page.getByRole('radio', { name: 'Relations', exact: true });
  await gesture();
  await relations.check();
  await idle();
  assert.ok(await strokes() > 0 && await strokes() <= 419);
  for (const frame of await gesture()) assert.equal(frame.state, 'idle');
  await page.getByRole('radio', { name: 'Les deux', exact: true }).check();
  await page.getByRole('radio', { name: 'Complet', exact: true }).check();
  await page.waitForFunction(() => Reflect.get(window, 'overlayCurves').length === 2374);
  for (const frame of await gesture()) assert.equal(frame.state, 'idle');
  assert.deepEqual(errors, []);
});

for (const mode of ['orbit', 'relations', 'chronology']) test(mode + ' · les effectifs sont facultatifs, sans recalcul du graphe ni perte de navigation', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const f = await fixture();
  t.after(f.close);
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce' });
  page.setDefaultTimeout(7500);
  await page.addInitScript(probeVisualGroups, f.id);
  await page.goto(await f.api.listen({ host: '127.0.0.1', port: 0 }));
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const counts = btn('Effectifs des groupes'), groups = btn('Parcourir les groupes visuels');
  const overlay = page.locator('canvas.overlay'), surface = page.locator('canvas.surface');
  // The synthesis paints larger groups first. Sample actual pixels, including
  // the green channel of the turquoise core, with both rendering backends.
  const checkScale = async () => {
    const [largest, smallest] = await overlay.evaluate(el => {
      const canvas = el as HTMLCanvasElement, ctx = canvas.getContext('2d')!;
      return [canvas.dataset.ring, canvas.dataset.lastRing].map(raw => {
        const { x, y } = JSON.parse(raw!);
        const p = ctx.getTransform().transformPoint({ x, y });
        return ctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data[1];
      });
    });
    assert.ok(largest > smallest + 45, 'Contraste des points de groupe : ' + largest + ' / ' + smallest);
  };
  const layout = page.getByRole('combobox', { name: 'Disposition du plan' });
  const ready = async () => {
    if (mode === 'chronology') await page.locator('.map-time-key').getByText('Première activité observée').waitFor();
    await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    if (mode === 'orbit') assert.equal(await btn('Orbite').getAttribute('aria-pressed'), 'true');
    else assert.equal(await layout.inputValue(), mode);
  };
  if (mode !== 'orbit') {
    await btn('Plan').click();
    await layout.selectOption(mode);
  }
  await ready();
  for (let i = 0; i < 5; i++) await overlay.press('-');
  // The keyboard handler schedules a paint. Read the hit target from the final zoom level.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.locator('canvas.overlay[data-ring]').waitFor();
  assert.equal(await counts.getAttribute('aria-pressed'), 'false');
  assert.equal(await overlay.getAttribute('data-marker'), null);
  await checkScale();
  const hint = page.locator('.map-group-hint[data-anchored]');
  const position = JSON.parse((await overlay.getAttribute('data-ring'))!);
  const beforeHover = await surface.getAttribute('data-draws');
  await overlay.hover({ position });
  await hint.filter({ hasText: 'nœuds regroupés' }).waitFor();
  const count = Number(await hint.locator('strong').textContent());
  assert.ok(count >= 3);
  assert.match(await hint.innerText(), /Zoomez pour voir le détail/);
  // WebGL keeps its base frame intact. Every highlighted curve on the overlay
  // must start or end at the actual dot and never at a hidden member.
  await page.waitForFunction(() => Reflect.get(window, 'overlayCurves').length > 0);
  const incident: number[][] = await page.evaluate(() => Reflect.get(window, 'overlayCurves'));
  const touches = (edge: number[], p: { x: number; y: number }) =>
    [0, 6].some(i => Math.hypot(edge[i] - p.x, edge[i + 1] - p.y) < .01);
  assert.ok(incident.every(edge => touches(edge, position)));
  assert.ok(await page.locator('.map-result-links[title*="tracé"]').isVisible());
  const canvasBox = (await overlay.boundingBox())!, box = (await hint.boundingBox())!;
  const x = canvasBox.x + position.x, y = canvasBox.y + position.y;
  const distance = Math.hypot(Math.max(box.x - x, x - box.x - box.width, 0),
    Math.max(box.y - y, y - box.y - box.height, 0));
  assert.ok(distance > 5 && distance < 35, 'Le nombre doit rester près du repère sans le recouvrir');
  assert.equal(await surface.getAttribute('data-draws'), beforeHover);
  assert.equal(await counts.getAttribute('aria-pressed'), 'false');
  assert.equal(await overlay.getAttribute('data-marker'), null);
  if (mode === 'relations') {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = incident[0];
    const midpoint = { x: (x0 + 3 * x1 + 3 * x2 + x3) / 8, y: (y0 + 3 * y1 + 3 * y2 + y3) / 8 };
    await overlay.hover({ position: midpoint });
    await hint.waitFor({ state: 'hidden' });
    assert.notEqual(await overlay.evaluate(el => getComputedStyle(el).cursor), 'pointer');
    await overlay.click({ position: midpoint });
    assert.equal(await page.locator('.inspection-panel:visible, .pair-sheet:visible, dialog[open]').count(), 0);
  }
  await overlay.click({ position });
  const dialog = page.getByRole('dialog', { name: 'Nœuds regroupés à ce zoom' });
  await dialog.waitFor();
  assert.equal(await dialog.getByRole('status').textContent(), count + ' / ' + count + ' nœuds');
  await hint.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await btn('Libellés').click();
  await page.locator('canvas.overlay[data-ring]').waitFor();
  const totals = await groups.getAttribute('title');
  const draws = await surface.getAttribute('data-draws');
  assert.ok(totals && draws);
  await page.keyboard.press('ArrowRight');
  assert.ok(await counts.evaluate(b => b === document.activeElement));
  await page.keyboard.press('Space');
  await page.locator('canvas.overlay[data-marker]').waitFor();
  assert.equal(await btn('Libellés').getAttribute('aria-pressed'), 'false');
  assert.equal(await groups.getAttribute('title'), totals);
  assert.equal(await surface.getAttribute('data-draws'), draws);
  await page.reload();
  await ready();
  await page.locator('canvas.overlay[data-marker]').waitFor();
  assert.equal(await counts.getAttribute('aria-pressed'), 'true');
  await btn('Nœuds').click();
  assert.ok(await counts.isDisabled());
  await btn('Nœuds').click();
  assert.equal(await counts.getAttribute('aria-pressed'), 'true');
  await surface.evaluate(el =>
    (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
  await page.locator('canvas.overlay[data-marker]').waitFor();
  await counts.click();
  await page.locator('canvas.overlay[data-ring]').waitFor();
  assert.equal(await overlay.getAttribute('data-marker'), null);
  // With both labels and permanent counts off, the fallback renderer still reports the group.
  await checkScale();
  const fallbackPosition = JSON.parse((await overlay.getAttribute('data-ring'))!);
  const baseCurves: number[][] = await page.evaluate(() => Reflect.get(window, 'overlayCurves'));
  assert.ok(baseCurves.some(edge => touches(edge, fallbackPosition)));
  await overlay.hover({ position: fallbackPosition });
  await hint.waitFor();
  await page.waitForFunction(n => Reflect.get(window, 'overlayCurves').length > n, baseCurves.length);
  const focusedCurves: number[][] = await page.evaluate(() => Reflect.get(window, 'overlayCurves'));
  assert.ok(focusedCurves.slice(baseCurves.length).every(edge => touches(edge, fallbackPosition)));
  assert.ok(Number(await hint.locator('strong').textContent()) >= 3);
  await page.mouse.move(0, 0);
  await hint.waitFor({ state: 'hidden' });
  await groups.press('Enter');
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  // Re-evaluate the group under a stationary mouse as its members separate.
  await overlay.hover({ position: JSON.parse((await overlay.getAttribute('data-ring'))!) });
  await hint.waitFor();
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -600);
  await groups.waitFor({ state: 'hidden' });
  await hint.waitFor({ state: 'hidden' });
  await btn(mode === 'orbit' ? 'Plan' : 'Orbite').click();
  assert.equal(await counts.getAttribute('aria-pressed'), 'false');
});

test('Groupes visuels · parcourir, cadrer et choisir le même nœud dans WebGL et Canvas', {
  skip: !executablePath, timeout: 60000,
}, async t => {
  const f = await fixture();
  t.after(f.close);
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on('pageerror', err => { errors.push(err.message); });
  await page.addInitScript(probeVisualGroups, f.id);
  await page.goto(await f.api.listen({ host: '127.0.0.1', port: 0 }));
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.locator('canvas.overlay');
  const dialog = page.getByRole('dialog', { name: 'Nœuds regroupés à ce zoom' });
  const marker = async () => {
    await page.locator('canvas.overlay[data-marker]').waitFor();
    return JSON.parse((await canvas.getAttribute('data-marker'))!) as { x: number; y: number; count: number };
  };
  const labels = () => dialog.locator('li button small').allTextContents();
  await btn('Plan').click();
  await btn('Vue globale').click();
  await page.locator('.map-result').filter({ hasText: '420 nœuds' }).waitFor();
  await btn('Parcourir les groupes visuels').waitFor();
  await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  assert.equal(await canvas.getAttribute('data-marker'), null);
  await btn('Effectifs des groupes').click();
  const point = await marker();
  const badgeHint = page.locator('.map-hint').filter({ hasText: 'nœuds regroupés' });
  await canvas.hover({ position: { x: point.x, y: point.y } });
  await badgeHint.waitFor();
  assert.equal(await badgeHint.locator('strong').textContent(), String(point.count));
  await canvas.press('Home');
  await badgeHint.waitFor({ state: 'hidden' });
  await canvas.click({ position: { x: point.x, y: point.y } });
  await dialog.waitFor();
  const members = await labels();
  assert.ok(members.length >= 3);
  assert.match((await dialog.getByRole('status').textContent())!, new RegExp('^' + point.count + ' / ' + point.count + ' '));
  const wallet = members[0].split(' · ')[1];
  await dialog.getByRole('searchbox').fill(wallet);
  assert.equal((await labels()).length, 1);
  await btn('Cadrer les résultats').click();
  await dialog.waitFor({ state: 'hidden' });
  await btn('Vue globale').click();
  await page.locator('canvas.surface').evaluate(el =>
    (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"]').waitFor();
  const fallback = await marker();
  await canvas.click({ position: { x: fallback.x, y: fallback.y } });
  await dialog.waitFor();
  assert.deepEqual(await labels(), members);
  await page.keyboard.press('Escape');
  await btn('Types de liens').click();
  await page.getByRole('radio', { name: 'Complet', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.locator('.map-result').filter({ hasText: /420 nœuds · 419 liens/ }).waitFor();
  assert.equal(await btn('Parcourir les groupes visuels').count(), 0);
  await btn('Types de liens').click();
  await page.getByRole('radio', { name: 'Auto', exact: true }).check();
  await page.keyboard.press('Escape');
  await btn('Parcourir les groupes visuels').press('Enter');
  await dialog.getByRole('searchbox').fill(wallet);
  await dialog.getByRole('listitem').getByRole('button').click();
  await page.locator('.inspection-panel').getByText(wallet, { exact: true }).first().waitFor();
  const search = page.locator('.atlas-locator input');
  await search.fill('wallet-');
  await btn('Voir tous les nœuds correspondants').click();
  const nodes = page.locator('.node-table');
  await nodes.locator('tbody tr').first().waitFor();
  assert.equal(await nodes.getByRole('textbox').first().inputValue(), 'wallet-');
  assert.ok(await nodes.locator('tbody tr').count() > 8);
  assert.deepEqual(errors, []);
});
test(
  'Chromium déplie au zoom et au clic, navigue dans les groupes, localise un portefeuille replié et conserve la vue',
  { skip: !executablePath, timeout: 60000 },
  async (t) => {
    const f = await fixture();
    let browser: Browser | undefined;
    t.after(async () => {
      await browser?.close();
      await f.close();
    });
    const address = await f.api.listen({ host: '127.0.0.1', port: 0 });
    browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({
        locale: 'fr-FR',
        viewport: { width: 1500, height: 950 },
        hasTouch: true,
        reducedMotion: 'reduce',
      }),
      errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), f.id);
    await page.goto(address, { waitUntil: 'domcontentloaded' });
    const region = page.getByRole('region', { name: 'Carte tridimensionnelle des relations' }),
      nav = page.getByRole('complementary', { name: 'Navigateur de la carte' });
    const summary = (n: number, total = 632) =>
      page
        .locator('.map-summary')
        .filter({ hasText: new RegExp('^' + n + ' / ' + total + ' nœuds individuels') })
        .waitFor();
    const idle = () => page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
    const navigator = () => page.getByRole('button', { name: 'Navigateur', exact: true }).click();
    await page.getByText('420 nœuds').waitFor();
    await idle();
    const original = await page.locator('canvas.surface').elementHandle();
    await f.grow();
    await summary(420);
    await idle();
    const surface = page.locator('canvas.surface'),
      origin = { x: 0, y: 0, z: 0 };
    const beforePan = await screenPoint(surface, origin);
    await page.locator('canvas.map-mini').click({ position: { x: 13, y: 14 } });
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    const afterPan = await screenPoint(surface, origin);
    assert.ok(Math.hypot(afterPan.x - beforePan.x, afterPan.y - beforePan.y) > 5);
    await region.getByRole('button', { name: 'Vue globale' }).click();
    await navigator();
    await nav.getByRole('button', { name: 'Tout regrouper', exact: true }).click();
    await summary(1);
    await navigator();
    const collapsed = layoutGraph(await f.read(compact), f.root.id);
    async function aim(id: string) {
      await idle();
      await page.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const point = await screenPoint(
        page.locator('canvas.surface'),
        collapsed.nodes[collapsed.index.get(id)!].orbit,
      );
      await page.locator('canvas.overlay').hover({ position: point });
      await page.locator('.map-hint').filter({ hasText: 'pour déplier' }).waitFor();
      return point;
    }
    await aim(bucket);
    await page.mouse.wheel(0, -340);
    await summary(81);
    await navigator();
    const contracts = nav.getByRole('group', { name: 'TRON · contrats · niveau 1' });
    await contracts.getByRole('button', { name: 'Déplier 4' }).click();
    await summary(85);
    await nav.getByRole('button', { name: 'Vue précédente' }).click();
    await summary(81);
    await nav.getByRole('button', { name: 'Vue suivante' }).click();
    await summary(85);
    const group = nav.getByRole('group', { name: 'TRON · adresses · niveau 2' });
    await group.getByRole('button', { name: 'Tout le groupe' }).click();
    await summary(605);
    await group.getByRole('button', { name: 'Replier' }).click();
    await summary(5);
    await nav.getByRole('button', { name: 'Tout regrouper', exact: true }).click();
    await summary(1);
    await navigator();
    const p = await aim('group:tron:1:address');
    await page.locator('canvas.overlay').click({ position: p });
    await summary(25);
    await navigator();
    await nav.getByRole('button', { name: 'Tout déplier', exact: true }).click();
    await summary(632);
    await nav.getByRole('button', { name: 'Tout regrouper', exact: true }).click();
    await summary(1);
    await page
      .getByRole('combobox', { name: 'Localiser une adresse dans la carte' })
      .fill(f.leaves[599].value);
    await page.getByRole('option', { name: new RegExp(f.leaves[599].value) }).click();
    await summary(2);
    await page.getByRole('button', { name: 'Activité', exact: true }).click();
    await page.locator('.map-events>button').first().click();
    await page.getByRole('heading', { name: 'Preuve de la relation' }).waitFor();
    await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
    await page.getByRole('button', { name: 'Filtres de la carte' }).click();
    await page.getByRole('button', { name: 'Liens directs', exact: true }).click();
    await region.locator('.map-result').filter({ hasText: '2 nœuds · 1 lien' }).waitFor();
    await page.getByRole('button', { name: 'Liens directs', exact: true }).click();
    await summary(2);
    assert.equal(
      await page.evaluate((el) => el === document.querySelector('canvas.surface'), original),
      true,
    );
    await region.getByRole('button', { name: 'Autorisation', exact: true }).click();
    await region.getByText('Aucune relation de ce type dans cette vue.').waitFor();
    await page.keyboard.press('Escape');
    await region.getByRole('button', { name: 'Voir le chemin de découverte' }).click();
    await region.getByText('Chemin isolé', { exact: true }).waitFor();
    await region.locator('.map-result').filter({ hasText: '3 nœuds · 2 liens' }).waitFor();
    await page.getByRole('button', { name: 'Filtres de la carte' }).click();
    assert.equal(
      await region.getByRole('button', { name: 'Tout', exact: true }).getAttribute('aria-pressed'),
      'true',
    );
    await region.getByRole('button', { name: 'Vue globale', exact: true }).click();
    await summary(2);
    await group.getByRole('button', { name: 'Tout le groupe' }).click();
    await summary(601);
    await page.reload();
    await summary(601);
    await navigator();
    const large = region;
    const screenshots = process.env.TRACER_SCREENSHOTS;
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await idle();
      await page.screenshot({ path: join(screenshots, 'navigation-groupes.png') });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await large.getByRole('button', { name: 'Tout regrouper', exact: true }).click();
    await summary(1);
    await navigator();
    await idle();
    const map = large.locator('canvas.overlay');
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    const point = await screenPoint(
      large.locator('canvas.surface'),
      collapsed.nodes[collapsed.index.get(bucket)!].orbit,
    );
    const box = (await map.boundingBox())!,
      cx = box.x + point.x,
      cy = box.y + point.y;
    const cdp = await page.context().newCDPSession(page);
    await map.hover({ position: point });
    await large.locator('.map-hint').filter({ hasText: '600 adresses' }).waitFor();
    const touches = (r: number) => [
      { x: cx - r, y: cy, id: 1 },
      { x: cx + r, y: cy, id: 2 },
    ];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touches(12) });
    for (const radius of [16, 22, 30])
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touches(radius) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await summary(81);
    await navigator();
    await group.getByRole('button', { name: 'Lister les membres dans la table' }).click();
    await page.getByLabel('Rechercher un nœud').fill(f.leaves[599].value);
    await page.locator('.node-table tbody button').click();
    await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
    await summary(82);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  },
);

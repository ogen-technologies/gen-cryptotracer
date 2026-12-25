import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { database } from '../apps/server/db.ts';
import { compactPairs } from '../apps/server/atlas-facts.ts';
import { createRun, control, getRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { capacities, claimJobs } from '../apps/server/jobs.ts';
import { replayPauseReason } from '../packages/core/supervision.ts';
import { app } from '../apps/server/app.ts';
import { vertex, relation, nativeAsset } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';

test('a proof, a bridge arrival and a transaction node each start replay at their own movement',
  { skip: !executablePath, timeout: 120000 }, async t => {
    const db = await database('', ':memory:'), api = app(db);
    t.after(async () => { await api.close(); await db.close(); });
    const root = vertex('eth', '0xanchor', 'transaction');
    const [a, b, c] = ['Alice', 'Bob', 'Carol'].map(v => vertex('eth', v));
    const d = vertex('sol', 'Recipient');
    const id = await createRun(db, root, {}, 'Relecture ciblée');
    const start = Date.UTC(2025, 0, 1), hour = 3600000;
    const proof = (tx: string, position: string, delta: number, index: number) => ({
      chain: 'eth' as const, tx, position, index, height: 100 + delta, time: start + delta * hour,
      blockHash: 'block' + delta, source: 'Fixture', raw: {},
    });
    const event = (tx: string, pos: string, delta: number, index: number) =>
      relation(proof(tx, pos, delta, index), a, b, 'transfer', nativeAsset('eth'), '10000');
    const first = event(root.value, 'log/1', 0, 2), anchor = event(root.value, 'log/2', 0, 2);
    const bridge = relation(proof('depart', 'send', 1, 0), c, d, 'bridge');
    bridge.counterpart = { ...proof('Receive', 'arrival', 2, 0), chain: 'sol' };
    const rows = [event('older', '', -1, 0), event('before', '', 0, 1), first, anchor,
      event(root.value, 'log/12', 0, 2), bridge, event('latest', '', 3, 0)];
    await db.atomic(async q => {
      for (const n of [a, b, c, d]) await insertNode(q, id, n, 1, root.id);
      for (const r of rows) await insertEvent(q, id, r);
    });
    const url = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1440, height: 960 } });
    const errors: string[] = [], captures: URL[] = [], holds: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (r.url().includes('/flows/replay?')) captures.push(new URL(r.url()));
      if (r.url().includes('/replay-holds/')) holds.push(r.url().split('/').at(-1)!);
    });
    await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), id);
    await page.goto(url);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const openEvidence = async (id: string) => {
      await button('Journal').click();
      await button('Voir la preuve ' + id).click();
    };
    const inspector = page.locator('.evidence-content');
    const stopAtStart = async (total: number) => {
      await button('Mettre en pause').click();
      if (await button('Revenir au départ').isEnabled()) await button('Revenir au départ').click();
      await page.locator('.moment-proof').filter({ hasText: '1 / ' + total + ' ·' }).waitFor();
      assert.ok(await button('Mouvement précédent').isDisabled());
    };
    const release = () => page.waitForResponse(r => r.url().endsWith('/release') && r.ok());
    await openEvidence(anchor.id);
    assert.equal(await button('Flux').getAttribute('aria-pressed'), 'false');
    await inspector.getByRole('button', { name: 'Rejouer depuis cette transaction' }).click();
    await stopAtStart(5);
    assert.equal(await button('Flux').getAttribute('aria-pressed'), 'true');
    assert.equal((await getRun(db, id))?.reason, replayPauseReason);
    assert.equal(captures.at(-1)?.searchParams.get('startAt'), String(start));
    await button('Mouvement suivant').click();
    await page.locator('.moment-proof button').click();
    await inspector.getByText('log/12', { exact: true }).waitFor();
    await button('Revenir au départ').click();
    await page.locator('.moment-proof button').click();
    await inspector.getByText('log/2', { exact: true }).waitFor();
    await inspector.getByRole('button', { name: 'Rejouer depuis cette transaction' }).click();
    await stopAtStart(5);
    assert.equal(holds.filter(s => s === 'acquire').length, 1);
    assert.equal(holds.includes('release'), false);
    await Promise.all([release(), button('Quitter la relecture').click()]);
    assert.equal((await getRun(db, id))?.status, 'running');
    await openEvidence(bridge.id);
    await button('Rejouer depuis le départ du pont').click();
    await stopAtStart(3);
    await page.locator('.moment-proof button').filter({ hasText: 'Départ du pont' }).waitFor();
    await button('Rejouer depuis la réception · Solana').click();
    await stopAtStart(2);
    await page.locator('.replay-origin').filter({ hasText: 'Solana · Receive' }).waitFor();
    assert.equal(captures.at(-1)?.searchParams.get('startAt'), String(start + 2 * hour));
    await page.locator('.moment-proof button').filter({ hasText: 'Réception du pont' }).click();
    await Promise.all([release(), button('Quitter la relecture').click()]);
    await button('Rejouer depuis la sélection').click();
    await stopAtStart(2);
    await Promise.all([release(), button('Quitter la relecture').click()]);
    // Amount mode excludes this non-monetary bridge even though other transfers are available.
    await page.getByLabel('Mesure des liens').selectOption('volume');
    await page.getByLabel('Actif des flux').selectOption({ index: 1 });
    await Promise.all([release(), button('Rejouer depuis la sélection').click()]);
    await page.getByRole('alert').filter({ hasText: 'Aucun mouvement daté de cette sélection' }).waitFor();
    assert.equal((await getRun(db, id))?.status, 'running');
    await page.getByLabel('Mesure des liens').selectOption('transactions');
    await button('Période').click();
    await page.getByRole('slider', { name: 'Début de la période' }).press('End');
    const before = captures.length;
    await button('Rejouer depuis la sélection').click();
    await page.getByText('Cette transaction est hors de la période choisie.', { exact: true }).waitFor();
    assert.equal(captures.length, before);
    await button('Rétablir tout l’historique').click();
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Inspection').click();
    await button('Rejouer depuis cette transaction').click();
    await stopAtStart(6);
    assert.equal(await page.locator('.inspection-panel').isVisible(), false);
    await page.locator('.moment-proof button').click();
    await inspector.getByText('log/1', { exact: true }).waitFor();
    await button('Fermer l’inspection').click();
    await Promise.all([release(), button('Quitter la relecture').click()]);
    await page.getByLabel('Point de départ de la relecture').selectOption('period');
    await button('Rejouer cette vue').click();
    await page.locator('.moment-proof').filter({ hasText: '/ 8 ·' }).waitFor();
    assert.equal(captures.at(-1)?.searchParams.has('startAt'), false);
    assert.deepEqual(errors, []);
  });

test(
  'UTC replay suspends active collection, preserves evidence navigation and restores the original state',
  { skip: !executablePath, timeout: 240000 },
  async (t) => {
    const count = Number(process.env.TRACER_REPLAY_NODES ?? 180),
      size = Number(process.env.TRACER_REPLAY_EVENTS ?? 384);
    const dir = await mkdtemp(join(tmpdir(), 'tracer-flow-ui-')),
      file = join(dir, 'case.sqlite');
    const db = await database('', file),
      api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const points = Array.from({ length: count }, (_, i) => vertex('tron', 'participant-' + i));
    const id = await createRun(db, points[0], {}),
      asset = nativeAsset('tron');
    const start = Date.UTC(2025, 0, 1),
      dt = 3600000;
    const sql = new DatabaseSync(file);
    sql.exec('BEGIN');
    const node = sql.prepare(
      "INSERT INTO nodes(run,id,chain,value,type,depth,parent,via) VALUES(?,?,'tron',?,'address',?,?,?)",
    );
    const event = sql.prepare(
      "INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES(?,?,?,?,'transfer',?,?,?,?,?,'contract/0',?)",
    );
    for (let i = 0; i < size; i++) {
      const next = (i % (count - 1)) + 1,
        from = points[Math.floor((next - 1) / 8)],
        to = points[next];
      const proof = {
        chain: 'tron' as const,
        tx: 'tx' + i,
        index: 0,
        height: i + 1,
        time: start + dt * i,
        blockHash: 'block' + i,
        position: 'contract/0',
        source: 'Fixture',
        raw: {},
      };
      const e = relation(proof, from, to, 'transfer', asset, String(1000 + (i % 3)));
      if (i < count - 1)
        node.run(id, to.id, to.value, 1 + Math.floor(Math.log(next) / Math.log(8)), from.id, e.id);
      event.run(
        id,
        e.id,
        from.id,
        to.id,
        asset.id,
        e.amount!,
        proof.time,
        proof.height,
        proof.tx,
        JSON.stringify(e),
      );
    }
    sql
      .prepare(
        'UPDATE runs SET event_count=?,node_count=?,graph_revision=?,structure_revision=? WHERE id=?',
      )
      .run(size, count, count + size, count, id);
    sql.exec('COMMIT;ANALYZE');
    sql.close();
    while (await db.atomic((q) => compactPairs(q, 'sqlite', id, 512))) {}
    const server = await api.listen({ host: '127.0.0.1', port: 0 });
    const browser = await chromium.launch({
      executablePath,
      args: ['--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1440, height: 960 } });
    const failures: string[] = [],
      reads: string[] = [];
    page.on('pageerror', (e) => failures.push(e.message));
    page.on('request', (r) => {
      if (/\/flows(?:[/?]|$)|\/graph[?]/.test(r.url())) reads.push(r.url());
    });
    const capturedReasons: string[] = [];
    let breakCapture = false;
    await page.route('**/flows/replay?*', async (route) => {
      const run = (await getRun(db, id))!;
      capturedReasons.push(run.status + '/' + run.reason);
      if (breakCapture) await route.fulfill({ status: 503, body: '' });
      else await route.continue();
    });
    const released = () => page.waitForResponse(r => r.url().endsWith('/release') && r.ok());
    await page.addInitScript((id) => {
      localStorage.setItem('tracer.dossier', id);
      if (!localStorage.getItem('tracer.atlas.v1.' + id)) localStorage.setItem(
        'tracer.atlas.v1.' + id,
        JSON.stringify({
          version: 1,
          projection: 'plan',
          detail: { mode: 'full', groups: {} },
          cameras: {},
        }),
      );
      const probe = { layouts: 0 };
      Object.assign(window, { flowProbe: probe });
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = new Proxy(post, {
        apply(method, worker, args) {
          if (args[0]?.graph) probe.layouts++;
          return Reflect.apply(method, worker, args);
        },
      });
    }, id);
    await page.goto(server);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Flux').click();
    await button('Période').click();
    const after = page.getByRole('slider', { name: 'Début de la période' });
    await after.waitFor();
    if (size > 7 * 24 + 1) {
      await button('7 jours').click();
      const last = start + (size - 1) * dt;
      assert.equal(Number(await after.inputValue()), last - 7 * 24 * dt);
      assert.equal(Number(await page.getByRole('slider', { name: 'Fin de la période' }).inputValue()), last);
      await button('Rétablir tout l’historique').click();
    }
    let time = performance.now();
    await after.press('End');
    await page
      .locator('.map-result')
      .filter({ hasText: /2 nœuds · 1 lien$/ })
      .waitFor();
    const filterMs = Math.round(performance.now() - time);
    const finished = released();
    await button('Rejouer cette vue').click();
    await page
      .locator('.moment-proof')
      .filter({ hasText: /1 \/ 1/ })
      .waitFor();
    await finished;
    assert.deepEqual(capturedReasons, ['paused/' + replayPauseReason]);
    assert.equal((await getRun(db, id))?.status, 'running');
    await button('Mouvement précédent').click();
    await page
      .locator('.map-result')
      .filter({ hasText: /0 nœuds · 0 liens/ })
      .waitFor();
    await button('Mouvement suivant').click();
    await page.locator('.moment-proof button').click();
    await page.locator('.inspection-panel').waitFor();
    await button('Fermer l’inspection').click();
    await button('Quitter la relecture').click();
    await button('Période').click();
    await button('Rétablir tout l’historique').click();
    await button('Période').click();
    await page.locator('.flow-legend').waitFor();
    // Let a collector commit after the click, while the browser is still showing an older frame.
    const [lease] = await claimJobs(db, 1, capacities(1));
    assert.ok(lease);
    const late = vertex('tron', 'discovered-before-pause');
    let publish = true;
    await page.route('**/replay-holds/*/acquire', async route => {
      if (publish) {
        publish = false;
        const proof = { chain: 'tron' as const, tx: 'late', index: 0, height: size + 1,
          time: start + dt * size, blockHash: 'late-block', position: 'contract/0', source: 'Fixture', raw: {} };
        const transfer = relation(proof, points[0], late, 'transfer', asset, '1001');
        await db.atomic(async q => {
          await insertNode(q, id, late, 1, points[0].id, transfer.id);
          await insertEvent(q, id, transfer);
          await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
        });
      }
      await route.continue();
    });
    time = performance.now();
    await button('Rejouer cette vue').click();
    const scrub = page.getByRole('slider', { name: 'Position dans la relecture' });
    await scrub.waitFor({ timeout: 90000 });
    await page.getByText('Collecte suspendue jusqu’à la fin de la relecture.').waitFor();
    assert.equal((await getRun(db, id))?.reason, replayPauseReason);
    await page.locator('.exploration-trigger').getByText('Relecture chronologique en cours').waitFor();
    assert.equal(Number(await scrub.getAttribute('max')), start + dt * size);
    assert.deepEqual(await claimJobs(db, 1, capacities(1)), []);
    assert.equal((await db.rows('SELECT token FROM jobs WHERE run=$1 AND id=$2', [id, lease.id]))[0].token, null);
    const captureMs = Math.round(performance.now() - time);
    const numLayouts = () =>
      page.evaluate(
        () => (window as unknown as { flowProbe: { layouts: number } }).flowProbe.layouts,
      );
    const layouts = await numLayouts(),
      before = reads.length;
    // A profile may update independently of discovery. Its SSE revision must not reset playback.
    await db.atomic(async q => {
      await q.rows("UPDATE nodes SET label='Public name' WHERE run=$1 AND id=$2", [id, late.id]);
      await q.rows('UPDATE runs SET revision=revision+1,graph_revision=graph_revision+1,structure_revision=structure_revision+1 WHERE id=$1', [id]);
    });
    await page.getByText('Le dossier a évolué. Relancez la relecture pour intégrer les nouvelles preuves.').waitFor();
    assert.ok(await button('Mettre en pause').isVisible());
    const display = page.getByRole('toolbar', { name: 'Affichage de la carte' });
    const nodes = display.getByRole('button', { name: 'Nœuds', exact: true });
    const links = display.getByRole('button', { name: 'Liens', exact: true });
    const labels = display.getByRole('button', { name: 'Libellés', exact: true });
    await nodes.click();
    await links.click();
    await page.getByText('Nœuds et liens masqués').waitFor();
    assert.ok(await labels.isDisabled());
    assert.ok(await scrub.isVisible());
    await links.click();
    await nodes.click();
    await labels.click();
    await page
      .getByRole('combobox', { name: 'Rythme de lecture' })
      .selectOption({ label: 'Compact' });
    await page
      .getByRole('combobox', { name: 'Vitesse de lecture' })
      .selectOption({ label: '×0.5' });
    const metrics = [];
    for (const mode of ['Orbite', 'Plan']) {
      await button(mode).click();
      await scrub.evaluate((node) => {
        const slider = node as HTMLInputElement;
        slider.value = String(Number(slider.min) + (Number(slider.max) - Number(slider.min)) / 2);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await button('Lire la chronologie').click();
      const timing = await page.evaluate(async () => {
        const area = document.querySelector('.map-window')!.getBoundingClientRect();
        const canvas = document.querySelector('.overlay')!;
        async function sample(zoom: boolean) {
          const frames: number[] = [];
          let last = performance.now();
          for (let i = 0; i < 36; i++) {
            const now = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
            if (i > 1) frames.push(now - last);
            last = now;
            if (zoom)
              canvas.dispatchEvent(
                new WheelEvent('wheel', {
                  clientX: area.x + area.width / 2,
                  clientY: area.y + area.height / 2,
                  deltaY: i % 2 ? 4 : -4,
                  bubbles: true,
                  cancelable: true,
                }),
              );
          }
          frames.sort((a, b) => a - b);
          return Math.round(frames[Math.floor(frames.length * 0.95)]);
        }
        return { playP95ms: await sample(false), zoomP95ms: await sample(true) };
      });
      metrics.push({ mode, ...timing });
    }
    const reachedEnd = released();
    await scrub.press('End');
    await reachedEnd;
    assert.equal((await getRun(db, id))?.status, 'running');
    await page
      .locator('.moment-proof')
      .filter({ hasText: /mouvements/ })
      .waitFor();
    assert.equal(await numLayouts(), layouts);
    assert.deepEqual(reads.slice(before), []);
    await page.setViewportSize({ width: 390, height: 844 });
    const box = await page.locator('.flow-player').boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391);
    const toolbar = await display.boundingBox();
    assert.ok(toolbar && box.y + box.height <= toolbar.y + 1);
    assert.equal(await labels.getAttribute('aria-pressed'), 'false');
    await button('Quitter la relecture').click();
    await button('Période').click();
    await page.getByLabel('Du (UTC)', { exact: true }).waitFor();
    await page.reload();
    await labels.waitFor();
    assert.equal(await labels.getAttribute('aria-pressed'), 'false');
    await button('Flux').click();
    await button('Rejouer cette vue').click();
    await button('Mettre en pause').click();
    await button('Mouvement suivant').click();
    await page.locator('.moment-proof button').click();
    await page.locator('.inspection-panel').waitFor();
    assert.equal((await getRun(db, id))?.reason, replayPauseReason);
    await button('Fermer l’inspection').click();
    const closed = released();
    await button('Quitter la relecture').click();
    await closed;
    assert.equal((await getRun(db, id))?.status, 'running');

    breakCapture = true;
    const failed = released();
    await button('Rejouer cette vue').click();
    await failed;
    await page.locator('.flow-toolbar [role=alert]').waitFor();
    assert.equal((await getRun(db, id))?.status, 'running');
    breakCapture = false;
    await control(db, id, 'pause');
    await button('Rejouer cette vue').click();
    await scrub.waitFor();
    const alreadyPaused = released();
    await button('Quitter la relecture').click();
    await alreadyPaused;
    assert.equal(capturedReasons.at(-1), 'paused/');
    assert.ok(capturedReasons.slice(0, -1).every(reason => reason === 'paused/' + replayPauseReason));
    assert.equal((await getRun(db, id))?.status, 'paused');
    // At the blue end only the least frequent pairs are replayed. The live map retains every edge.
    const weights = await db.rows('SELECT COUNT(DISTINCT tx) AS weight FROM events WHERE run=$1 GROUP BY a,b ORDER BY weight', [id]);
    const least = Number(weights[0].weight);
    const matching = weights.filter(row => Number(row.weight) === least).length;
    await button('Filtrer le spectre des flux').click();
    await page.getByRole('slider', { name: 'Couleur maximale' }).press('Home');
    const spectrum = page.locator('.spectrum-reading');
    await spectrum.getByText(/liens? dans le spectre/).waitFor();
    assert.ok((await page.locator('.map-result').innerText()).includes(weights.length.toLocaleString('fr-FR') + ' liens'));
    await button('Rejouer cette vue').click();
    await scrub.waitFor();
    await scrub.press('End');
    const moves = (matching * least).toLocaleString('fr-FR');
    await page.locator('.moment-proof').filter({ hasText: moves + ' / ' + moves }).waitFor();
    await button('Quitter la relecture').click();
    assert.equal((await getRun(db, id))?.status, 'paused');
    assert.deepEqual(failures, []);
    t.diagnostic(
      JSON.stringify({
        nodes: count,
        events: size,
        filterMs,
        captureMs,
        metrics,
        readsDuringPlayback: 0,
        layoutRebuilds: 0,
      }),
    );
  },
);

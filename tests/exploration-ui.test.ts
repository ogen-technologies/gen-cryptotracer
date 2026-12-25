import { createAtlas } from '../apps/server/atlas-storage.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { control, createRun, getRun, insertEvent } from '../apps/server/store.ts';
import { nativeAsset, relation, short, vertex } from '../packages/core/model.ts';
import { executablePath } from './browser-support.ts';

test(
  'English manual controls add isolated addresses and transactions, then open a documented connection',
  { skip: !executablePath, timeout: 35000 },
  async (t) => {
    const db = await database('', ':memory:'),
      api = app(db);
    t.after(async () => {
      await api.close();
      await db.close();
    });
    const source = vertex('eth', '0x' + '1'.repeat(40)),
      other = vertex('eth', '0x' + '2'.repeat(40)),
      tx = vertex('eth', '0x' + 'f'.repeat(64), 'transaction');
    const id = await createRun(
      db,
      source,
      { explorationMode: 'manual' },
      'Manual investigation',
      false,
      0,
    );
    const browser = await chromium.launch({
      executablePath,
      args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
    const issues: string[] = [];
    page.on('pageerror', (err) => issues.push(err.message));
    await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
    await page.goto(await api.listen({ host: '127.0.0.1', port: 0 }));
    const mark = page.locator('.atlas-brand img');
    assert.equal(
      await mark.evaluate(async (image) => {
        const el = image as HTMLImageElement;
        await el.decode();
        return el.naturalWidth;
      }),
      168,
    );
    const favicon = await page.locator('link[rel="icon"]').getAttribute('href');
    assert.equal(
      (await page.request.get(new URL(favicon!, page.url()).href)).headers()['content-type'],
      'image/png',
    );
    const controls = page.getByRole('button', { name: /^Exploration ·/ });
    const pause = page.getByRole('button', { name: 'Pause exploration', exact: true });
    const resume = page.getByRole('button', { name: 'Resume exploration', exact: true });
    assert.equal(await pause.or(resume).count(), 0, 'Manual case is waiting for its first branch');
    await controls.click();
    const dialog = page.getByRole('region', { name: 'Exploration', exact: true });
    assert.equal(
      await dialog
        .getByRole('button', { name: 'Manual', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    await dialog.getByRole('tab', { name: 'Branches' }).click();
    for (const n of [other, tx]) {
      await dialog.getByLabel('Add a collection entry').fill(n.value);
      await dialog.getByLabel('Network and type').selectOption(n.id);
      const saved = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/seeds'),
      );
      await dialog.getByRole('button', { name: 'Add only' }).click();
      assert.ok((await saved).ok());
    }
    assert.equal((await getRun(db, id))?.status, 'waiting');
    const connect = dialog.getByRole('button', { name: 'Find a connection' });
    await connect.click();
    await dialog.getByText('No connection is documented in this case.').waitFor();
    const proof = relation(
      {
        chain: 'eth',
        tx: tx.value,
        blockHash: 'fixture',
        height: 4,
        time: 1000,
        position: 'log/0',
        index: 0,
        source: 'Fixture',
        raw: {},
      },
      source,
      other,
      'transfer',
      nativeAsset('eth'),
      '900',
    );
    await db.atomic(async (q) => {
      await insertEvent(q, id, proof);
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
    });
    const evidence = dialog.getByRole('listitem').getByRole('button');
    await evidence.first().waitFor();
    assert.ok((await evidence.first().innerText()).includes(short(source.value)));
    if (process.env.TRACER_SCREENSHOTS) {
      await page.setViewportSize({ width: 1360, height: 1130 });
      await dialog.getByRole('tabpanel').evaluate((el) => { el.scrollTop = 0; });
      await page.screenshot({
        path: join(process.env.TRACER_SCREENSHOTS, 'exploration-controls.png'),
      });
    }
    const requested = page.waitForRequest((r) => r.url().includes('/evidence?'));
    await evidence.first().click();
    await requested;
    await page.getByRole('button', { name: 'Back to exploration', exact: true }).click();
    await dialog
      .locator('.cv-row')
      .filter({ hasText: short(other.value) })
      .getByRole('button', { name: 'Locate', exact: true })
      .click();
    await page.getByLabel('Expansion depth').fill('2');
    const grant = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/branches/explore'),
    );
    await page.getByRole('button', { name: 'Extend from this node' }).click();
    assert.ok((await grant).ok());
    const [scope] = await db.rows(
      'SELECT depth FROM exploration_requests WHERE run=$1 AND node=$2',
      [id, other.id],
    );
    assert.equal(scope?.depth, 2);
    const refresh = page.locator('.branch-refresh');
    await refresh.locator('summary').click();
    await refresh.getByRole('button', { name: 'Re-read full history' }).waitFor();
    await refresh.getByLabel('Periodic monitoring').selectOption('15');
    await refresh.getByRole('button', { name: 'Save monitoring' }).click();
    await refresh.getByText('Monitoring saved.').waitFor();
    assert.equal((await db.rows('SELECT minutes FROM branch_updates WHERE run=$1 AND node=$2', [id, other.id]))[0].minutes, 15);
    const [queued] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/branches/refresh')),
      refresh.getByRole('button', { name: 'Check for new activity' }).click(),
    ]);
    assert.equal(queued.status(), 202);
    assert.ok((await queued.json()).queued >= 1);
    const [full] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/branches/refresh')),
      refresh.getByRole('button', { name: 'Re-read full history' }).click(),
    ]);
    assert.equal(full.request().postDataJSON().mode,'full');
    assert.ok((await full.json()).queued >= 1);
    await refresh.locator('summary').click();
    await pause.click();
    await resume.waitFor();
    assert.equal((await getRun(db, id))?.status, 'paused');
    assert.equal(await dialog.isVisible(), false);
    await resume.click();
    await pause.waitFor();
    assert.equal((await getRun(db, id))?.status, 'running');
    assert.equal(await dialog.isVisible(), false);
    await controls.click();
    await dialog.getByRole('tab', { name: 'Overview' }).click();
    const changed = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/mode'),
    );
    await page.getByRole('button', { name: 'Automatic', exact: true }).click();
    assert.ok((await changed).ok());
    assert.equal((await getRun(db, id))?.options.explorationMode, 'auto');
    await dialog.getByRole('button', { name: 'Edit case limits' }).click();
    const limits = page.getByRole('dialog');
    await limits.getByLabel('Depth', { exact: true }).fill('5');
    const applied = page.waitForResponse((r) => r.url().endsWith('/actions/limits'));
    await limits.getByRole('button', { name: 'Apply', exact: true }).click();
    assert.ok((await applied).ok());
    assert.equal((await getRun(db, id))?.options.maxDepth, 5);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.atlas-workspace[data-compact=true]').waitFor();
    if (!(await dialog.isVisible())) await controls.click();
    await dialog.getByRole('tab', { name: 'Coverage' }).click();
    const bounds = await dialog.boundingBox();
    assert.deepEqual(bounds, { x: 0, y: 0, width: 390, height: 844 });
    await dialog.getByRole('button', { name: 'Back to the map' }).click();
    await controls.click();
    assert.equal(
      await dialog.getByRole('tab', { name: 'Coverage' }).getAttribute('aria-selected'),
      'true',
    );
    await dialog.getByRole('button', { name: 'Create a case with a different scope' }).click();
    const settings = page.getByRole('dialog');
    await settings.getByRole('combobox').selectOption('in');
    const copied = page.waitForResponse((r) => r.url().endsWith('/fork'));
    await settings.getByRole('button', { name: 'Create the new case' }).click();
    const fork = await (await copied).json();
    assert.equal(fork.root.id, source.id);
    assert.equal(fork.options.direction, 'in');
    assert.equal((await getRun(db, id))?.events, 1);

    await page.getByRole('button',{name:'Create a project',exact:true}).click();
    await page.getByLabel('Project name').fill('Manual investigation');
    await page.getByRole('button',{name:'Create project',exact:true}).click();
    await page.getByRole('button',{name:'Add a primary node',exact:true}).click();
    const create = page.getByRole('dialog');
    await create.getByLabel('Exploration mode').selectOption('manual');
    assert.equal(await create.getByLabel('Initial depth').inputValue(), '1');
    await create.getByLabel('Add only', { exact: true }).check();
    await create.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button',{name:'Add a primary node',exact:true}).click();
    assert.equal(await create.getByLabel('Initial depth').inputValue(), '1');
    assert.equal(await create.getByLabel('Explore from this identifier').isChecked(), true);
    assert.deepEqual(issues, []);
  },
);

test('une bascule retardée laisse les autres points libres et le direct confirme la pause', {
  skip: !executablePath, timeout: 30000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const project = 'mode-switching';
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Investigation',1)", [project]);
  await createAtlas(db, project);
  const a = await createRun(db, vertex('eth', '0x' + '1'.repeat(40)), { explorationMode: 'manual' }, 'Alpha', false, 0, project);
  const b = await createRun(db, vertex('eth', '0x' + '2'.repeat(40)), {}, 'Beta', false, 1, project);
  await control(db, a, 'pause');
  const browser = await chromium.launch({ executablePath, args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ project, a }) => {
    localStorage.setItem('tracer.project', project);
    localStorage.setItem('tracer.dossier', a);
    localStorage.setItem('tracer.targets.' + project, JSON.stringify([a]));
  }, { project, a });
  let release!: () => void, finish!: () => void;
  const beforePost = new Promise<void>(resolve => { release = resolve; });
  const beforeResponse = new Promise<void>(resolve => { finish = resolve; });
  let request: unknown;
  await page.route('**/runs/' + a + '/mode', async route => {
    request = route.request().postDataJSON();
    await beforePost;
    const response = await route.fetch();
    await beforeResponse;
    await route.fulfill({ response }).catch(() => {});
  });
  const panel = page.locator('.exploration-panel');
  try {
    await page.goto(await api.listen({ host: '127.0.0.1', port: 0 }));
    await page.locator('.exploration-trigger').click();
    await panel.getByRole('button', { name: 'Automatique', exact: true }).click();
    await panel.getByText('Enregistrement du mode…').waitFor();
    assert.equal(await panel.locator('.cv-switch button').first().isDisabled(), true);
    if (process.env.TRACER_SCREENSHOTS)
      await panel.screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'mode-saving.png') });
    await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
    const modal = page.getByRole('dialog');
    await modal.getByText('Enregistrement du mode…').waitFor();
    assert.equal(await modal.getByRole('button', { name: 'Reprendre l’exploration Alpha' }).isDisabled(), true);
    await modal.getByRole('button', { name: 'Mettre l’exploration en pause Beta' }).click();
    await modal.getByRole('button', { name: 'Reprendre l’exploration Beta' }).waitFor();
    assert.equal((await getRun(db, b))?.status, 'paused');
    assert.deepEqual(request, { mode: 'auto', expectedMode: 'manual' });
    release();
    await modal.getByText('Mode enregistré').waitFor();
    await modal.getByRole('button', { name: 'Détails de collecte · Alpha' }).click();
    await panel.locator('.cv-state').getByText(/Automatique\s*·\s*En pause/).waitFor();
    const resume = panel.getByRole('button', { name: 'Reprendre', exact: true });
    assert.equal(await resume.isEnabled(), true);
    assert.equal((await getRun(db, a))?.status, 'paused');
    finish();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.atlas-workspace[data-compact=true]').waitFor();
    if (!(await panel.isVisible())) await page.locator('.exploration-trigger').click();
    await resume.waitFor();
    if (process.env.TRACER_SCREENSHOTS)
      await panel.screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'mode-paused.png') });
    await resume.click();
    await panel.getByRole('button', { name: 'Mettre en pause' }).waitFor();
    assert.equal((await getRun(db, a))?.status, 'running');
    assert.deepEqual(errors, []);
  } finally { release(); finish(); }
});

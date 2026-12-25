import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { chromium, type Locator } from 'playwright';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { createRun } from '../apps/server/store.ts';
import { vertex } from '../packages/core/model.ts';
import type { ArchiveManifest, ExportJob } from '../packages/core/archive.ts';
import { executablePath } from './browser-support.ts';
import { denseProject } from './dense-project-fixture.ts';

const options = { skip: !executablePath && 'Chromium absent', timeout: 90000 };

async function checkFolderLayout(dialog: Locator) {
  const measured = await dialog.evaluate(el => {
    const body = el.querySelector<HTMLElement>('.folders-body')!;
    const choices = [...el.querySelectorAll<HTMLInputElement>('input[type=radio], input[type=checkbox]')];
    return {
      overflow: Math.max(el.scrollWidth - el.clientWidth, body.scrollWidth - body.clientWidth),
      aligned: choices.length > 0 && choices.every(input => {
        const box = input.getBoundingClientRect();
        const label = input.labels![0].querySelector('span')!.getBoundingClientRect();
        const gap = label.left - box.right;
        return box.width >= 12 && box.width <= 24 && gap >= 3 && gap <= 14 &&
          Math.abs(box.top + box.height / 2 - label.top - label.height / 2) <= 2;
      }),
    };
  });
  assert.deepEqual(measured, { overflow: 0, aligned: true });
}

test('Ouvrir deux projets, conserver une sélection dans le tiroir et limiter les références montées', options, async t => {
  const db = await database('', ':memory:'), api = app(db), browser = await chromium.launch({ executablePath });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); });
  const dense = await denseProject(db), other = (await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Autre projet' } })).json();
  const base = '/api/v1/projects/' + dense.project;
  await createRun(db, vertex('tron', 'primary-ref'), {}, 'Source témoin', false, 1, dense.project);
  const origin = await api.listen({ host: '127.0.0.1', port: 0 });
  const page = await browser.newPage({ locale: 'fr-FR' }); page.setDefaultTimeout(7500);
  await page.addInitScript(id => { if (!localStorage.getItem('tracer.project')) localStorage.setItem('tracer.project', id); }, dense.project);
  await page.goto(origin);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dock = (name: string) => page.locator('.drawer-toggle[data-tab="' + name + '"]');
  await dock('nodes').click(); const node = page.locator('.node-table tbody input').first(); await node.check();
  await dock('journal').click(); const event = page.locator('.dock-bottom tbody input').first(); await event.check();
  await dock('nodes').click(); assert.equal(await node.isChecked(), true);
  const download = page.waitForEvent('download'); await button('Exporter la sélection (1)').click();
  const selected = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  assert.equal(selected.length, 1); assert.ok(selected[0].id);
  await dock('journal').click(); assert.equal(await event.isChecked(), true); await button('Fermer le tiroir').click();
  await button('Dossiers d’enquête').click();
  const group = page.getByRole('group', { name: 'A', exact: true });
  const refs = page.locator('dialog details input[type=checkbox]');
  assert.equal(await refs.count(), 0); await group.locator('summary').click(); await refs.first().waitFor(); assert.equal(await refs.count(), 1);
  const folderDialog = page.getByRole('dialog', { name: 'Dossiers d’enquête' });
  for (const [width, height] of [[1280, 800], [651, 458], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await checkFolderLayout(folderDialog);
  }
  await group.locator('summary').click(); await refs.first().waitFor({ state: 'detached' });
  let reads = 0;
  page.on('request', r => { if (new URL(r.url()).pathname === base && r.method() === 'GET') reads++; });
  const longName = 'Source-' + '0123456789'.repeat(10);
  await page.getByLabel('Nom du dossier').fill(longName); await button('Créer le dossier').click();
  await page.getByRole('group', { name: longName }).waitFor(); assert.equal(reads, 1);
  await checkFolderLayout(folderDialog);
  await button('Renommer ' + longName).click();
  assert.equal(await page.getByLabel('Nom du dossier').evaluate(el => document.activeElement === el), true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Escape');
  await button('Ouvrir un projet').click();
  let release!: () => void, seen!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), intercepted = new Promise<void>(resolve => { seen = resolve; });
  const delayed = '**/api/v1/projects/' + other.id;
  await page.route(delayed, async route => { seen(); await gate; await route.continue().catch(() => {}); }, { times: 1 });
  await page.locator('dialog .case-row').filter({ hasText: 'Autre projet' }).click(); await intercepted;
  await page.locator('dialog .case-row').filter({ hasText: 'Densité' }).click(); await page.locator('dialog').waitFor({ state: 'detached' });
  release(); await page.unrouteAll({ behavior: 'wait' });
  assert.equal(await button('Ouvrir un projet').locator('strong').textContent(), 'Densité');
  assert.equal(await page.evaluate(() => localStorage.getItem('tracer.project')), dense.project);
  await button('Dossiers d’enquête').click(); await page.getByLabel('Nom du dossier').fill('Bonne destination'); await button('Créer le dossier').click();
  await page.getByRole('group', { name: 'Bonne destination' }).waitFor();
  assert.equal((await api.inject('/api/v1/projects/' + other.id)).json().folders.length, 0);
  // Hold a complete HTTP snapshot while a newer SSE frame flips a folder's visibility.
  let resume!: () => void, captured!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; }), snapshot = new Promise<void>(resolve => { captured = resolve; });
  await page.route('**' + base, async route => {
    const response = await route.fetch(); captured(); await held; await route.fulfill({ response });
  }, { times: 1 });
  await page.getByLabel('Nom du dossier').fill('Relecture'); await button('Créer le dossier').click(); await snapshot;
  const changed = await api.inject({ method: 'PATCH', url: base + '/folders/' + dense.folders[0], payload: { visible: false } });
  assert.equal(changed.statusCode, 200);
  const box = page.getByRole('checkbox', { name: 'Afficher les annotations · A', exact: true });
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="Afficher les annotations · A"]')?.checked === false);
  const delivered = page.waitForResponse(r => r.url().endsWith(base)); resume(); await (await delivered).finished();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[aria-label="Dossier de destination · Relecture"]')?.checked);
  assert.equal(await box.isChecked(), false);
  await page.keyboard.press('Escape');
  await button('Ouvrir un projet').click(); await page.locator('dialog .case-row').filter({ hasText: 'Autre projet' }).click();
  await button('Ouvrir un projet').locator('strong').filter({ hasText: 'Autre projet' }).waitFor();
  await button('Ouvrir un projet').click(); await page.locator('dialog .case-row').filter({ hasText: 'Densité' }).click();
  await button('Ouvrir un projet').locator('strong').filter({ hasText: 'Densité' }).waitFor();
  await dock('nodes').click(); assert.equal(await node.isChecked(), false);
});

test('Les boutons produisent des transmissions vérifiables et une sauvegarde restaurable avec le périmètre choisi', options, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-ui-export-')), db = await database('', join(dir, 'source.sqlite'));
  const api = app(db), browser = await chromium.launch({ executablePath });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); await rm(dir, { recursive: true, force: true }); });
  const project = (await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name: 'Pièces' } })).json();
  const base = '/api/v1/projects/' + project.id, source = vertex('tron', 'wallet-1');
  await createRun(db, source, {}, 'Source unique', false, 1, project.id);
  const folders: string[] = [];
  for (const name of ['Livre A', 'Livre B']) {
    const folder = (await api.inject({ method: 'POST', url: base + '/folders', payload: { name } })).json(); folders.push(folder.id);
    assert.equal((await api.inject({ method: 'PUT', url: base + '/folders/' + folder.id + '/nodes/' + encodeURIComponent(source.id) })).statusCode, 204);
    const saved = await api.inject({ method: 'PUT', url: base + '/atlas/annotations', payload: { node: source.id, points: [folder.id], edit: { kind: 'note', value: 'Texte privé ' + name } } });
    assert.ok(saved.statusCode < 300, saved.body);
  }
  const origin = await api.listen({ host: '127.0.0.1', port: 0 });
  const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 390, height: 844 } }); page.setDefaultTimeout(9000);
  await page.goto(origin);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const close = () => page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
  await button('Dossiers d’enquête').click();
  const visible = page.getByRole('checkbox', { name: 'Afficher les annotations · Livre A' });
  await page.route('**/folders/' + folders[0], route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Révision modifiée.' }) }), { times: 1 });
  await visible.click(); await page.getByRole('alert').filter({ hasText: 'Révision modifiée.' }).waitFor(); assert.equal(await visible.isChecked(), true);
  await visible.focus();
  const patched = page.waitForResponse(r => r.request().method() === 'PATCH' && r.ok());
  await page.keyboard.press('Space'); await patched;
  assert.equal(await visible.evaluate(el => el === document.activeElement), true);
  await close();
  await page.reload(); await button('Dossiers d’enquête').click(); assert.equal(await visible.isChecked(), false); await close();
  await button('Exporter').click(); const dialog = page.getByRole('dialog');
  let posts = 0;
  page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname === base + '/exports') posts++; });
  async function prepare(kind: 'transmission' | 'backup', file: string) {
    await dialog.locator('select').selectOption(kind);
    const accepted = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === base + '/exports');
    await button(kind === 'backup' ? 'Préparer la sauvegarde' : 'Préparer la transmission').click();
    const response = await accepted; assert.equal(response.status(), 202);
    const job: ExportJob = await response.json();
    const download = page.waitForEvent('download'); await dialog.locator('a[href$="/' + job.id + '/download"]').click();
    await (await download).saveAs(file);
  }
  async function readTransmission(file: string) {
    const context = await browser.newContext({ offline: true, locale: 'fr-FR' });
    try {
      const reader = await context.newPage(); await reader.goto(pathToFileURL(file).href); await reader.getByText('Intégrité vérifiée', { exact: true }).waitFor();
      const manifest = await reader.evaluate(() => JSON.parse(atob(document.getElementById('archive-meta')!.textContent!.trim())).manifest as ArchiveManifest);
      await reader.getByRole('button', { name: 'Dossiers d’enquête', exact: true }).click();
      const folders = reader.getByRole('dialog');
      if (manifest.folders?.length) await checkFolderLayout(folders);
      else await folders.getByText('Aucun dossier enregistré.', { exact: true }).waitFor();
      return manifest;
    } finally { await context.close(); }
  }
  await dialog.getByLabel('Livre A', { exact: true }).check(); await dialog.getByLabel('Livre B', { exact: true }).uncheck();
  const shared = join(dir, 'selection.html'); await prepare('transmission', shared);
  const publicCopy = await readTransmission(shared);
  assert.equal(publicCopy.version, 3);
  assert.deepEqual(publicCopy.folders?.map(f => f.id), [folders[0]]);
  assert.equal(publicCopy.notes, false);
  assert.equal(publicCopy.counts.notes ?? 0, 0);
  await dialog.getByLabel('Livre B', { exact: true }).check(); await dialog.getByLabel('Inclure mes notes privées, repères et étiquettes').check();
  const backup = join(dir, 'deux.ctbackup'); await prepare('backup', backup);
  await dialog.getByLabel('Livre A', { exact: true }).uncheck(); await dialog.getByLabel('Livre B', { exact: true }).uncheck();
  assert.equal(await button('Préparer la sauvegarde').isDisabled(), true);
  await dialog.getByLabel('Carte entière', { exact: true }).check();
  const whole = join(dir, 'carte.html'); await prepare('transmission', whole); const map = await readTransmission(whole);
  assert.equal(map.folders?.length, 0); assert.ok(map.unique!.nodes > 0);
  assert.equal(posts, 3);
  // Losing the acknowledgement after the server accepted the job must reconcile the list.
  let acceptedId = '';
  const exportsUrl = '**' + base + '/exports';
  await page.route(exportsUrl, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const accepted = await route.fetch(); acceptedId = (await accepted.json()).id; await route.abort('failed');
  });
  await button('Préparer la transmission').click();
  await dialog.getByRole('alert').filter({ hasText: 'indisponible' }).waitFor();
  assert.ok(acceptedId); await dialog.locator('a[href$="/' + acceptedId + '/download"]').waitFor();
  await page.unroute(exportsUrl);
  assert.equal(posts, 4); await close(); await button('Ouvrir un projet').click();
  await page.locator('dialog input[type=file]').setInputFiles(backup);
  await page.waitForFunction(id => localStorage.getItem('tracer.project') !== id && !!localStorage.getItem('tracer.project'), project.id);
  const restored = await page.evaluate(() => localStorage.getItem('tracer.project'));
  const detail = (await api.inject('/api/v1/projects/' + restored)).json();
  assert.deepEqual(detail.folders.map((f: { name: string }) => f.name).sort(), ['Livre A', 'Livre B']);
  assert.equal(detail.points[0].status, 'paused');
  const notes = await db.rows('SELECT n.body FROM notes n JOIN folders f ON n.run=f.id WHERE f.project=$1 ORDER BY n.body', [restored]);
  assert.deepEqual(notes.map(n => n.body), ['Texte privé Livre A', 'Texte privé Livre B']);
});

test('Le brouillon du premier dossier survit à un échec et à un aller-retour entre deux projets sur la même adresse', options, async t => {
  const db = await database('', ':memory:');
  const api = app(db), browser = await chromium.launch({ executablePath });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); });
  const root = vertex('tron', 'adresse-partagee');
  async function create(name: string) {
    const { id } = (await api.inject({ method: 'POST', url: '/api/v1/projects', payload: { name } })).json();
    await createRun(db, root, {}, 'Source commune', false, 1, id);
    return id as string;
  }
  const first = await create('Premier'), second = await create('Second');
  const origin = await api.listen({ host: '127.0.0.1', port: 0 });
  const page = await browser.newPage({ locale: 'fr-FR' });
  page.setDefaultTimeout(7500);
  await page.addInitScript(({ first, second, node }) => {
    localStorage.setItem('tracer.project', first);
    for (const id of [first, second]) localStorage.setItem('tracer.atlas.v1.' + id, JSON.stringify({ version: 1, selected: node }));
  }, { first, second, node: root.id });
  await page.goto(origin);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = page.getByRole('textbox', { name: 'Note privée' });
  async function openNote() {
    if (!await page.locator('.inspection-panel').isVisible()) await button('Inspection').click();
    await page.locator('.profile-note-toggle').waitFor();
    if (!await field.isVisible()) await page.locator('.profile-note-toggle').click();
  }
  async function navigate(name: string) {
    const library = button('Ouvrir un projet');
    await library.click();
    await page.locator('dialog .case-row').filter({ hasText: name }).click();
    await library.locator('strong').filter({ hasText: name }).waitFor();
  }
  await openNote();
  await field.fill('Annotation en attente');
  const annotations = '**/projects/' + first + '/atlas/annotations';
  await page.route(annotations, route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Révision modifiée.' }) }), { times: 1 });
  await button('Enregistrer la note').click();
  await page.getByLabel('Nom du dossier').fill('Analyse');
  await button('Créer le dossier').click();
  await page.getByText('Révision modifiée.', { exact: true }).waitFor();
  assert.equal(await field.inputValue(), 'Annotation en attente');
  await navigate('Second');
  await openNote();
  assert.equal(await field.inputValue(), '');
  await navigate('Premier');
  await openNote();
  assert.equal(await field.inputValue(), 'Annotation en attente');
  await button('Enregistrer la note').click();
  await page.getByText('Note enregistrée.', { exact: true }).waitFor();
  const saved = await db.rows('SELECT f.project,n.body FROM notes n JOIN folders f ON n.run=f.id WHERE n.node=$1', [root.id]);
  assert.deepEqual(saved.map(row => [row.project, row.body]), [[first, 'Annotation en attente']]);
  assert.equal((await api.inject('/api/v1/projects/' + second)).json().folders.length, 0);
});

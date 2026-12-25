import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, firefox } from 'playwright';
import { executablePath } from './browser-support.ts';
import { database } from '../apps/server/db.ts';
import { createRun, control, insertEvent, insertNode } from '../apps/server/store.ts';
import { fixture } from './simulation-store.ts';
import { makeSnapshot } from '../apps/server/archives/snapshot.ts';
import { packageSnapshot } from '../apps/server/archives/container.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { writeAccountSnapshot } from '../apps/server/profile-snapshots.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile),
  signal = new AbortController().signal;
for (const name of ['Chromium', 'Firefox'] as const) {
  const browserType = name === 'Chromium' ? chromium : firefox;
  const path =
    name === 'Chromium'
      ? executablePath
      : process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath();
  test(
    name + ' navigue dans les deux transmissions sans réseau',
    { skip: !path || !existsSync(path) ? name + ' absent' : false },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'atlas-browser-')),
        db = await database('', ':memory:');
      try {
        const browser = await browserType.launch({ headless: true, executablePath: path });
        try {
          const events = fixture(),
            id = await createRun(db, events[0].from, {}, 'Copie de vérification');
          for (const e of events) {
            await insertNode(db, id, e.to, 1, e.from.id, e.id);
            await insertEvent(db, id, e);
          }
          await control(db, id, 'pause');
          await db.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3)', [id, events[0].from.id,'#7ba5ff']);
          const reading = new AccountReading();
          const source = { label: 'Jetons indexés', source: 'Source archivée', state: 'covered' as const };
          reading.snapshot.coverage.push(source);
          reading.holding(source, { id: 'tron:archive-token', symbol: 'TEST', decimals: 2 }, '7400', 'token', 'TRC-20', 'Jeton archivé');
          await db.atomic(q => writeAccountSnapshot(q, id, events[0].from.id, 'assets', reading));
          const file = join(dir, 'image.sqlite'),
            m = await makeSnapshot(
              db,
              id,
              file,
              'transmission',
              true,
              { version: 1, projection: 'plan' },
              signal,
              () => {},
            );
          assert.equal(m.version, 1);
          for (const inline of [true, false]) {
            if (!inline) {
              const oldImage = new DatabaseSync(file);
              oldImage.exec('ALTER TABLE highlights DROP COLUMN color');
              oldImage.close();
            }
            const out = join(dir, inline ? 'Dossier.html' : 'transmission.zip');
            await packageSnapshot(
              file,
              out,
              'dist/web/portable.html',
              m,
              signal,
              () => {},
              inline ? 64 * 1024 * 1024 : 0,
            );
            if (!inline) await exec('unzip', ['-oq', out, '-d', dir]);
            const context = await browser.newContext({ locale: 'fr-FR', offline: true }),
              page = await context.newPage(),
              outgoing: string[] = [];
            try {
              page.on('request', (r) => {
                if (/^https?:/.test(r.url())) outgoing.push(r.url());
              });
              await page.goto(pathToFileURL(inline ? out : join(dir, 'Ouvrir.html')).href);
              if (!inline) {
                const opening = page.locator('.archive-open');
                const mark = await opening.getByRole('img', { name: 'CryptoTracer' }).boundingBox();
                const title = await opening.getByRole('heading').boundingBox();
                assert.ok(mark && title);
                assert.ok(Math.abs((mark.x + mark.width / 2) - (title.x + title.width / 2)) <= 1);
                await page.locator('input[type=file]').setInputFiles(join(dir, 'enquete.sqlite'));
              }
              await page.getByText('Intégrité vérifiée').waitFor();
              await page.getByRole('button', { name: 'Inspection', exact: true }).click();
              await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
              await page.getByRole('button', { name: 'Comparer deux points' }).click();
              const pair = page.locator('.pair-sheet');
              await pair.getByTitle(events[0].to.value, { exact: true }).click();
              await pair.getByRole('tab', { name: 'Activité' }).click();
              await pair.locator('.pair-proof').first().waitFor();
              const comparison = page.waitForEvent('download');
              await pair.getByRole('button', { name: 'Exporter la comparaison' }).click();
              const exported = JSON.parse(await readFile(await (await comparison).path(), 'utf8'));
              assert.deepEqual(exported.proofs.map((p: { id: string }) => p.id), [events[0].id]);
              await page.getByRole('button', { name: 'Fiche précédente' }).click();
              await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
              await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
              await page.getByRole('button', { name: 'Orbite', exact: true }).click();
              const counts = page.getByRole('button', { name: 'Effectifs des groupes', exact: true });
              assert.equal(await counts.getAttribute('aria-pressed'), 'false');
              await counts.click();
              assert.equal(await counts.getAttribute('aria-pressed'), 'true');
              await page.getByRole('button', { name: 'Explorer la branche', exact: true }).click();
              await page.locator('.orbit-trail [aria-current="page"]').waitFor();
              await page.getByRole('button', { name: 'Retour', exact: true }).click();
              await page.locator('.orbit-trail').waitFor({ state: 'hidden' });
              assert.equal(await counts.getAttribute('aria-pressed'), 'true');
              await page.getByRole('button', { name: 'Plan', exact: true }).click();
              assert.equal(await counts.getAttribute('aria-pressed'), 'true');
              await counts.click();
              await page.getByRole('combobox', { name: 'Disposition du plan' }).selectOption('chronology');
              await page.locator('.map-time-key').getByText('Première activité observée').waitFor();
              assert.equal(await counts.getAttribute('aria-pressed'), 'false');
              await counts.click();
              const density = page.getByRole('button', { name: 'Types de liens', exact: true });
              await density.click();
              await page.getByRole('radio', { name: 'Complet', exact: true }).check();
              assert.ok(await counts.isDisabled());
              assert.match((await density.getAttribute('aria-description'))!, /Complet/);
              await page.getByRole('radio', { name: 'Auto', exact: true }).check();
              assert.equal(await counts.getAttribute('aria-pressed'), 'true');
              await page.keyboard.press('Escape');
              assert.equal(await density.getAttribute('aria-expanded'), 'false');
              await page.getByRole('button', { name: 'Flux', exact: true }).click();
              await page.getByRole('button', { name: 'Période', exact: true }).click();
              await page.getByRole('slider', { name: 'Début de la période' }).press('End');
              await page.locator('.map-result').filter({ hasText: /2 nœuds · 1 lien$/ }).waitFor();
              await page.getByRole('button', { name: 'Rejouer cette vue' }).click();
              await page.locator('.moment-proof').filter({ hasText: /1 \/ 1/ }).waitFor({timeout: 8000}).catch(async e => {
                throw Error(await page.locator('.flow-toolbar').innerText(), { cause: e });
              });
              await page.getByRole('button', { name: 'Mouvement précédent' }).click();
              assert.ok(await counts.isDisabled());
              await page.locator('.map-result').filter({ hasText: /0 nœuds · 0 liens/ }).waitFor();
              await density.click();
              assert.equal(await page.locator('.map-density .map-link-count').count(), 0);
              await page.keyboard.press('Escape');
              await page.getByRole('button', { name: 'Mouvement suivant' }).click();
              await page.getByRole('button', { name: 'Quitter la relecture' }).click();
              assert.equal(await counts.getAttribute('aria-pressed'), 'true');
              await page.getByRole('button', { name: 'Flux', exact: true }).click();
              const locator = page.locator('.atlas-locator input');
              await locator.fill(events[1].proof.tx);
              await locator.press('Control+Enter');
              const journal = page.locator('.journal');
              await journal.locator('.filter-pill').filter({ hasText: events[1].proof.tx }).waitFor();
              await journal.locator('tbody tr').first().waitFor();
              assert.equal(await journal.locator('tbody tr').count(), 1);
              await journal.locator('.filter-pill').click();
              await journal.locator('tbody tr').nth(events.length - 1).waitFor();
              await page.getByText('Exporter cette page', { exact: true }).waitFor();
              await page.getByRole('button', { name: 'Inspection', exact: true }).click();
              await page.getByRole('heading', { name: 'Fiche du nœud' }).waitFor();
              const bookmark = page.locator('.bookmark-readonly');
              await bookmark.waitFor();
              assert.equal(await bookmark.evaluate(el => getComputedStyle(el).color), inline ? 'rgb(123, 165, 255)' : 'rgb(255, 88, 220)');
              assert.equal(await page.getByRole('button',{name:'Choisir la couleur du repère'}).count(), 0);
              const hide = page.getByRole('button', { name: 'Masquer ce nœud sur la carte', exact: true });
              await hide.click();
              await page.getByRole('button', { name: 'Nœuds masqués', exact: true }).click();
              const hidden = page.getByRole('region', { name: 'Nœuds masqués' });
              await hidden.getByText('Ce réglage est temporaire dans cette session.').waitFor();
              await hidden.getByRole('button', { name: 'Tout réafficher' }).click();
              await hidden.getByText('Aucun nœud masqué.').waitFor();
              await page.getByRole('button', { name: 'Fermer le navigateur' }).click();
              await hide.waitFor();
              await page.getByRole('button', { name: 'Actifs', exact: true }).click();
              await page.getByText('74 TEST', { exact: true }).waitFor();
              const language = page.getByRole('combobox', { name: 'Language / Langue' });
              await language.selectOption('en');
              await page.getByRole('heading', { name: 'Holdings' }).waitFor();
              await page.getByText('Jeton archivé', { exact: true }).waitFor();
              await page.getByRole('button', { name: 'Integrity verified' }).waitFor();
              const brand = page.locator('.atlas-brand img');
              assert.match((await brand.getAttribute('src'))!, /^data:image\/webp;base64,/);
              assert.equal(
                await brand.evaluate(async (img) => {
                  const logo = img as HTMLImageElement;
                  await logo.decode();
                  return logo.naturalWidth;
                }),
                168,
              );
              await language.selectOption('fr');
              assert.equal(await page.getByRole('button', { name: 'Actualiser', exact: true }).count(), 0);
              assert.equal(
                await page.getByRole('button', { name: 'Enregistrer la note' }).count(),
                0,
              );
              await page.getByRole('button', { name: 'Scénarios', exact: true }).click();
              await page.getByText('Aucun calcul enregistré dans ce dossier.').waitFor();
              assert.equal(
                await page.getByRole('button', { name: 'Choisir un transfert' }).count(),
                0,
              );
              await page.getByRole('button', { name: 'Flux', exact: true }).click();
              await page.getByRole('combobox', { name: 'Point de départ de la relecture' }).selectOption('transaction');
              await page.getByRole('button', { name: 'Choisir dans le journal' }).click();
              const record = events.at(-1)!;
              await page.getByRole('button', { name: 'Rejouer depuis cette transaction · ' + record.id, exact: true }).click();
              await page.locator('.replay-origin').filter({ hasText: record.proof.tx }).waitFor();
              await page.locator('.moment-proof').filter({ hasText: /1 \/ 1/ }).waitFor();
              assert.equal(await page.getByRole('button', { name: 'Mouvement précédent' }).isDisabled(), true);
              if (!inline) {
                const bytes = await readFile(join(dir, 'enquete.sqlite'));
                // Change SQLite's application ID while keeping the database and its manifest readable.
                bytes[68] ^= 1;
                await page.reload();
                await page.locator('input[type=file]').setInputFiles({ name: 'enquete.sqlite', mimeType: 'application/octet-stream', buffer: bytes });
                await page.getByText('Empreinte incorrecte. Les données diffèrent de la copie annoncée.').waitFor({ timeout: 8000 })
                  .catch(async cause => { throw Error(await page.locator('main').innerText({ timeout: 1000 }), { cause }); });
                assert.equal(await page.locator('.map-stage').count(), 0);
              }
              assert.deepEqual(outgoing, []);
            } finally {
              await context.close();
            }
          }
        } finally {
          await browser.close();
        }
      } finally {
        await db.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, type Page } from 'playwright';
import { app } from '../apps/server/app.ts';
import { pauseCapacity } from '../apps/server/storage/capacity.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { makeSnapshot } from '../apps/server/archives/snapshot.ts';
import { packageSnapshot } from '../apps/server/archives/container.ts';
import { relation, vertex, nativeAsset } from '../packages/core/model.ts';
import { assetKey } from '../packages/core/flows.ts';
import { executablePath } from './browser-support.ts';

for (const flows of [false, true]) test('A reset installation opens its first project and adds a point with flows ' + (flows ? 'on' : 'off'), {
  skip: !executablePath && 'Chromium absent',
}, async (t) => {
  const db = await database('', ':memory:');
  const api = app(db);
  const browser = await chromium.launch({ executablePath });
  t.after(async () => {
    await browser.close();
    await api.close();
    await db.close();
  });
  const page = await browser.newPage({ locale: 'fr-FR' });
  const origin = await api.listen({ host: '127.0.0.1', port: 0 });
  const create = page.locator('.welcome-card').getByRole('button', { name: 'Créer un projet' });
  await page.goto(origin);
  await create.waitFor();
  await page.evaluate(() => {
    localStorage.setItem('tracer.project', 'deleted-project');
    localStorage.setItem('tracer.dossier', 'deleted-point');
    localStorage.setItem('tracer.atlas.v1.deleted-point', '{}');
    sessionStorage.setItem('tracer.carte.deleted-point', '{}');
  });
  await page.reload();
  await create.waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(await page.evaluate(() => [
    localStorage.getItem('tracer.project'), localStorage.getItem('tracer.dossier'),
    localStorage.getItem('tracer.atlas.v1.deleted-point'), sessionStorage.getItem('tracer.carte.deleted-point'),
  ]), ['', '', null, null]);
  assert.deepEqual((await api.inject('/api/v1/projects')).json(), []);
  await create.click();
  await page.getByLabel('Nom du projet').fill('Reconstitution');
  await page.getByRole('button', { name: 'Créer le projet' }).click();
  await page.getByRole('button',{name:'Ajouter un nœud principal',exact:true}).click();
  await page.getByLabel('Identifiant public à tracer').fill('TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76');
  await page.getByLabel('Nom du nœud principal').fill('Point initial');
  await page.getByLabel('Mode d’exploration').selectOption('manual');
  await page.getByRole('radio', { name: 'Ajouter seulement' }).check();
  await page.getByRole('button', { name: 'Tracer', exact: true }).click();
  const active = page.locator('.layer-switcher').getByText('Point initial');
  await active.waitFor();
  await page.reload();
  await active.waitFor();
  const [project] = (await api.inject('/api/v1/projects')).json();
  const { points } = (await api.inject('/api/v1/projects/' + project.id)).json();
  assert.deepEqual(points.map((point: { name: string; project: string; nodes: number }) =>
    [point.name, point.project, point.nodes]), [['Point initial', project.id, 1]]);
  await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
  await page.getByRole('button', { name: 'Stockage · Point initial' }).click();
  const projectQuota = page.getByLabel('Quota du projet', { exact: false });
  await projectQuota.fill('128');
  const form = page.locator('form').filter({ has: projectQuota });
  const [updated] = await Promise.all([
    page.waitForResponse((response) =>
      response.request().method() === 'POST' && response.url().endsWith('/storage/limit')),
    form.getByRole('button', { name: 'Appliquer' }).click(),
  ]);
  assert.equal(updated.status(), 200);
  const storage = (await api.inject('/api/v1/runs/' + points[0].id + '/storage')).json();
  assert.equal(storage.projectLimit, 128 * 1024 * 1024);
  assert.notEqual(storage.limit, storage.projectLimit);
  await page.getByRole('dialog').getByRole('button',{name:'Fermer',exact:true}).click();
  await page.getByRole('button',{name:'Plan',exact:true}).click();
  const surface=await page.locator('canvas.surface').elementHandle();
  const search=page.getByRole('combobox',{name:'Localiser une adresse dans la carte'});
  await search.fill('TG2CMGxn');
  await page.getByRole('listbox').getByRole('option').first().click();
  const record=page.getByLabel('Fiche du nœud',{exact:true});
  await record.getByRole('heading',{name:'Kraken: Hot Wallet'}).waitFor();
  if (flows) {
    const snapshot = page.waitForResponse(r => r.ok() && new URL(r.url()).pathname.endsWith('/flows'));
    await page.getByRole('button', { name: 'Flux', exact: true }).click();
    await snapshot;
    await page.getByRole('combobox', { name: 'Mesure des liens' }).waitFor();
  }
  await page.getByRole('button',{name:'Nœuds principaux',exact:true}).click();
  await page.getByRole('button',{name:'Ajouter un nœud principal',exact:true}).click();
  await page.getByLabel('Identifiant public à tracer').fill('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
  await page.getByLabel('Nom du nœud principal').fill('Second point');
  await page.getByLabel('Mode d’exploration').selectOption('manual');
  await page.getByRole('radio',{name:'Ajouter seulement'}).check();
  const graphReads:string[]=[];
  page.on('request',req=>{ if (/\/(graph|flows)(\?|$)/.test(req.url())) graphReads.push(req.url()); });
  await page.getByRole('button',{name:'Tracer',exact:true}).click();
  await page.getByText('2 nœuds',{exact:true}).waitFor();
  assert.ok(await surface?.evaluate(el=>el.isConnected));
  assert.equal(await page.getByRole('button',{name:'Plan',exact:true}).getAttribute('aria-pressed'),'true');
  await record.getByRole('heading',{name:'Kraken: Hot Wallet'}).waitFor();
  await page.getByRole('button',{name:'Nœuds principaux',exact:true}).click();
  // Adding a new map entity legitimately fetches topology. Target toggles below must be local.
  graphReads.length=0;
  const firstPoint=page.getByRole('checkbox',{name:'Cibler pour la collecte · Point initial'});
  const secondPoint=page.getByRole('checkbox',{name:'Cibler pour la collecte · Second point'});
  assert.ok(await firstPoint.isChecked() && await secondPoint.isChecked());
  await firstPoint.uncheck();
  await secondPoint.uncheck();
  await secondPoint.check();
  await page.getByRole('dialog').getByRole('button',{name:'Fermer',exact:true}).click();
  assert.deepEqual(graphReads,[]);
  await page.reload();
  await page.getByText('2 nœuds',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Nœuds principaux',exact:true}).click();
  assert.equal(await firstPoint.isChecked(),false);
  assert.equal(await secondPoint.isChecked(),true);
  await firstPoint.check();
  await page.getByRole('dialog').getByRole('button',{name:'Fermer',exact:true}).click();
  const after=(await api.inject('/api/v1/projects/'+project.id)).json().points;
  await db.rows("UPDATE runs SET status=CASE WHEN id=$1 THEN 'running' ELSE 'paused' END,revision=revision+1 WHERE project=$2 AND role='primary'",[points[0].id,project.id]);
  const pause=page.getByRole('button',{name:'Suspendre les collectes en cours (1)'});
  const resume=page.getByRole('button',{name:'Reprendre les collectes en pause (1)'});
  await pause.waitFor();
  await resume.waitFor();
  const actions:string[]=[];
  page.on('request',req=>{if(req.url().includes('/actions/'))actions.push(new URL(req.url()).pathname);});
  await pause.click();
  await page.getByRole('button',{name:'Reprendre les collectes en pause (2)'}).waitFor();
  assert.deepEqual(actions,['/api/v1/runs/'+points[0].id+'/actions/pause']);
  assert.equal((await api.inject('/api/v1/runs/'+after[1].id)).json().status,'paused');

});

for (const engine of [chromium, firefox]) {
  const executable =
    engine === chromium
      ? executablePath
      : process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath();
  test(
    engine.name() + ' superposes project layers online and offline and aligns the flow controls',
    {
      skip: !executable || !existsSync(executable),
      timeout: 45_000,
    },
    async (t) => {
      const temp = await mkdtemp(join(tmpdir(), 'project-browser-')),
        db = await database('', join(temp, 'local.sqlite'));
      const api = app(db);
      t.after(async () => {
        await api.close();
        await db.close();
        await rm(temp, { recursive: true, force: true });
      });
      await db.rows("INSERT INTO projects(id,name,created) VALUES('sample','Layers',1)");
      const a = vertex('tron', 'TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76'),
        b = vertex('tron', 'Beta'),
        c = vertex('tron', 'Charlie');
      const one = await createRun(
        db,
        a,
        { explorationMode: 'manual' },
        'Origin',
        false,
        0,
        'sample',
      );
      const two = await createRun(
        db,
        b,
        { explorationMode: 'manual' },
        'Receiver',
        false,
        0,
        'sample',
      );
      const e = relation(
        {
          chain: 'tron',
          height: 2,
          blockHash: 'block',
          time: 200,
          index: 0,
          position: '0',
          tx: 'tx',
          source: 'fixture',
          raw: {},
        },
        a,
        b,
        'transfer',
        nativeAsset('tron'),
        '500',
      );
      await db.atomic(async (q) => {
        await insertNode(q, one, b, 1, a.id, e.id);
        await insertEvent(q, one, e);
        await insertNode(q, two, a, 1, b.id, e.id);
        await insertEvent(q, two, e);
        const later = relation(
          { ...e.proof, tx: 'next', time: 300 },
          b,
          c,
          'transfer',
          e.asset,
          '250',
        );
        await insertNode(q, two, c, 1, b.id, later.id);
        await insertEvent(q, two, later);
        const approval = relation({ ...e.proof, position: 'approval' }, a, b, 'approval',
          { id: 'tron:approval-token', symbol: 'SCOPE', decimals: 0 }, '7');
        await insertEvent(q, one, approval);
      });
      const signal = new AbortController().signal;
      const image = join(temp, 'share.sqlite'),
        html = join(temp, 'project.html');
      for (const [point, node, title] of [[two, a.id, 'Transit entrant'], [one, b.id, 'Compte auxiliaire']]) {
        const reply = await api.inject({ method:'PUT', url:'/api/v1/runs/' + point + '/tags',
          payload:{ node, tag:{ title, foreground:'#ffeedd', background:'#334455' } } });
        assert.equal(reply.statusCode, 200);
      }
      const m = await makeSnapshot(
        db,
        one,
        image,
        'transmission',
        true,
        {},
        signal,
        () => {},
        undefined,
        [one, two],
      );
      assert.equal(m.version, 2);
      await packageSnapshot(image, html, join('dist', 'web', 'portable.html'), m, signal, () => {});
      const live = await api.listen({ host: '127.0.0.1', port: 0 });
      const browser = await engine.launch({
        executablePath: executable,
        headless: true,
        ...(engine === chromium ? { args: ['--enable-unsafe-swiftshader'] } : {}),
      });
      t.after(() => browser.close());
      async function check(page: Page, online: boolean) {
        page.setDefaultTimeout(7500);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        // Inspect the actual ink on the shared label canvas in both projections.
        await page.addInitScript(() => {
          const ctx = CanvasRenderingContext2D.prototype, clear = ctx.clearRect, text = ctx.fillText, arc = ctx.arc;
          ctx.arc = function (...args) {
            if (this.canvas.classList.contains('overlay') && args[3] === .24)
              this.canvas.dataset.testAnchor = JSON.stringify(args.slice(0,2));
            return arc.apply(this,args);
          };
          ctx.clearRect = function (...args) {
            if (this.canvas.classList.contains('overlay')) {
              delete this.canvas.dataset.testTag;
              delete this.canvas.dataset.testPublicName;
            }
            return clear.apply(this, args);
          };
          ctx.fillText = function (...args) {
            if (this.canvas.classList.contains('overlay')) {
              if (args[0].startsWith('Réception audit') || args[0] === 'Transit entrant') {
                this.canvas.dataset.testTag = args[0] + '/' + this.fillStyle;
                const transform = this.getTransform();
                const pixel = this.getImageData(Math.floor((args[1] - 16) * transform.a), Math.floor(args[2] * transform.d), 1, 1).data;
                this.canvas.dataset.testTagBackground = Array.from(pixel.slice(0, 3)).join(',');
              }
              if (args[0].includes('Kraken: Hot Wallet')) {
                this.canvas.dataset.testPublicName = 'visible';
                if (this.canvas.dataset.testAnchor) this.canvas.dataset.testKraken = this.canvas.dataset.testAnchor;
              }
            }
            return text.apply(this, args);
          };
        });
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.goto(online ? live : pathToFileURL(html).href);
        if (online) {
          await page.getByText('3 nœuds', { exact: true }).waitFor();
          await page.getByRole('button',{name:'Outils du projet'}).click();
          await page.getByRole('button',{name:'Sources',exact:true}).click();
          const bnb = page.getByRole('region',{name:'BNB Smart Chain'});
          await bnb.getByText('Blocs confirmés',{exact:true}).waitFor();
          await bnb.getByText('Historique des adresses',{exact:true}).waitFor();
          await page.getByRole('dialog').getByRole('button',{name:'Fermer',exact:true}).click();
          const canvas = await page.locator('canvas.surface').first().elementHandle();
          await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
          await page.getByRole('checkbox', { name: 'Cibler pour la collecte · Receiver' }).check();
          await page
            .getByRole('dialog')
            .getByRole('button', { name: 'Fermer', exact: true })
            .click();
          assert.ok(await canvas?.evaluate((el) => el.isConnected));
        }
        await page.getByText('3 nœuds', { exact: true }).waitFor();
        const search = page.getByRole('combobox', { name:'Localiser une adresse dans la carte' });
        const record = page.getByLabel('Fiche du nœud', {exact:true});
        if (online) {
          // Keep the summary in flight while the user reads the local identity, then changes node.
          let release!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; });
          const route = /\/atlas\/profile\?/;
          await page.route(route, async request => {
            const params = new URL(request.request().url()).searchParams;
            if (params.get('node') === a.id && !params.has('part')) await gate;
            await request.continue().catch(() => {});
          });
          try {
            await search.fill('transit entrant');
            await page.getByRole('listbox').getByRole('option', {name:/Transit entrant/}).click();
            await record.getByRole('heading', {name:'Kraken: Hot Wallet'}).waitFor();
            await record.getByText(a.value, {exact:true}).waitFor();
            await record.getByText('Lecture des mouvements du projet…').waitFor();
            await search.fill('compte auxiliaire');
            await page.getByRole('listbox').getByRole('option', {name:/Compte auxiliaire/}).click();
            await record.getByText(b.value, {exact:true}).first().waitFor();
          } finally {
            release();
            await page.unroute(route);
          }
          await record.getByRole('navigation', {name:'Sections de la fiche'}).waitFor();
          assert.equal(await record.getByText(a.value, {exact:true}).count(), 0);
        }
        await search.fill('transit entrant');
        await page.getByRole('option', { name:/Transit entrant/ }).click();
        await record.getByText('Transit entrant', {exact:true}).first().waitFor();
        await record.getByRole('heading', { name:'Kraken: Hot Wallet' }).waitFor();
        if (online) {
          const canvas = await page.locator('canvas.surface').first().elementHandle();
          await record.getByRole('button', {name:'Étiqueter le nœud'}).click();
          const editor = record.getByRole('form', {name:'Étiquette du nœud'});
          const title = editor.getByLabel('Titre de l’étiquette');
          await editor.getByLabel('Réutiliser une étiquette du calque').selectOption({label:'Compte auxiliaire'});
          assert.equal(await title.inputValue(), 'Compte auxiliaire');
          assert.equal(await editor.getByLabel('Couleur du fond').inputValue(), '#334455');
          await editor.getByRole('button', {name:'Lavande'}).click();
          assert.equal(await editor.getByLabel('Couleur du fond').inputValue(), '#403058');
          await title.fill('Réception audit');
          for (const [name,color] of [['Couleur du texte','#daf0ff'],['Couleur du fond','#234060']]) {
            await editor.getByLabel(name).evaluate((el, color) => {
              (el as HTMLInputElement).value = color;
              el.dispatchEvent(new Event('input',{bubbles:true}));
            }, color);
          }
          if (engine === chromium && process.env.TRACER_SCREENSHOTS) {
            await mkdir(process.env.TRACER_SCREENSHOTS, {recursive:true});
            await record.locator('.profile-identity').screenshot({path:join(process.env.TRACER_SCREENSHOTS,'node-tag-editor.png')});
          }
          const [change] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith('/atlas/annotations') && r.request().method() === 'PUT'),
            editor.getByRole('button',{name:'Enregistrer'}).click(),
          ]);
          assert.equal(change.status(), 200, await change.text());
          await record.getByRole('button',{name:'Modifier l’étiquette'}).waitFor();
          const saved = (await api.inject('/api/v1/runs/' + one + '/tags')).json().find((tag:{node:string}) => tag.node === a.id);
          assert.deepEqual([saved.title,saved.foreground,saved.background], ['Réception audit','#daf0ff','#234060']);
          assert.ok(await canvas?.evaluate(el => el.isConnected));
          await search.fill('reception audit');
          await page.getByRole('option', {name:/Réception audit/}).click();
        } else {
          assert.equal(await record.getByRole('button', {name:/Étiqueter le nœud|Modifier l’étiquette/}).count(), 0);
        }
        await page.getByRole('button',{name:'Fermer l’inspection'}).click();
        for (const projection of ['Plan','Orbite']) {
          await page.getByRole('button',{name:projection, exact:true}).click();
          await page.getByRole('button',{name:'Vue globale', exact:true}).click();
          const tag = online ? 'Réception audit +1/#daf0ff' : 'Transit entrant/#ffeedd';
          const background = online ? '35,64,96' : '51,68,85';
          await page.locator('canvas.overlay[data-test-tag="' + tag + '"][data-test-tag-background="' + background + '"][data-test-public-name="visible"]').waitFor();
        }
        if (online) {
          await search.fill('reception audit');
          await page.getByRole('option',{name:/Réception audit/}).click();
          await record.getByRole('button',{name:'Modifier l’étiquette'}).click();
          await record.getByRole('button',{name:'Retirer l’étiquette'}).click();
          await record.getByRole('button',{name:'Étiqueter le nœud'}).waitFor();
          assert.ok(!(await api.inject('/api/v1/runs/' + one + '/tags')).json().some((t:{node:string}) => t.node===a.id));
          await record.getByText('Transit entrant', {exact:true}).first().waitFor();
          await page.getByRole('button',{name:'Fermer l’inspection'}).click();
        }
        if (online) {
          await page.getByRole('button', { name: 'Exporter', exact: true }).click();
          const dialog = page.getByRole('dialog');
          await dialog.getByRole('radio', { name: /Projet entier/ }).check();
          await dialog.getByLabel('Usage du fichier').selectOption('backup');
          await dialog.getByRole('button', { name: 'Préparer la sauvegarde' }).click();
          await dialog.getByRole('link', { name: /Télécharger CTBACKUP/ }).waitFor();
          const [job] = (await api.inject('/api/v1/runs/' + one + '/exports')).json();
          assert.deepEqual(job.points, [one, two]);
          await dialog.getByRole('button', { name: 'Fermer', exact: true }).click();
        }
        await page.getByRole('button', { name: 'Flux', exact: true }).click();
        const measure = page.getByRole('combobox', { name: 'Mesure des liens' });
        await measure.waitFor();
        const picker = page.getByRole('button', { name: 'Actifs étudiés' });
        const [pickerBox, measureBox] = await Promise.all([picker.boundingBox(), measure.boundingBox()]);
        assert.ok(pickerBox && measureBox && pickerBox.y + pickerBox.height <= measureBox.y);
        await picker.click();
        const assets = page.getByRole('group', { name: 'Actifs étudiés' });
        await assets.getByRole('checkbox', { name: /SCOPE/ }).check();
        await page.locator('.map-result').filter({ hasText: /2 nœuds\s*·\s*1 lien/ }).waitFor();
        await assets.getByRole('checkbox', { name: /TRX/ }).check();
        await page.locator('.map-result').filter({ hasText: /3 nœuds\s*·\s*2 liens/ }).waitFor();
        await measure.selectOption('volume');
        assert.equal(await page.getByLabel('Actif des flux').locator('option').count(), 3);
        await page.getByLabel('Actif des flux').selectOption(assetKey(nativeAsset('tron')));
        await measure.selectOption('transactions');
        if (await picker.getAttribute('aria-expanded') !== 'true') await picker.click();
        await assets.getByRole('button', { name: 'Tous les actifs' }).click();
        await picker.click();
        const spectrum = page.getByRole('button', { name: 'Filtrer le spectre des flux' });
        const [m, s] = await Promise.all([measure.boundingBox(), spectrum.boundingBox()]);
        assert.ok(m && s);
        assert.ok(
          Math.abs(m.y - s.y) <= 1 && Math.abs(m.height - s.height) <= 1,
          JSON.stringify({ m, s }),
        );
        const amountControl = page.getByRole('button', { name: 'Filtrer par montant' });
        const periodControl = page.getByRole('button', { name: 'Période', exact: true });
        await spectrum.click();
        await amountControl.click();
        assert.equal(await spectrum.getAttribute('aria-expanded'), 'false');
        await page.getByLabel('Actif du filtre').selectOption(assetKey(nativeAsset('tron')));
        await page.getByRole('button', { name: 'Montant exact', exact: true }).click();
        const exactInput = page.getByRole('textbox', { name: 'Montant exact' });
        await exactInput.fill('0,0005');
        await periodControl.click();
        assert.equal(await exactInput.count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Effacer le filtre de montant' }).count(), 0);
        await amountControl.click();
        assert.equal(await periodControl.getAttribute('aria-expanded'), 'false');
        assert.equal(await exactInput.inputValue(), '0,0005');
        await page.getByRole('button', { name: 'Appliquer le filtre' }).click();
        await page.locator('.map-result').filter({ hasText: /2 nœuds\s*·\s*1 lien/ }).waitFor();
        await amountControl.click();
        assert.equal(await exactInput.inputValue(), '0,0005');
        await exactInput.fill('10');
        await page.locator('.amount-actions').getByRole('button', { name: 'Annuler' }).click();
        await amountControl.click();
        assert.equal(await exactInput.inputValue(), '0,0005');
        await exactInput.press('Escape');
        assert.equal(await amountControl.evaluate(el => el === document.activeElement), true);
        await periodControl.click();
        await page.getByLabel('Du (UTC)').fill('1970-01-01T00:00:00.100');
        await page.getByRole('button', { name: 'Réduire le panneau Flux' }).click();
        await page.getByText('2 filtres actifs', { exact: true }).waitFor();
        await page.locator('.flow-scope-count').getByText('Montant · Période', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Ouvrir le panneau Flux' }).click();
        await page.getByRole('button', { name: 'Effacer les deux filtres' }).click();
        await page.locator('.map-result').filter({ hasText: /3 nœuds\s*·\s*2 liens/ }).waitFor();
        await page.getByRole('button', { name: 'Filtrer par montant' }).click();
        await page.getByRole('button', { name: 'Wallets', exact: true }).click();
        await page.getByLabel('Solde connu du wallet', { exact: true }).uncheck();
        await page.getByLabel('Volume observé du wallet', { exact: true }).check();
        await page.getByLabel('Actif du filtre').selectOption(assetKey(nativeAsset('tron')));
        await page.getByLabel('Montant minimum').fill('0,00075');
        await page.getByLabel('Montant maximum').fill('0,00075');
        await page.getByLabel('Inclure les contreparties directes').uncheck();
        await page.getByRole('button', { name: 'Appliquer le filtre' }).click();
        await page.locator('.map-result').filter({ hasText: /0 nœuds?\s*·\s*0 liens/ }).waitFor();
        await page.getByLabel('Afficher les wallets sans mouvement').check();
        await page.locator('.map-result').filter({ hasText: /1 nœud\s*·\s*0 liens/ }).waitFor();
        await page.getByRole('button', { name: 'Effacer le filtre de montant' }).click();
        await page.getByRole('button', { name: 'Nœuds principaux', exact: true }).click();
        if (online) await page.getByRole('checkbox', { name: 'Cibler pour la collecte · Receiver' }).uncheck();
        else assert.equal(await page.getByRole('checkbox').count(),0);
        await page.getByRole('dialog').getByRole('button', { name: 'Fermer', exact: true }).click();
        await page.getByText('3 nœuds', { exact: true }).waitFor();
        if (online) {
          await page.getByRole('button',{name:'Flux',exact:true}).click();
          const canvas=page.locator('canvas.overlay');
          const readPositions=async()=> (await api.inject('/api/v1/projects/sample/atlas/positions')).json().positions;
          for (const [label,mode] of [['Plan','plan'],['Orbite','orbit']]) {
            await page.getByRole('button',{name:label,exact:true}).click();
            await page.getByRole('button',{name:'Vue globale',exact:true}).click();
            const tool=page.getByRole('button',{name:'Organiser',exact:true});
            await tool.click();
            await canvas.waitFor();
            const box=(await canvas.boundingBox())!;
            await page.waitForFunction(()=>!!document.querySelector<HTMLCanvasElement>('canvas.overlay')?.dataset.testKraken);
            const [x,y]=JSON.parse((await canvas.getAttribute('data-test-kraken'))!);
            await page.mouse.move(box.x+x,box.y+y);
            await page.mouse.down();
            await page.mouse.move(box.x+x+31,box.y+y-12,{steps:5});
            const write=page.waitForResponse(r=>r.url().endsWith('/atlas/positions')&&r.request().method()==='PUT');
            await page.mouse.up();
            assert.equal((await write).status(),200);
            const saved=await readPositions();
            assert.ok(saved.some((p:any)=>p.mode===mode && p.node===a.id));
            const undo=page.getByRole('button',{name:'Annuler le déplacement'});
            const reverted=page.waitForResponse(r=>r.url().endsWith('/atlas/positions')&&r.request().method()==='PUT');
            await undo.click();
            assert.equal((await reverted).status(),200);
            assert.ok(!(await readPositions()).some((p:any)=>p.mode===mode));
            const panel = page.getByRole('region', { name: 'Outils de placement' });
            const writePositions = async (label: string) => {
              const response = page.waitForResponse(r => r.url().endsWith('/atlas/positions') && r.request().method() === 'PUT');
              await panel.getByRole('button', { name: label, exact: true }).click();
              assert.equal((await response).status(), 200);
            };
            await writePositions('Rétablir le déplacement');
            assert.deepEqual(await readPositions(), saved);
            await writePositions('Annuler le déplacement');
            await panel.getByRole('button', { name: 'Vider', exact: true }).click();
            await panel.getByLabel('Ajouter un nœud', {exact:true}).fill(b.value);
            await panel.locator('.arrangement-results button').first().click();
            await panel.getByLabel('Sens des relations').selectOption('outgoing');
            await panel.getByRole('button', {name:'Sélectionner le voisinage (2)'}).click();
            await panel.getByText('2 nœuds sélectionnés').waitFor();
            await writePositions('Déplacer vers le haut');
            const moved = (await readPositions()).filter((p:{mode:string}) => p.mode === mode);
            assert.deepEqual(moved.map((p:{node:string}) => p.node).sort(), [b.id, c.id].sort());
            await writePositions('Annuler le déplacement');
            await panel.getByLabel('Sens des relations').selectOption('incoming');
            await panel.getByLabel('Garder les points de départ').uncheck();
            await panel.getByRole('button', {name:'Sélectionner le voisinage (1)'}).click();
            await writePositions('Déplacer à droite');
            assert.deepEqual((await readPositions()).map((p:{node:string}) => p.node), [a.id]);
            if (mode === 'plan') {
              await panel.getByRole('button', {name:'Recalculer le plan'}).click();
              assert.equal((await readPositions()).length, 1);
            }
            await writePositions('Placement automatique');
            assert.deepEqual(await readPositions(), []);
            await tool.click();
          }
        } else assert.equal(await page.getByRole('button',{name:'Organiser',exact:true}).count(),0);
        assert.deepEqual(errors, []);
      }
      const page = await browser.newPage({
        locale: 'fr-FR',
        viewport: { width: 1440, height: 900 },
      });
      await page.addInitScript((id) => {
        localStorage.setItem('tracer.dossier', id);
        localStorage.setItem('tracer.project', 'sample');
      }, one);
      await check(page, true);
      await page.close();
      const context = await browser.newContext({
        locale: 'fr-FR',
        offline: true,
        viewport: { width: 1440, height: 900 },
      });
      const portable = await context.newPage();
      const outgoing: string[] = [];
      portable.on('request', (req) => {
        if (/^https?:/.test(req.url())) outgoing.push(req.url());
      });
      await check(portable, false);
      assert.deepEqual(outgoing, []);
    },
  );
}

test('Le stockage du projet montre et débloque un point isolé sans reprendre sa collecte', {
  skip: !executablePath && 'Chromium absent', timeout: 35000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  const browser = await chromium.launch({ executablePath });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); });
  const { id } = (await api.inject({
    method: 'POST', url: '/api/v1/projects', payload: { name: 'Stockage' },
  })).json();
  const first = await createRun(db, vertex('tron', 'first'), {}, 'Première collecte', false, 1, id);
  const other = await createRun(db, vertex('tron', 'second'), {}, 'Deuxième collecte', false, 1, id);
  await db.atomic(q => pauseCapacity(q, first));
  const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(id => localStorage.setItem('tracer.project', id), id);
  await page.goto(await api.listen({ host: '127.0.0.1', port: 0 }));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  const close = () => dialog.getByRole('button', { name: 'Fermer', exact: true }).click();
  const noOverflow = async () => assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await button('Nœuds principaux').click();
  await page.locator('.project-layer').filter({ hasText: 'Première collecte' }).getByText(/Stockage à vérifier/).waitFor();
  await noOverflow();
  await button('Stockage · Première collecte').click();
  for (const label of ['Quota du nœud principal en Mio','Quota de la carte commune en Mio','Quota du projet en Mio'])
    await dialog.getByLabel(label).waitFor();
  await noOverflow();
  await close();
  await button('Outils du projet').click();
  await button('Stockage du projet').click();
  const member = dialog.locator('.storage-member').filter({ hasText: 'Première collecte' });
  await member.getByText('Stockage à vérifier').waitFor();
  await member.locator('summary').click();
  await noOverflow();
  await member.getByRole('button', { name: 'Vérifier et débloquer' }).click();
  await dialog.getByText(/Stockage débloqué/).waitFor();
  await member.getByText('Stockage à vérifier').waitFor({ state: 'hidden' });
  await member.getByLabel('Quota du nœud principal en Mio').fill('96');
  await member.getByRole('button', { name: 'Appliquer', exact: true }).click();
  await member.locator('summary').getByText(/96 Mio/).waitFor();
  await close();
  await button('Nœuds principaux').click();
  await button('Reprendre l’exploration Première collecte').waitFor();
  assert.equal(await dialog.locator('.layer-storage').count(), 0);
  assert.equal((await api.inject('/api/v1/runs/' + first)).json().status, 'paused');
  assert.equal((await api.inject('/api/v1/runs/' + other)).json().status, 'running');
  await button('Reprendre l’exploration Première collecte').click();
  await button('Mettre l’exploration en pause Première collecte').waitFor();
  assert.deepEqual(errors, []);
});

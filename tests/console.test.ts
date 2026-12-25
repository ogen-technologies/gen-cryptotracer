import test from 'node:test';
import assert from 'node:assert/strict';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { seedExample, exampleId } from '../apps/server/example.ts';
import { createRun, insertNode } from '../apps/server/store.ts';
import { vertex, relation, nativeAsset, type Graph, type Relation } from '../packages/core/model.ts';
import { chromium } from 'playwright';
import { executablePath } from './browser-support.ts';

test('API locale, preuve, note privée, export JSON et isolation entre dossiers', async () => {
  const db = await database('', ':memory:');
  const api = app(db);
  try {
    await seedExample(db);
    await seedExample(db);
    const run = (await api.inject('/api/v1/runs/' + exampleId)).json();
    const prefix = '/api/v1/runs/' + exampleId;
    const get = async (path: string) => {
      const res = await api.inject(path);
      assert.equal(res.statusCode, 200, res.body.slice(0, 200));
      return res.json();
    };
    assert.deepEqual(await get('/api/v1/health'), {
      service: 'gen-cryptotracer',
      status: 'ok',
      database: 'sqlite',
    });
    const g: Graph = await get(prefix + '/graph');
    assert.equal(g.nodes.length, 43);
    assert.equal(
      g.edges.reduce((n, e) => n + e.count, 0),
      49,
    );
    const ev: Relation = (await get(prefix + '/events')).items[0];
    assert.equal(
      (await get(prefix + '/evidence?event=' + encodeURIComponent(ev.id))).proof.tx,
      ev.proof.tx,
    );
    const note = await api.inject({
      method: 'PUT',
      url: prefix + '/note',
      payload: { node: run.root.id, body: 'Contrôle privé' },
    });
    assert.equal(note.statusCode, 200);
    assert.equal(
      (await get(prefix + '/profile?node=' + encodeURIComponent(run.root.id))).note,
      'Contrôle privé',
    );
    const saved = await get(prefix + '/export/json');
    assert.equal(saved.events.length, 49);
    assert.equal(saved.notes[0].body, 'Contrôle privé');
    assert.equal(saved.run.example, true);
    assert.deepEqual(saved.frontier, []);
    const display = await get(prefix + '/events?chain=eth&kind=transfer&asset=eth%3Anative');
    assert.ok(display.total > 0);
    assert.ok(
      display.items.every((e: Relation) => e.proof.chain === 'eth' && e.asset?.id === 'eth:native'),
    );
    const wrong = await api.inject({ url: prefix, headers: { host: 'untrusted.test' } });
    assert.equal(wrong.statusCode, 403);
    const remote = await api.inject({
      method: 'POST',
      url: '/api/v1/runs',
      headers: { origin: 'https://untrusted.test' },
      payload: {},
    });
    assert.equal(remote.statusCode, 403);
    const newRun = await api.inject({
      method: 'POST',
      url: '/api/v1/runs',
      payload: { input: run.root.value, candidate: run.root.id },
    });
    assert.equal(newRun.statusCode, 201);
    const created = newRun.json();
    const rename = (id: string, name: string) => api.inject({
      method: 'PUT', url: '/api/v1/runs/' + id + '/name', payload: { name },
    });
    const renamed = (await rename(created.id, '  Trésorerie — décembre  ')).json();
    assert.deepEqual(renamed, { ...created, name: 'Trésorerie — décembre', revision: created.revision + 1 });
    assert.deepEqual((await rename(created.id, renamed.name)).json(), renamed);
    for (const invalid of [' ', 'x'.repeat(121), 'un\ndeux']) assert.equal((await rename(created.id, invalid)).statusCode, 400);
    assert.equal((await rename(exampleId, 'Test')).statusCode, 403);
    assert.equal((await rename('unknown', 'Test')).statusCode, 404);
    assert.equal((await get('/api/v1/runs')).find((r: { id: string }) => r.id === created.id).name, renamed.name);
    assert.equal(
      (
        await api.inject(
          '/api/v1/runs/' + newRun.json().id + '/evidence?event=' + encodeURIComponent(ev.id),
        )
      ).statusCode,
      404,
    );
  } finally {
    await api.close();
    await db.close();
  }
});

test('Rename the open or a background case without switching investigations', { skip: !executablePath }, async t => {
  const db = await database('', ':memory:'), api = app(db);
  const current = await createRun(db, vertex('tron', 'first'), {}, 'Enquête initiale');
  await createRun(db, vertex('tron', 'second'), {}, 'Dossier secondaire');
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(async () => { await browser.close(); await api.close(); await db.close(); });
  const page = await browser.newPage({ locale: 'fr-FR', viewport: { width: 390, height: 844 } });
  await page.addInitScript(id => localStorage.setItem('tracer.dossier', id), current);
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = page.getByRole('textbox', { name: 'Nom du dossier' });
  await page.locator('.case-switcher').click();
  assert.equal(await page.locator('.atlas-header').getByRole('button', { name: /Renommer/ }).count(), 0);
  await button('Renommer le dossier · Enquête initiale').click();
  assert.equal(await field.inputValue(), 'Enquête initiale');
  await field.fill('  ');
  assert.ok(await button('Enregistrer').isDisabled());
  await field.press('Escape');
  await button('Renommer le dossier · Enquête initiale').click();
  await field.fill('Trésorerie principale');
  await field.press('Enter');
  const title = page.locator('.case-switcher strong');
  await page.locator('.case-row').getByText('Trésorerie principale', { exact: true }).waitFor();
  await button('Renommer le dossier · Dossier secondaire').click();
  await field.fill('Dépôts');
  await button('Enregistrer').click();
  await page.locator('.case-row').getByText('Dépôts', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.reload();
  await title.filter({ hasText: 'Trésorerie principale' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
});

test(
  '100 000 événements restent consultables après agrégation et export CSV',
  { timeout: 120000 },
  async (t) => {
    const db = await database('', ':memory:');
    const api = app(db);
    try {
      const nodes = Array.from({ length: 501 }, (_, i) =>
        vertex('eth', '0x' + (i + 1).toString(16).padStart(40, '0')),
      );
      const id = await createRun(db, nodes[0], {}, 'Banc de 100 000 événements', true),
        prefix = '/api/v1/runs/' + id;
      const count = 100000;
      const outlier = '900719925474099300001';
      const outlierIndex = count - 2;
      await db.atomic(async (q) => {
        for (let i = 1; i < nodes.length; i++)
          await insertNode(q, id, nodes[i], 1, nodes[0].id, 'fixture/' + i);
        for (let start = 0; start < count; start += 100) {
          const args: unknown[] = [];
          const tuples: string[] = [];
          for (let i = start; i < start + 100; i++) {
            const target = nodes[1 + (i % 500)],
              from = i < 500 ? nodes[0] : nodes[1 + ((i + 1) % 500)];
            const tx = '0x' + (i + 1).toString(16).padStart(64, '0');
            const e = relation(
              {
                chain: 'eth',
                tx,
                height: i + 1,
                blockHash: 'rejeu',
                time: i * 1000,
                index: 0,
                position: 'log/0',
                source: 'Fixture',
                raw: {},
              },
              from,
              target,
              'transfer',
              nativeAsset('eth'),
              i === outlierIndex ? outlier : '9007199254740993',
            );
            e.id = 'fixture/' + (i + 1);
            const data = [
              id,
              e.id,
              from.id,
              target.id,
              e.kind,
              e.asset!.id,
              e.amount,
              e.proof.time,
              e.proof.height,
              tx,
              e.proof.position,
              JSON.stringify(e),
            ];
            tuples.push('(' + data.map((_, j) => '$' + (args.length + j + 1)).join(',') + ')');
            args.push(...data);
          }
          await q.rows(
            'INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES ' +
              tuples.join(','),
            args,
          );
        }
        await q.rows("UPDATE runs SET event_count=$2,status='complete' WHERE id=$1", [id, count]);
      });
      const read = async (path: string) => {
        const res = await api.inject(prefix + path);
        assert.equal(res.statusCode, 200, res.body.slice(0, 150));
        return res.json();
      };
      const g: Graph = await read('/graph?mode=compact');
      const weights = (await read(
        '/flows?mode=compact',
      )) as import('../packages/core/flows.ts').FlowMap;
      assert.equal(
        weights.pairs.reduce((n, p) => n + p.transactions, 0),
        count,
      );
      assert.equal(
        weights.pairs.flatMap((p) => p.volumes).reduce((n, v) => n + BigInt(v.ab) + BigInt(v.ba), 0n),
        BigInt(count - 1) * 9007199254740993n + BigInt(outlier),
      );
      const from = nodes[1 + ((outlierIndex + 1) % 500)], to = nodes[1 + (outlierIndex % 500)];
      const detail: Graph = await read('/graph?mode=full');
      const peak = detail.edges.find(edge => edge.from === from.id && edge.to === to.id);
      assert.equal(peak?.majorTransfer, true);
      const full = await read('/flows?mode=full') as import('../packages/core/flows.ts').FlowMap;
      assert.ok(full.pairs.some(pair => pair.majorTransfer && [pair.a, pair.b].includes(from.id) && [pair.a, pair.b].includes(to.id)));
      assert.equal(g.grouped, true);
      assert.equal(
        g.nodes.reduce((n, v) => n + (v.count ?? 1), 0),
        501,
      );
      assert.equal(
        g.edges.reduce((n, e) => n + e.count, 0),
        count,
      );
      const group = g.nodes.find((v) => v.count === 500)!;
      assert.equal((await read('/nodes?group=' + encodeURIComponent(group.id))).total, 500);
      const found = await read('/nodes?search=' + nodes[321].value);
      assert.equal(found.total, 1);
      const p = await read('/profile?node=' + encodeURIComponent(nodes[321].id));
      assert.deepEqual(
        p.path.nodes.map((n: any) => n.id),
        [nodes[0].id, nodes[321].id],
      );
      const focus: Graph = await read('/graph?focus=' + encodeURIComponent(nodes[321].id));
      assert.ok(focus.edges.some((e) => e.eventId === p.path.events[0]));
      assert.equal(
        (await read('/evidence?event=' + encodeURIComponent(p.path.events[0]))).to.id,
        nodes[321].id,
      );
      assert.equal((await read('/events?limit=1&offset=99999')).total, count);
      const csv = await api.inject(prefix + '/export/csv');
      assert.equal(csv.statusCode, 200);
      assert.equal(csv.body.trimEnd().split('\r\n').length, count + 1);
      assert.match(csv.body, /9007199254740993/);
      await t.test(
        'Chromium passe de la vue agrégée à une adresse et à la preuve de son chemin',
        { skip: executablePath ? false : 'Chromium absent.' },
        async () => {
          const address = await api.listen({ host: '127.0.0.1', port: 0 });
          const browser = await chromium.launch({
            executablePath,
            args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'],
          });
          try {
            const page = await browser.newPage({ locale: 'fr-FR' });
            await page.addInitScript((run) => localStorage.setItem('tracer.dossier', run), id);
            await page.goto(address, { waitUntil: 'domcontentloaded' });
            await page.locator('.map-summary').filter({ hasText: 'replié' }).waitFor();
            await page.getByRole('button', { name: 'Navigateur', exact: true }).click();
            await page.getByRole('button', { name: 'Tout déplier', exact: true }).click();
            await page.getByRole('button', { name: 'Types de liens' }).click();
            await page.getByRole('radio', { name: 'Complet', exact: true }).check();
            await page.getByTitle(/1\s000 liens affichés sur 1\s000/).waitFor();
            await page.getByRole('radio', { name: 'Essentiels' }).check();
            await page.getByTitle(/850 liens affichés sur 1\s000/).waitFor();
            await page.getByText('150 masqués', {exact:true}).waitFor();
            await page.keyboard.press('Escape');
            let reads = 0;
            page.on('request', (req) => {
              if (/\/(graph|flows)$/.test(new URL(req.url()).pathname)) reads++;
            });
            await page.getByRole('button', { name: 'Flux', exact: true }).click();
            await page.locator('.flow-legend').waitFor();
            assert.match(
              await page.locator('.flow-legend i').evaluate((el) => getComputedStyle(el).backgroundImage),
              /linear-gradient\(.*38, 134, 255.*24, 236, 255.*47, 255, 78.*255, 226, 48.*255, 51, 57/,
            );
            const firstReads = reads;
            await page.getByLabel('Mesure des liens').selectOption('volume');
            await page.getByLabel('Actif des flux').selectOption({ index: 1 });
            await page.locator('.flow-legend').filter({ hasText: 'ETH' }).waitFor();
            const overlay = page.locator('canvas.overlay'),
              bounds = (await overlay.boundingBox())!;
            await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
            await page.mouse.down();
            await page.mouse.move(bounds.x + bounds.width / 2 + 50, bounds.y + bounds.height / 2 + 25, {
              steps: 4,
            });
            await page.mouse.up();
            await page.getByRole('button', { name: 'Zoom avant', exact: true }).click();
            const readCamera = () =>
              page.locator('canvas.surface').evaluate(async (el) => {
                await new Promise<void>((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => done())),
                );
                const gl = (el as HTMLCanvasElement).getContext('webgl2')!;
                const program = gl.getParameter(gl.CURRENT_PROGRAM);
                const get = (name: string) =>
                  gl.getUniform(program, gl.getUniformLocation(program, name)!);
                return [get('scale'), ...get('center'), ...get('rotation'), get('inverseDistance')];
              });
            const orbitCamera = await readCamera();
            await page.getByRole('button', { name: 'Plan', exact: true }).click();
            await page.getByRole('button', { name: 'Zoom arrière', exact: true }).click();
            const planCamera = await readCamera();
            assert.equal(planCamera.at(-1), 0);
            assert.ok(orbitCamera.at(-1)! > 0);
            await page.getByRole('button', { name: 'Orbite', exact: true }).click();
            assert.deepEqual(await readCamera(), orbitCamera);
            await page.getByRole('button', { name: 'Plan', exact: true }).click();
            assert.deepEqual(await readCamera(), planCamera);
            await page.getByRole('button', { name: 'Orbite', exact: true }).click();
            assert.equal(reads, firstReads);
            await page.getByRole('button', { name: 'Comparer deux points' }).click();
            const sheet = page.getByRole('region', { name: 'Flux entre deux points' });
            await sheet.getByLabel('Rechercher le point B').fill(nodes[321].value);
            await sheet.getByTitle(nodes[321].value, { exact: true }).click();
            await sheet
              .getByRole('cell', { name: /0,009007199254740993 ETH/ })
              .first()
              .waitFor();
            assert.equal(await sheet.locator('.flow-stats b').first().textContent(), '1');
            await sheet.getByRole('tab', { name: 'Activité' }).click();
            await sheet.locator('.flow-proofs button').first().click();
            await page.getByRole('region', { name: 'Preuve de la relation' }).waitFor();
            await page.getByRole('button', { name: 'Fiche précédente' }).click();
            await sheet.getByText('Preuves des événements').waitFor();
            await page.getByRole('button', { name: 'Fermer l’inspection' }).click();
            await page.getByRole('button', { name: 'Flux', exact: true }).click();
            await page.getByRole('button', { name: 'Table des nœuds', exact: true }).click();
            await page.getByLabel('Rechercher un nœud').fill(nodes[321].value);
            await page.locator('.node-table tbody button').click();
            await page.getByRole('button', { name: 'Isoler le chemin' }).click();
            await page.getByText('Chemin isolé', { exact: true }).waitFor();
            await page.getByText('Preuves du chemin').click();
            await page.getByRole('button', { name: 'Étape 1' }).click();
            await page.getByRole('heading', { name: 'Preuve de la relation' }).waitFor();
            await page
              .getByRole('region', { name: 'Preuve de la relation' })
              .getByText(nodes[321].value, { exact: true })
              .waitFor();
          } finally {
            await browser.close();
          }
        },
      );
    } finally {
      await api.close();
      await db.close();
    }
  },
);

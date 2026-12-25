import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, firefox } from 'playwright';
import { executablePath } from './browser-support.ts';
import { database } from '../apps/server/db.ts';
import { app } from '../apps/server/app.ts';
import { createRun, insertNode, insertEvent } from '../apps/server/store.ts';
import { payment } from './simulation-store.ts';

for (const name of ['Chromium', 'Firefox'] as const) {
  const binary =
    name === 'Chromium'
      ? executablePath
      : process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE || firefox.executablePath();
  test(
    name + ' previews, excludes and restores a branch through bilingual storage controls',
    { skip: !binary || !existsSync(binary), timeout: 40000 },
    async (t) => {
      const db = await database('', ':memory:'),
        api = app(db);
      t.after(async () => {
        await api.close();
        await db.close();
      });
      const edge = payment(1, 'Source', 'Selected', 90),
        id = await createRun(db, edge.from, { explorationMode: 'manual' }, 'Storage UI');
      await db.atomic(async (q) => {
        await insertNode(q, id, edge.to, 1, edge.from.id, edge.id);
        await insertEvent(q, id, edge);
      });
      const url = await api.listen({ host: '127.0.0.1', port: 0 });
      const browser = await (name === 'Chromium' ? chromium : firefox).launch({
        executablePath: binary,
        ...(name === 'Chromium'
          ? { args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'] }
          : {}),
      });
      t.after(() => browser.close());
      const page = await browser.newPage({
        locale: 'en-US',
        viewport: { width: 1280, height: 840 },
      });
      page.setDefaultTimeout(7500);
      await page.addInitScript((id) => localStorage.setItem('tracer.dossier', id), id);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(url);
      await page.locator('.case-switcher').click();
      await page.getByRole('button', { name: 'Storage · Storage UI' }).click();
      const quota = page.getByLabel('Case quota in MiB');
      await quota.fill('12');
      await page.getByRole('button', { name: 'Apply', exact: true }).click();
      await page.getByText('12 MiB', { exact: false }).first().waitFor();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByRole('button', { name: 'Node table', exact: true }).click();
      await page
        .locator('.node-table tr')
        .filter({ hasText: 'Selected' })
        .getByRole('checkbox')
        .check();
      await page.getByRole('button', { name: 'Remove selected nodes' }).click();
      await page.getByText('1 affected node', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Confirm exclusion' }).click();
      await page.getByRole('dialog', { name: 'Remove branch' }).waitFor({ state: 'hidden' });
      assert.equal(
        (await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, edge.to.id])).length,
        0,
      );
      await page.getByRole('combobox', { name: 'Language / Langue' }).selectOption('fr');
      await page.locator('.case-switcher').click();
      await page.getByRole('button', { name: 'Stockage · Storage UI' }).click();
      await page.getByRole('button', { name: 'Réintégrer' }).click();
      await page.getByRole('button', { name: 'Réintégrer' }).waitFor({ state: 'hidden' });
      assert.equal(
        (await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [id, edge.to.id])).length,
        1,
      );
      assert.deepEqual(errors, []);
    },
  );
}

import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { seedExample } from '../apps/server/example.ts';
import { executablePath } from './browser-support.ts';

test('English and French share the case, draft notes and exact amounts across language switches', {
  skip: !executablePath && 'Chromium unavailable', timeout: 35_000,
}, async t => {
  const db = await database('', ':memory:');
  const api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  await seedExample(db);
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  const language = page.getByRole('combobox', { name: 'Language / Langue' });
  await page.getByRole('button', { name: 'Create a project', exact: true }).waitFor();
  await page.getByText('Multichain flows', { exact: true }).waitFor();
  if (process.env.TRACER_SCREENSHOTS) {
    await page.locator('.map-stage[data-motion="idle"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'atlas-en.png') });
  }
  const search = page.locator('.atlas-locator input');
  await search.fill('deposit contract');
  await page.getByRole('option', { name: /Deposit contract/ }).waitFor();
  await search.press('Escape');
  await page.getByRole('button', { name: 'Inspector', exact: true }).click();
  await page.getByRole('button', { name: 'Assets', exact: true }).click();
  await page.getByText('0.25 ETH', { exact: true }).waitFor();
  await page.getByText('47 ONDO', { exact: true }).waitFor();
  if (process.env.TRACER_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.TRACER_SCREENSHOTS, 'holdings-en.png') });
  await language.selectOption('fr');
  await page.getByText('0,25 ETH', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Résumé', exact: true }).click();
  await page.getByRole('button', { name: 'Note privée' }).click();
  await page.getByRole('textbox', { name: 'Note privée', exact: true }).fill('Adresse');
  await language.selectOption('en');
  assert.equal(await page.getByRole('textbox', { name: 'Private note', exact: true }).inputValue(), 'Adresse');
  await language.selectOption('fr');
  await page.reload();
  await page.getByRole('button', { name: 'Créer un projet', exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'fr');
  assert.deepEqual(errors, []);
});

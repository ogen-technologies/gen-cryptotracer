import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { app } from '../apps/server/app.ts';
import { createAtlas } from '../apps/server/atlas-storage.ts';
import { database } from '../apps/server/db.ts';
import { createRun } from '../apps/server/store.ts';
import { claimAccount, collectAccount } from '../apps/server/profile-worker.ts';
import { capacities } from '../apps/server/jobs.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { tronAccount } from '../apps/server/adapters/tron-account.ts';
import { tron } from '../apps/server/adapters/tron.ts';
import { publicTag, tronscanNames, tronscanOrigin } from '../apps/server/adapters/tronscan.ts';
import { accountIdentity, tronUsdt } from '../packages/core/labels.ts';
import { nameVersionFor, rankedNames } from '../packages/core/account-profile.ts';
import { vertex } from '../packages/core/model.ts';
import { baseCheck } from '../packages/core/input.ts';

const wallet = vertex('tron', 'TV6MuMXfmLbBqPZvBHdwFsDnQeVfnmiuSi');
const empty = { blueTag: '', greyTag: '', redTag: '', publicTag: '' };

test('TRONSCAN · seuls les noms publics explicites sont des identités', () => {
  assert.equal(publicTag({ ...empty, publicTag: '  Binance-\u202eHot 2  ' }, wallet.value), 'Binance-Hot 2');
  assert.equal(publicTag(empty, wallet.value), undefined);
  assert.equal(publicTag({ blueTag: 'Projet', greyTag: 'Exchange', redTag: 'Risk' }, wallet.value), undefined);
  assert.equal(publicTag({ ...empty, publicTag: null }, wallet.value), undefined);
  for (const bad of [{}, { name: 'Faux' }, { ...empty, publicTag: 5 }, { ...empty, success: false },
    { ...empty, address: tronUsdt, publicTag: 'Autre compte' }, { code: 401, message: 'invalid' }])
    assert.throws(() => publicTag(bad, wallet.value), /TRONSCAN/);
  assert.equal(nameVersionFor(wallet.id), 2);
  assert.equal(nameVersionFor('eth:account:0x0'), 1);
});

test('TRONSCAN · lecture partagée en Base58 avec clé dédiée et sans redirection', async t => {
  const calls: { url: URL; init: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url), init });
    return Response.json({ ...empty, publicTag: 'Binance-Hot 2' });
  });
  const lookup = tronscanNames('scan-test');
  const hex = Buffer.from(baseCheck.decode(wallet.value)).toString('hex');
  assert.deepEqual(await Promise.all([lookup(wallet.value), lookup(hex)]), ['Binance-Hot 2', 'Binance-Hot 2']);
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url.origin, tronscanOrigin);
  assert.equal(url.pathname, '/api/account/tag');
  assert.deepEqual(Object.fromEntries(url.searchParams), { address: wallet.value, type: '1' });
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('TRON-PRO-API-KEY'), 'scan-test');
});

test('TRONSCAN · le compte et le contrat restent indépendants, les avoirs ne demandent aucun nom', async () => {
  let queries = 0;
  const inspect = tronAccount('https://node.test', 'https://index.test',
    async () => { throw Error('node offline'); },
    async () => ({ success: true, data: [] }),
    async () => { queries++; return 'Nom observé'; });
  const reading = new AccountReading();
  await inspect(wallet, 'identity', reading, async () => []);
  assert.equal(reading.snapshot.names[0].value, 'Nom observé');
  assert.deepEqual(reading.snapshot.coverage.map(c => c.state), ['unavailable', 'covered']);
  const contract = vertex('tron', tronUsdt, 'contract');
  const code = new AccountReading();
  await inspect(contract, 'identity', code, async () => []);
  assert.equal(code.snapshot.names[0].value, 'Nom observé');
  assert.equal(accountIdentity(contract.id, code.snapshot.names[0]).name, 'USDT');
  await inspect(wallet, 'assets', new AccountReading(), async () => []);
  assert.equal(queries, 2);
});

test('Atlas · un ancien relevé récupère le nom TRONSCAN, le conserve sur panne et accepte un retrait confirmé', async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const project = randomUUID();
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Noms',1)", [project]);
  const atlas = await createAtlas(db, project);
  await createRun(db, wallet, { explorationMode: 'manual' }, 'Essai', false, 0, project);
  const now = Date.now();
  const old = { observedAt: now, nameLookupVersion: 1, names: [], facts: [], coverage: [] };
  await db.rows("INSERT INTO profile_snapshots(run,node,part,observed,data) VALUES($1,$2,'identity',$3,$4)",
    [atlas, wallet.id, now, JSON.stringify(old)]);
  await db.rows("INSERT INTO profile_requests(run,node,part,state,requested,finished) VALUES($1,$2,'identity','done',$3,$3)",
    [atlas, wallet.id, now]);
  const base = '/api/v1/projects/' + project + '/atlas';
  const profile = '/profile?node=' + wallet.id;
  const read = async (tail: string) => {
    const r = await api.inject(base + tail);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  const start = async (refresh = false) => {
    const r = await api.inject({ method: 'POST', url: base + '/profile',
      payload: { node: wallet.id, part: 'identity', refresh } });
    assert.equal(r.statusCode, 202, r.body);
  };
  let mode = 'ok', calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (new URL(url).origin === tronscanOrigin) {
      calls++;
      if (mode === 'denied') return new Response('private response', { status: 401 });
      return Response.json(mode === 'empty' ? empty : { ...empty, publicTag: 'Binance-Hot 2' });
    }
    return Response.json({ address: wallet.value, account_name: Buffer.from('Nom déclaré').toString('hex') });
  });
  const adapter = tron('https://index.test', 'https://node.test');
  const collect = async () => {
    const ticket = await claimAccount(db, capacities(1));
    assert.equal(ticket?.run, atlas);
    await collectAccount(db, adapter, ticket!);
    return read(profile + '&part=identity');
  };
  await Promise.all([start(), start()]);
  const first = await collect();
  assert.deepEqual(first.snapshot.names.map((n: { value: string }) => n.value), ['Binance-Hot 2', 'Nom déclaré']);
  assert.equal(first.snapshot.nameLookupVersion, 2);
  await start();
  assert.equal(await claimAccount(db, capacities(1)), undefined);
  for (const suffix of ['', '&part=export']) {
    const sheet = await read(profile + suffix);
    assert.equal(sheet.node.label, 'Binance-Hot 2');
    assert.equal(sheet.publicLabel.publisher, 'TRONSCAN');
    assert.ok(sheet.publicLabel.source.includes(wallet.value));
    assert.equal(sheet.publicLabel.asOf, new Date(first.snapshot.observedAt).toISOString().slice(0, 10));
  }
  assert.equal((await read('/nodes?search=hot%202')).items[0].label, 'Binance-Hot 2');
  assert.equal((await read('/graph?mode=full')).nodes[0].label, 'Binance-Hot 2');
  assert.equal(calls, 1);
  mode = 'denied';
  await start(true);
  const partial = await collect();
  assert.match(partial.attempt.issues.join(' '), /TRONSCAN_API_KEY/);
  assert.ok(partial.attempt.retryAt > Date.now());
  assert.equal(rankedNames(partial.snapshot.names)[0].observedAt, first.snapshot.observedAt);
  assert.equal((await read(profile)).node.label, 'Binance-Hot 2');
  mode = 'empty';
  await db.rows('UPDATE profile_requests SET retry_at=0 WHERE run=$1', [atlas]);
  await start(true);
  const cleared = await collect();
  assert.deepEqual(cleared.attempt.issues, []);
  assert.equal((await read(profile)).node.label, 'Nom déclaré');
  assert.equal((await read('/nodes?search=hot%202')).total, 0);
});

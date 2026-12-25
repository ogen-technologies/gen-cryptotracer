import assert from 'node:assert/strict';
import { baseCheck } from '../packages/core/input.ts';
import { vertex, allChains } from '../packages/core/model.ts';
import { app } from '../apps/server/app.ts';
import { createRun, control, getRun, insertNode } from '../apps/server/store.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { writeAccountSnapshot } from '../apps/server/profile-snapshots.ts';
import { capacities } from '../apps/server/jobs.ts';
import { claimAccount, collectAccount } from '../apps/server/profile-worker.ts';
import { SourceError } from '../apps/server/adapters/base.ts';
import { tronAccount } from '../apps/server/adapters/tron-account.ts';
import { tron } from '../apps/server/adapters/tron.ts';
import { explore } from '../apps/server/scheduler.ts';
import type { Adapters } from '../apps/server/engine.ts';
import type { Store } from '../apps/server/db.ts';
import { nameLookupVersion, type AccountSection } from '../packages/core/account-profile.ts';

export const address = (n: number) =>
  baseCheck.encode(Uint8Array.from([65, ...Array(19).fill(0), n]));
export async function verifyAccountProfiles(db: Store) {
  const root = vertex('tron', address(1)),
    id = await createRun(db, root);
  await control(db, id, 'pause');
  const api = app(db),
    path = '/api/v1/runs/' + id + '/profile';
  const get = async (part: string, extra = '') => {
    const r = await api.inject(path + '?part=' + part + '&node=' + root.id + extra);
    assert.equal(r.statusCode, 200, r.body);
    return r.json<AccountSection>();
  };
  const start = async (part: string, refresh = false) => {
    const r = await api.inject({
      method: 'POST',
      url: path,
      payload: { node: root.id, part, refresh },
    });
    assert.equal(r.statusCode, 202, r.body);
  };
  let mode: 'ok' | 'repeat' | 'quota' | 'empty' = 'ok',
    pages = 0;
  const amounts = Array.from({ length: 28 }, (_, i) => ({
    [address(i + 10)]: String(9007199254740993000n + BigInt(i)),
  }));
  const adapter = {
    ...tron(),
    inspect: tronAccount(
      'https://node.test',
      'https://index.test',
      async () => ({}),
      async (endpoint, params) => {
        if (endpoint === 'v1/trc20/info')
          return {
            success: true,
            data: params.contract_list.split(',').map((token: string) => ({
              contract_address: token,
              name: 'Jeton identique',
              symbol: 'SAME',
              decimals: 6,
            })),
          };
        pages++;
        if (mode === 'quota') throw new SourceError('Quota HTTP 429 · index.test', 60000);
        if (mode === 'empty') return { success: true, data: [], meta: {} };
        if (!params.fingerprint || mode === 'repeat')
          return { success: true, data: amounts.slice(0, 15), meta: { fingerprint: 'suite' } };
        assert.equal(params.fingerprint, 'suite');
        return { success: true, data: amounts.slice(15), meta: {} };
      },
    ),
  };
  const adapters = Object.fromEntries(allChains.map((chain) => [chain, adapter])) as Adapters;
  try {
    await start('identity');
    await explore(db, adapters, { untilIdle: true });
    assert.equal(pages, 0);
    assert.equal((await get('identity')).snapshot?.facts[0].value, 'Compte non activé');
    const legacy = (await get('identity')).snapshot!;
    delete legacy.nameLookupVersion;
    await db.rows("UPDATE profile_snapshots SET data=$3 WHERE run=$1 AND node=$2 AND part='identity'", [id, root.id, JSON.stringify(legacy)]);
    await start('identity');
    assert.equal((await get('identity')).state, 'queued');
    await explore(db, adapters, { untilIdle: true });
    assert.equal((await get('identity')).snapshot?.nameLookupVersion, nameLookupVersion);
    await start('identity');
    assert.equal((await get('identity')).state, 'done');
    assert.equal((await get('assets')).state, 'idle');
    await Promise.all([start('assets'), start('assets')]);
    const claims = await Promise.all([
      claimAccount(db, capacities(1)),
      claimAccount(db, capacities(1)),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    await collectAccount(
      db,
      adapter,
      claims.find((t) => !!t)!,
    );
    const first = await get('assets');
    assert.equal(first.total, 28);
    assert.equal(first.items.length, 25);
    assert.equal(
      first.items.every((h) => h.symbol === 'SAME' && h.category === 'token'),
      true,
    );
    assert.equal((await get('assets', '&offset=25')).items.length, 3);
    const item = (await get('assets', '&search=' + address(10))).items[0];
    assert.equal(item.amount, '9007199254740993000');
    assert.equal((await get('assets', '&search=%25')).total, 0);
    await start('assets');
    assert.equal(await claimAccount(db, capacities(1)), undefined);
    const before = (await getRun(db, id))!;
    for (const failure of ['repeat', 'quota'] as const) {
      mode = failure;
      await db.rows('UPDATE profile_requests SET retry_at=0 WHERE run=$1', [id]);
      await start('assets', true);
      await explore(db, adapters, { untilIdle: true });
      const after = await get('assets');
      assert.equal(after.snapshot?.observedAt, first.snapshot?.observedAt);
      assert.equal(after.total, 28);
      assert.match(after.attempt!.issues.join(' '), failure === 'repeat' ? /répète/ : /Quota/);
    }
    // A provider quota applies even to a manual refresh.
    await start('assets', true);
    assert.equal(await claimAccount(db, capacities(1)), undefined);
    mode = 'empty';
    await db.rows('UPDATE profile_requests SET retry_at=0 WHERE run=$1', [id]);
    await start('assets', true);
    await explore(db, adapters, { untilIdle: true });
    assert.equal((await get('assets')).total, 0);
    assert.equal((await getRun(db, id))!.status, 'paused');
    const refreshed = (await getRun(db, id))!;
    assert.equal(refreshed.graphRevision, before.graphRevision + 1);
    assert.equal(refreshed.structureRevision, before.structureRevision);
    assert.equal((await getRun(db, id))!.events, 0);
    const kraken = vertex('tron', 'TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76');
    await insertNode(db, id, kraken, 1, root.id);
    const read = async (tail: string) => {
      const response = await api.inject('/api/v1/runs/' + id + tail);
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    const hit = await read('/nodes?search=krAKen');
    assert.equal(hit.total, 1);
    assert.equal(hit.items[0].label, 'Kraken: Hot Wallet');
    const profile = await read('/profile?node=' + kraken.id + '&part=export');
    assert.equal(profile.publicLabel.publisher, 'TRONSCAN');
    assert.ok(profile.publicLabel.source.includes(kraken.value));
    assert.equal(profile.identity.state, 'idle');

    const info = new AccountReading();
    const source = { label: 'Compte TRON confirmé', source: 'node.test', state: 'covered' as const, names: true };
    info.snapshot.coverage.push(source);
    info.fact(source, 'Nom déclaré sur TRON', 'Atelier 25%', 'declared');
    info.fact(source, 'Nom du contrat', 'Contrat Atelier', 'contract');
    const revision = (await getRun(db, id))!.structureRevision!;
    const save = (reading: AccountReading) => db.atomic(q => writeAccountSnapshot(q, id, root.id, 'identity', reading));
    await save(info);
    const changed = (await getRun(db, id))!.structureRevision!;
    assert.equal(changed, revision + 1);
    await save(info);
    assert.equal((await getRun(db, id))!.structureRevision, changed);
    assert.equal((await read('/nodes?search=25%25')).items[0].label, 'Contrat Atelier');
    assert.equal((await read('/nodes?search=unmatched%25')).total, 0);
    const graph = await read('/graph?mode=compact&pin=' + kraken.id);
    assert.equal(graph.nodes.find((n: {id: string}) => n.id === root.id).label, 'Contrat Atelier');
    assert.equal(graph.nodes.find((n: {id: string}) => n.id === kraken.id).label, 'Kraken: Hot Wallet');
    // A definitive empty reading withdraws obsolete aliases from both search and the map.
    const cleared = new AccountReading();
    cleared.snapshot.coverage.push(source);
    await save(cleared);
    assert.equal((await read('/nodes?search=Atelier')).total, 0);
    assert.equal((await read('/seeds'))[0].label, undefined);
    await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + id });
    for (const table of ['profile_requests', 'profile_snapshots', 'profile_assets'])
      assert.deepEqual(await db.rows('SELECT node FROM ' + table + ' WHERE run=$1', [id]), []);
  } finally {
    await api.close();
  }
}

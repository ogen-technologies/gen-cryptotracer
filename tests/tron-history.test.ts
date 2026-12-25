import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database } from '../apps/server/db.ts';
import { createRun, getRun, control, graph } from '../apps/server/store.ts';
import { tron, decodeTron } from '../apps/server/adapters/tron.ts';
import { explore } from '../apps/server/scheduler.ts';
import type { Adapters } from '../apps/server/engine.ts';
import { app } from '../apps/server/app.ts';
import { resolveInput, tronAddress } from '../packages/core/input.ts';
import { vertex, allChains, type Relation } from '../packages/core/model.ts';
import type { Data } from '../apps/server/adapters/base.ts';

// Public USDT transfer, mainnet block 88225136. Use the recipient: it did not call the contract.
const sample = JSON.parse(readFileSync(new URL('./fixtures/tron-usdt.json', import.meta.url), 'utf8'));
const tx = sample.tx.txID,
  pin = sample.header.block_header.raw_data;
const recipient = vertex('tron', tronAddress(sample.info.log[0].topics[2].slice(-40)));
const sender = tronAddress(sample.info.log[0].topics[1].slice(-40));
const confirmedBlock = {
  ...sample.header,
  transactions: sample.orderedTxIds.map((txID: string) => ({ txID })),
};
type PageRead = (stream: string, url: URL) => Data | Response;
function source(t: TestContext, page: PageRead, account: () => Data = () => ({})) {
  const stages: string[] = [],
    transactions: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const loc = new URL(url),
      path = loc.pathname.split('/');
    let response: Data | Response;
    if (path[1] === 'v1') {
      const stream = path.slice(4).join('/');
      stages.push(stream);
      assert.equal(loc.searchParams.get('max_timestamp'), String(pin.timestamp));
      assert.equal(loc.searchParams.get('only_confirmed'), 'true');
      response = page(stream, loc);
    } else {
      const body = JSON.parse(String(options.body));
      switch (path.at(-1)) {
        case 'getnowblock':
        case 'getblockbynum':
          response = confirmedBlock;
          break;
        case 'gettransactionbyid':
          transactions.push(body.value);
          response = sample.tx;
          break;
        case 'gettransactioninfobyid':
          response = sample.info;
          break;
        case 'getaccount':
          assert.equal(body.address, recipient.value);
          response = account();
          break;
        default:
          throw Error('Méthode inattendue.');
      }
    }
    return response instanceof Response ? response : Response.json(response);
  });
  const adapter = tron('https://index.test', 'https://node.test');
  return {
    adapters: Object.fromEntries(allChains.map((c) => [c, adapter])) as Adapters,
    stages,
    transactions,
  };
}
const empty = () => ({ success: true, data: [], meta: {} });
const indexed = () => ({
  success: true,
  data: [{ transaction_id: tx }, { transaction_id: tx }],
  meta: {},
});
test('the three TRON indexes keep inclusive bounds and unchanged filters across fingerprints', async (t) => {
  const seen: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const u = new URL(url); seen.push(u);
    return Response.json({ success: true, data: [], meta: u.searchParams.has('fingerprint') ? {} : { fingerprint:'next' } });
  });
  const a = tron('https://index.test', 'https://node.test');
  const anchor = {height:1,time:90_000,hash:'pin'};
  const { options } = await import('../packages/core/model.ts');
  for (const stream of a.historyStreams!) {
    const settings = options({after:30_000,before:60_000});
    const first = await a.history(recipient, anchor, {stream}, settings);
    const second = await a.history(recipient, anchor, first.next!, settings);
    assert.equal(second.next,null);
  }
  assert.equal(seen.length,6);
  for (const url of seen) {
    assert.equal(url.searchParams.get('min_timestamp'),'30000');
    assert.equal(url.searchParams.get('max_timestamp'),'60000');
  }
  assert.deepEqual(await a.history(recipient,anchor,{},options({after:100_000})),{ids:[],next:null,skipped:true});
  assert.equal(seen.length, 6);
});

test('a bounded empty period on an activated TRON wallet remains a valid empty result', async t => {
  const { adapters } = source(t,empty,()=>{ throw Error('Empty period must not consult account activation'); });
  const db = await database('', ':memory:');
  t.after(()=>db.close());
  const id = await createRun(db, recipient, {after:pin.timestamp - 3_000});
  await explore(db,adapters,{untilIdle:true});
  assert.equal((await getRun(db,id))?.status,'complete');
  assert.equal((await db.rows('SELECT 1 FROM gaps WHERE run=$1',[id])).length,0);
});
test('TRON depuis une adresse sans transaction ordinaire, reçu USDT entrant et preuve dans le graphe', async (t) => {
  const { adapters, stages, transactions } = source(t, (stream) =>
    stream === 'transactions/trc20' ? indexed() : empty(),
  );
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, recipient, { maxDepth: 1, direction: 'in' });
  await explore(db, adapters, { untilIdle: true });
  const r = (await getRun(db, id))!,
    g = await graph(db, r);
  assert.equal(r.status, 'limited');
  assert.equal(r.nodes, 2);
  assert.equal(r.events, 1);
  assert.deepEqual(stages.sort(), ['internal-transactions', 'transactions', 'transactions/trc20']);
  assert.deepEqual(transactions, [tx]);
  const [row] = await db.rows('SELECT payload FROM events WHERE run=$1', [id]);
  const e: Relation = JSON.parse(row.payload);
  assert.equal(e.from.value, sender);
  assert.equal(e.to.id, recipient.id);
  assert.equal(e.asset?.symbol, 'USDT');
  assert.equal(e.asset?.decimals, 6);
  assert.equal(e.amount, BigInt('0x' + sample.info.log[0].data).toString());
  assert.equal(e.proof.index, 5);
  assert.equal(e.proof.height, pin.number);
  assert.equal(e.proof.blockHash, sample.header.blockID);
  assert.ok(g.edges.some((edge) => edge.eventId === e.id));
});

test('TRON collecte les jetons même si un autre index refuse l’accès et expose les lignes illisibles', async (t) => {
  const { adapters } = source(t, (stream) =>
    stream === 'transactions'
      ? new Response('invalid API key', { status: 403 })
      : stream === 'transactions/trc20'
        ? indexed()
        : { success: true, data: [{ internal_tx_id: 'a'.repeat(64) }] },
  );
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, recipient, { direction: 'in', stops: [vertex('tron', sender).id] });
  await explore(db, adapters, { untilIdle: true });
  const r = (await getRun(db, id))!;
  assert.equal(r.events, 1);
  const gaps = await db.rows('SELECT reason FROM gaps WHERE run=$1', [id]);
  assert.ok(gaps.some((g) => g.reason.includes('403')));
  assert.ok(gaps.some((g) => g.reason.includes('illisible')));
});

test('trois historiques vides sont confrontés au compte et une ancienne enquête vide se revérifie via l’API', async (t) => {
  let state: Data = {},
    hasTransfers = false;
  const { adapters, stages } = source(
    t,
    (stream, url) =>
      hasTransfers && stream === 'transactions/trc20' && url.pathname.includes(recipient.value)
        ? indexed()
        : empty(),
    () => state,
  );
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, recipient, { direction: 'in', maxDepth: 1 });
  await explore(db, adapters, { untilIdle: true });
  const first = (await getRun(db, id))!;
  assert.equal(first.status, 'complete');
  assert.match(first.reason, /aucun compte activé/);
  // Releases prior to the corroboration check persisted an empty reason and just one history job.
  await db.rows("UPDATE runs SET reason='' WHERE id=$1", [id]);
  await db.rows("DELETE FROM jobs WHERE run=$1 AND task IN ('index','account')", [id]);
  state = { address: recipient.value, create_time: pin.timestamp - 3000 };
  const api = app(db);
  t.after(() => api.close());
  const recheck = () =>
    api.inject({ method: 'POST', url: '/api/v1/runs/' + id + '/actions/recheck', payload: {} });
  assert.equal((await recheck()).statusCode, 200);
  assert.equal((await recheck()).statusCode, 200);
  await explore(db, adapters, { untilIdle: true });
  const partial = (await getRun(db, id))!;
  assert.equal(partial.status, 'partial');
  assert.match(partial.reason, /compte TRON est activé/);
  assert.deepEqual(first.anchors, partial.anchors);
  hasTransfers = true;
  await control(db, id, 'resume');
  await explore(db, adapters, { untilIdle: true });
  assert.equal((await getRun(db, id))!.events, 1);
  assert.equal(stages.length, 9);
});

test('un quota HTTP sur un index conserve son curseur et l’enquête ouverte', async (t) => {
  const { adapters } = source(
    t,
    () => new Response('frequency limit exceeded', { status: 403, headers: { 'retry-after': '90' } }),
  );
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, recipient);
  await explore(db, adapters, { untilIdle: true });
  const r = (await getRun(db, id))!;
  assert.equal(r.status, 'running');
  assert.ok(r.pending > 0);
  const waiting = await db.rows("SELECT * FROM jobs WHERE run=$1 AND state='ready' AND attempt>0", [
    id,
  ]);
  assert.ok(waiting.some((j) => j.wake > Date.now() + 80000));
  assert.equal((await db.rows('SELECT * FROM gaps WHERE run=$1', [id])).length, 0);
});

test('les adresses TRON hexadécimales et les relations natives d’activation et de délégation sont reconnues', () => {
  const raw = '41' + sample.info.log[0].topics[2].slice(-40);
  assert.equal(resolveInput('0x' + raw).find((c) => c.node.chain === 'tron')?.node.id, recipient.id);
  const owner = sample.tx.raw_data.contract[0].parameter.value.owner_address;
  const contracts = [
    {
      type: 'AccountCreateContract',
      parameter: { value: { owner_address: owner, account_address: raw } },
    },
    {
      type: 'DelegateResourceContract',
      parameter: { value: { owner_address: owner, receiver_address: raw } },
    },
  ];
  const d = decodeTron(
    { ...sample.tx, raw_data: { contract: contracts } },
    { receipt: { result: 'SUCCESS' } },
    { height: pin.number, hash: sample.header.blockID, time: pin.timestamp },
  );
  assert.deepEqual(
    d.events.map((e) => [e.kind, e.to.id, e.amount]),
    Array(2).fill(['operation', recipient.id, undefined]),
  );
});

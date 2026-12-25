import test from 'node:test';
import assert from 'node:assert/strict';
import { base58 } from '@scure/base';
import { createHash } from 'node:crypto';
import { database } from '../apps/server/db.ts';
import { createRun, getRun, insertEvent } from '../apps/server/store.ts';
import { relation, vertex, type Evidence } from '../packages/core/model.ts';
import { principalUnits, type Reading, type Scenario } from '../packages/core/simulation.ts';
import { verifyResearch } from './research-fixture.ts';
import { MovementIndex, Dataset, pack } from '../apps/server/simulation/index.ts';
import { initialTask, search } from '../apps/server/simulation/solver.ts';
import { accountSwaps } from '../apps/server/adapters/swaps.ts';
import { signature, decodeLog } from '../apps/server/adapters/evm.ts';
import { decodeSol, tokenPrograms } from '../apps/server/adapters/solana.ts';
import { tronAddress } from '../packages/core/input.ts';
import type { Decoded, Adapter } from '../apps/server/adapters/base.ts';
import { page, simulation, caseScenario } from '../apps/server/simulation/reads.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { controlResearch, researchProgress } from '../apps/server/simulation/research.ts';
import { claimEnrichment } from '../apps/server/simulation/enrichment-store.ts';
import { collectEnrichment } from '../apps/server/simulation/enrich.ts';
import { PendingReads } from '../apps/server/reads.ts';
import { capacities } from '../apps/server/jobs.ts';
import { payment } from './simulation-store.ts';
import { lookupTransaction } from '../apps/server/simulation/lookup.ts';
import { scenarioRecord, scenarioCsv } from '../apps/server/simulation/report.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const address = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const word = (n: number) => n.toString(16).padStart(64, '0');
async function swapFixture(chain: 'eth' | 'bsc' | 'tron', auth = true) {
  const pool = address(3),
    user = address(4);
  const proof: Evidence = {
    chain,
    tx: chain === 'tron' ? 'a'.repeat(64) : '0x' + 'a'.repeat(64),
    height: 2,
    blockHash: 'b2',
    time: 2000,
    index: 0,
    position: 'tx',
    source: 'fixture',
    raw: {},
  };
  const item = (index: number, contract: string, topics: string[], data: string) => ({
    logIndex: index,
    address: contract,
    topics,
    data,
  });
  const logs = [
    item(
      1,
      address(1),
      [signature('Transfer(address,address,uint256)'), '0x' + word(4), '0x' + word(3)],
      '0x' + word(100),
    ),
    item(
      2,
      address(2),
      [signature('Transfer(address,address,uint256)'), '0x' + word(3), '0x' + word(4)],
      '0x' + word(2),
    ),
    item(
      3,
      pool,
      [
        signature('Swap(address,uint256,uint256,uint256,uint256,address)'),
        '0x' + word(4),
        '0x' + word(4),
      ],
      '0x' + [100, 0, 0, 2].map(word).join(''),
    ),
  ];
  const format = chain === 'tron' ? tronAddress : (s: string) => s.toLowerCase();
  const d: Decoded = {
    proof,
    events: logs
      .slice(0, 2)
      .flatMap((log, i) =>
        decodeLog(
          { ...proof, position: 'log/' + (chain === 'tron' ? i : i + 1), raw: log },
          log,
          format,
        ),
      ),
  };
  await accountSwaps(d, logs, async (factory, params) => {
    assert.deepEqual(params, word(1) + word(2));
    assert.notEqual(factory, pool);
    return '0x' + word(auth ? 3 : 7);
  });
  return { d, pool, user };
}
function solve(
  index: MovementIndex,
  id: string,
  direction: 'forward' | 'backward',
  principal: string,
  reading: Reading = 'partial',
) {
  const d = new Dataset(pack(index.prepare(id, direction))),
    tasks = [initialTask(reading)],
    results: Scenario[] = [];
  while (tasks.length) {
    const b = search(d, { recursive: true, direction, principal }, tasks.pop()!);
    tasks.push(...b.tasks);
    results.push(...b.results);
  }
  return results;
}
test('V2 receipts authenticate the factory, preserve asset units and bound mixed ownership in both directions', async () => {
  for (const chain of ['eth', 'bsc', 'tron'] as const) {
    const { d } = await swapFixture(chain);
    assert.equal(d.conversions?.length, 1);
    const index = new MovementIndex(d.events, new Map([[chain + '/' + d.proof.tx, d]]));
    const [input, output] = d.events;
    for (const [seed, direction, part, min, max] of [
      [input, 'forward', '20', '0', '2'],
      [input, 'forward', '100', '2', '2'],
      [output, 'backward', '1', '0', '100'],
      [output, 'backward', '2', '100', '100'],
    ] as const) {
      const witness = solve(index, seed.id, direction, part).find((s) => s.conversions?.length);
      assert.ok(witness);
      assert.equal(witness.steps[0].observed, seed.amount);
      assert.equal(witness.principal, part);
      assert.deepEqual([witness.conversions![0].min, witness.conversions![0].max], [min, max]);
    }
    const spoof = (await swapFixture(chain, false)).d;
    assert.equal(spoof.conversions?.length ?? 0, 0);
    const bad = new MovementIndex(spoof.events, new Map([[chain + '/' + spoof.proof.tx, spoof]]));
    assert.ok(bad.moves.get(input.id)?.boundary);
    assert.ok(bad.moves.get(output.id)?.originBoundary);
  }
  assert.equal(principalUnits('0,000001', 6), '1');
  assert.equal(principalUnits('0.01', null), undefined);
});
test('native wrapper binds a unique principal movement and retains an exact partial allocation', async () => {
  const contract = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    holder = address(5);
  const { d } = await swapFixture('eth');
  delete d.conversions;
  delete d.conversionLimits;
  const e = relation(
    { ...d.proof, position: 'tx' },
    vertex('eth', holder),
    vertex('eth', contract),
    'transfer',
    { id: 'eth:native', symbol: 'ETH', decimals: 18 },
    '100',
  );
  d.events = [e];
  const log = {
    address: contract,
    topics: [signature('Deposit(address,uint256)'), '0x' + word(5)],
    data: '0x' + word(100),
    logIndex: 9,
  };
  await accountSwaps(d, [log], async () => {
    throw Error('unexpected factory read');
  });
  assert.equal(d.events.length, 2);
  const r = solve(
    new MovementIndex(d.events, new Map([['eth/' + d.proof.tx, d]])),
    e.id,
    'forward',
    '20',
  ).find((r) => r.total);
  assert.deepEqual([r?.conversions?.[0].min, r?.conversions?.[0].max], ['20', '20']);
});
test('Raydium CPMM binds immediate SPL instructions to the authenticated swap invocation', () => {
  const a = Array.from({ length: 13 }, (_, i) => 'account' + i);
  a[8] = a[9] = tokenPrograms[0];
  const cpmm = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
  const swap = {
    programId: cpmm,
    accounts: a,
    data: base58.encode(
      Buffer.concat([
        createHash('sha256').update('global:swap_base_input').digest().subarray(0, 8),
        Buffer.alloc(16),
      ]),
    ),
  };
  const leg = (src: string, dst: string, mint: string, n: string) => ({
    program: 'spl-token',
    programId: tokenPrograms[0],
    stackHeight: 2,
    parsed: {
      type: 'transferChecked',
      info: { source: src, destination: dst, mint, tokenAmount: { amount: n, decimals: 0 } },
    },
  });
  const inner = [leg(a[4], a[6], a[10], '100'), leg(a[7], a[5], a[11], '2')];
  const tx = {
    slot: 9,
    transaction: { signatures: ['sig'], message: { accountKeys: a, instructions: [swap] } },
    meta: { err: null, innerInstructions: [{ index: 0, instructions: inner }] },
  };
  const decode = () => decodeSol(tx, { time: 2000, height: 9, hash: 'slot9' }) as Decoded;
  assert.equal(decode().conversions?.[0].protocol, 'Raydium CPMM');
  inner[1].stackHeight = 3;
  assert.equal(decode().conversions, undefined);
  inner[1].stackHeight = 2;
  swap.programId = 'unrelated';
  assert.equal(decode().conversions, undefined);
});
test('external receipt scopes a live case, automatically continues a conversion and exports its witnesses offline', async () => {
  const db = await database('', ':memory:'),
    dir = mkdtempSync(join(tmpdir(), 'tracer-conversion-'));
  try {
    const { d } = await swapFixture('eth'),
      run = await createRun(db, vertex('eth', address(8)), {});
    let fetched = 0;
    const lookup = () =>
      lookupTransaction(
        db,
        run,
        'eth',
        d.proof.tx,
        () =>
          ({
            transaction: async () => {
              fetched++;
              return d;
            },
            anchor: async () => ({ height: 2, hash: 'b2', time: 2000 }),
            block: async () => ({ hash: 'b2' }),
          }) as unknown as Adapter,
      );
    const found = await lookup();
    assert.equal(found.items.length, 2);
    await lookup();
    assert.equal(fetched, 1);
    const source = await start(db, run, {
      seed: d.events[0].id,
      principal: '20',
      budget: { hops: 4, receipts: 200, seconds: 300 },
      transaction: { chain: 'eth', tx: d.proof.tx },
    });
    assert.equal((await getRun(db, run))?.status, 'running');
    await simulate(db, { threads: 1, untilIdle: true });
    const result = (await page(db, run, source.id, 'partial', 0)).items.find(
      (r) => r.conversions?.length,
    )!;
    assert.ok(result);
    const child = await start(db, run, {
      parent: source.id,
      conversion: { result: result.id, event: d.events[1].id },
    });
    assert.equal(child.status, 'complete');
    assert.equal(child.research?.investigation, source.research?.investigation);
    assert.equal(child.research?.continuation?.min, '0');
    assert.equal(child.research?.principal, '2');
    assert.equal((await db.rows('SELECT count(*) AS n FROM events WHERE run=$1', [run]))[0].n, 0);
    const record = await scenarioRecord(db, run, source.id, result.id);
    assert.equal(record.proofs.length, 2);
    assert.match(scenarioCsv(record), /Uniswap V2/);
    const path = join(dir, 'case.db');
    await makeSnapshot(db, run, path, 'backup', true, {}, new AbortController().signal, () => {});
    const imported = (await restoreSnapshot(db, path, new AbortController().signal)).folder!;
    const rows = await db.rows(
      'SELECT s.id FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run=$1 AND s.seed=$2',
      [imported, d.events[1].id],
    );
    const copy = await simulation(db, imported, rows[0].id);
    assert.notEqual(copy.research?.continuation?.parent, source.id);
    assert.ok(await caseScenario(db, imported, copy.research!.continuation!.parent, result.id));
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('live 500 TRX forward and backward fractions, witnessed bounds and a resumable receipt budget', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyResearch(db);
  } finally {
    await db.close();
  }
});

test('wrapped SOL sync and closure bind the token balance to exact lamports and exclude the rent refund', () => {
  const mint = 'So11111111111111111111111111111111111111112',
    system = '11111111111111111111111111111111';
  const token = (n: number) => ({
    accountIndex: 1,
    mint,
    owner: 'Owner',
    programId: tokenPrograms[0],
    uiTokenAmount: { amount: String(n), decimals: 9 },
  });
  const ix = (programId: string, program: string, type: string, info: object) => ({
    programId,
    program,
    parsed: { type, info },
  });
  const raw = (unwrap: boolean) => ({
    slot: 9,
    transaction: {
      signatures: ['sig'],
      message: {
        accountKeys: ['Owner', 'ATA'],
        instructions: unwrap
          ? [
              ix(tokenPrograms[0], 'spl-token', 'closeAccount', {
                account: 'ATA',
                destination: 'Owner',
                owner: 'Owner',
              }),
            ]
          : [
              ix(system, 'system', 'transfer', {
                source: 'Owner',
                destination: 'ATA',
                lamports: 60,
              }),
              ix(tokenPrograms[0], 'spl-token', 'syncNative', { account: 'ATA' }),
            ],
      },
    },
    meta: {
      fee: 5,
      err: null,
      innerInstructions: [],
      preBalances: unwrap ? [100, 110] : [100, 50],
      postBalances: unwrap ? [205, 0] : [35, 110],
      preTokenBalances: [token(unwrap ? 100 : 40)],
      postTokenBalances: unwrap ? [] : [token(100)],
    },
  });
  for (const unwrap of [false, true]) {
    const d: Decoded = decodeSol(raw(unwrap), { height: 9, hash: 'slot9', time: 2000 });
    assert.equal(d.conversions?.[0]?.protocol, 'wSOL');
    const net = d.events.find((e) => e.id === d.conversions![0].output)!;
    assert.equal(net.amount, unwrap ? '100' : '60');
    if (unwrap) assert.equal((net.proof.raw as { rentRefund: string }).rentRefund, '10');
  }
  const mixed = raw(false);
  mixed.meta.postTokenBalances = [token(102)];
  assert.equal(
    (decodeSol(mixed, { height: 9, hash: 'slot9', time: 2000 }) as Decoded).conversions,
    undefined,
  );
});
test('a partially indexed transaction exposes its missing movement and falls back to local evidence during a provider outage', async () => {
  const db = await database('', ':memory:');
  try {
    const { d } = await swapFixture('eth');
    const id = await createRun(db, d.events[0].from, {});
    await db.atomic(async (q) => {
      await insertEvent(q, id, d.events[0]);
      await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
        id,
        'eth',
        d.proof.tx,
        '{}',
      ]);
    });
    let online = false;
    const adapter: Adapter = {
      chain: 'eth',
      anchor: async () => ({ height: 2, hash: 'b2', time: 2000 }),
      block: async () => ({ height: 2, hash: 'b2', time: 2000 }),
      history: async () => ({ ids: [], next: null }),
      transaction: async () => {
        if (!online) throw Error('Provider unavailable');
        return d;
      },
    };
    const lookup = () => lookupTransaction(db, id, 'eth', d.proof.tx, () => adapter);
    const partial = await lookup();
    assert.equal(partial.partial, true);
    assert.deepEqual(
      partial.items.map((e) => e.id),
      [d.events[0].id],
    );
    online = true;
    const full = await lookup();
    assert.equal(full.partial, false);
    assert.deepEqual(
      full.items.map((e) => e.id),
      d.events.map((e) => e.id),
    );
    online = false;
    assert.equal(JSON.stringify(await lookup()), JSON.stringify(full));
    const s = await start(db, id, {
      seed: d.events[1].id,
      direction: 'backward',
      principal: '1',
      transaction: { chain: 'eth', tx: d.proof.tx },
    });
    await simulate(db, { threads: 1, untilIdle: true });
    const r = await page(db, id, s.id, 'partial', 0);
    assert.ok(r.items.some((w) => w.conversions?.[0]?.evidence.input === d.events[0].id));
  } finally {
    await db.close();
  }
});
test('a stale fork cannot introduce a known transaction into the case', async () => {
  const db = await database('', ':memory:');
  try {
    const { d } = await swapFixture('eth'),
      run = await createRun(db, vertex('eth', address(8)), {});
    const source = {
      anchor: async () => ({ height: 5, hash: 'b5', time: 5000 }),
      block: async (h: number) => ({ height: h, hash: h === 2 ? 'orphan' : 'b5' }),
      transaction: async () => d,
    } as unknown as Adapter;
    await assert.rejects(
      lookupTransaction(db, run, 'eth', d.proof.tx, () => source),
      /bloc archivé/,
    );
    assert.deepEqual(await db.rows('SELECT tx FROM sim_lookup_receipts WHERE run=$1', [run]), []);
  } finally {
    await db.close();
  }
});

test('two case-scoped reservations share one provider and cancellation releases its slot', async () => {
  const db = await database('', ':memory:');
  try {
    for (let i = 0; i < 3; i++) {
      const e = payment(i + 1, 'root' + i, 'dest' + i, 500),
        id = await createRun(db, e.from, {});
      await db.atomic((q) => insertEvent(q, id, e));
      await start(db, id, {
        seed: e.id,
        principal: '250',
        budget: { hops: 4, receipts: 200, seconds: 300 },
      });
    }
    await simulate(db, { threads: 1, untilIdle: true });
    const lease = () => claimEnrichment(db, capacities(4), 4, { tron: ['same-provider'] });
    const [a, b] = await Promise.all([lease(), lease()]);
    // Both calls may have discovered the same lead before the first transaction committed.
    const first = a ?? b;
    assert.ok(first);
    const second = a && b ? b : await lease();
    assert.ok(second);
    assert.notEqual(first.run, second.run);
    assert.equal(first.width + second.width, 2);
    assert.equal(await lease(), undefined);
    await controlResearch(db, first.run, first.sim, 'pause');
    assert.ok(await lease());
  } finally {
    await db.close();
  }
});
test('a budget checkpoint survives a closed SQLite connection and resumes at its next receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracer-research-resume-')),
    file = join(dir, 'case.db');
  let db = await database('', file);
  try {
    const e = payment(1, 'P', 'R', 500),
      next = payment(2, 'R', 'S', 500),
      run = await createRun(db, e.from, {});
    await db.atomic((q) => insertEvent(q, run, e));
    const s = await start(db, run, { seed: e.id, principal: '250', budget: { receipts: 1 } });
    await simulate(db, { threads: 1, untilIdle: true });
    const seen: string[] = [];
    const provider: Adapter = {
      chain: 'tron',
      anchor: async () => ({ height: 5, time: 5, hash: 'b5' }),
      block: async (h) => ({ height: h, time: h, hash: 'b' + h }),
      history: async () => ({ ids: [e.proof.tx, next.proof.tx], next: null }),
      transaction: async (tx) => {
        seen.push(tx);
        const leg = tx === e.proof.tx ? e : next;
        return { proof: leg.proof, events: [leg] };
      },
    };
    await collectEnrichment(
      db,
      provider,
      (await claimEnrichment(db, capacities(2), 2))!,
      new PendingReads(),
    );
    assert.equal(await claimEnrichment(db, capacities(2), 2), undefined);
    await db.close();
    db = await database('', file);
    assert.equal((await researchProgress(db, run, s))?.reason, 'budget');
    await controlResearch(db, run, s.id, 'extend');
    await collectEnrichment(
      db,
      provider,
      (await claimEnrichment(db, capacities(2), 2))!,
      new PendingReads(),
    );
    assert.deepEqual(seen, [e.proof.tx, next.proof.tx]);
    const p = await researchProgress(db, run, s);
    assert.equal(p?.receipts, 2);
    assert.notEqual(p.latest, s.id);
    assert.equal(
      (await db.rows('SELECT COUNT(*) AS n FROM sim_events WHERE version=$1', [s.version]))[0].n,
      1,
    );
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

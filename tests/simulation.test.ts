import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaults, nativeAsset, relation, vertex, type Relation } from '../packages/core/model.ts';
import { type Reading, type Scenario } from '../packages/core/simulation.ts';
import { Dataset, MovementIndex, pack, type Parameters } from '../apps/server/simulation/index.ts';
import { initialTask, search } from '../apps/server/simulation/solver.ts';
import { decodeEvm } from '../apps/server/adapters/evm.ts';
import { decodeSol } from '../apps/server/adapters/solana.ts';
import { decodeBitcoin } from '../apps/server/adapters/bitcoin.ts';
import { usdc } from '../apps/server/adapters/protocols.ts';
import { database } from '../apps/server/db.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { suggestions } from '../apps/server/simulation/suggestions.ts';
import { listSimulations } from '../apps/server/simulation/reads.ts';
import { verifyProvenance } from './provenance-fixture.ts';
import { fundingFixture, verifyFundingFamilies } from './funding-fixture.ts';
import { scenarioGraph, scenarioRoot } from '../apps/web/src/workspace/scenario-graph.ts';

import {
  payment,
  fixture as split,
  recursiveFixture,
  verifySimulationStore,
} from './simulation-store.ts';
function run(d: Dataset, reading: Reading = 'whole', p: Parameters = {}) {
  const tasks = [initialTask(reading, p.prefix)],
    out = new Map<string, Scenario>();
  while (tasks.length) {
    const b = search(d, p, tasks.pop()!);
    tasks.push(...b.tasks);
    for (const r of b.results) {
      assert.equal(
        BigInt(r.traced) + BigInt(r.local) + BigInt(r.unresolved) + BigInt(r.fees),
        BigInt(r.principal),
      );
      out.set(r.id, r);
    }
  }
  return [...out.values()];
}
const dataset = (events: Relation[]) =>
  new Dataset(pack(new MovementIndex(events, new Map()).prepare(events[0].id)));
test(
  'collecte de provenance ciblée, reprise isolée, archivage et annulation SQLite',
  { timeout: 25_000 },
  async () => {
    const db = await database('', ':memory:');
    try {
      await verifyProvenance(db);
    } finally {
      await db.close();
    }
  },
);
const ends = (r: Scenario) => r.ends.map((e) => e.node.value + ':' + e.amount).join(',');
test('les familles de crédits directs classent les variantes documentées et paginent les montants nets', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyFundingFamilies(db);
  } finally {
    await db.close();
  }
});
test('l’aperçu reprend ses combinaisons et documente les deux niveaux avant la recherche complète', () => {
  const { seed, events } = fundingFixture();
  const data = new Dataset(pack(new MovementIndex(events).prepare(seed.id, 'backward')));
  const exact = new Set(run(data, 'whole', { recursive: true }).map((r) => r.id));
  const tasks: ReturnType<typeof initialTask>[] = [
    { reading: 'whole', stack: [], fundingPreview: { queue: [], seen: [] } },
  ];
  const early: Scenario[] = [];
  while (tasks.length) {
    const batch = search(data, { recursive: true }, tasks.pop()!, 10, 1);
    tasks.push(...structuredClone(batch.tasks));
    early.push(...batch.results);
  }
  assert.ok(early.every((r) => exact.has(r.id)));
  assert.ok(early.some((r) => r.total && ends(r) === 'D:200000000,X:180000000,Y:120000000'));
  assert.ok(early.some((r) => r.total && ends(r) === 'E:500000000'));
});
test('la provenance peut revisiter A et partager un même crédit entre deux branches', () => {
  const rows = [
    payment(1, 'X', 'A', 200),
    payment(2, 'A', 'C', 200),
    payment(3, 'C', 'A', 200),
    payment(4, 'A', 'B', 200),
  ];
  const backwards = (moves: Relation[]) =>
    run(
      new Dataset(pack(new MovementIndex(moves).prepare(moves.at(-1)!.id, 'backward'))),
      'whole',
      { recursive: true },
    );
  const loop = backwards(rows).find((r) => r.steps.length === 4 && r.total);
  assert.ok(loop);
  assert.deepEqual(
    loop.steps.map((s) => s.from.value),
    ['A', 'C', 'A', 'X'],
  );
  assert.equal(loop.traced, '200');
  const shared = [
    payment(1, 'X', 'H', 300),
    payment(2, 'H', 'C', 250),
    payment(3, 'H', 'D', 250),
    payment(4, 'C', 'A', 250),
    payment(5, 'D', 'A', 250),
    payment(6, 'A', 'B', 500),
  ];
  const witness = backwards(shared).find((r) => r.total && r.steps.length === shared.length);
  assert.ok(witness);
  const shares = witness.steps
    .flatMap((s) => s.funding ?? [])
    .filter((link) => link.event === shared[0].id);
  assert.equal(shares.length, 2);
  assert.equal(
    shares.reduce((n, link) => n + BigInt(link.amount), 0n),
    300n,
  );
  assert.equal(witness.traced, '500');
});
test('provenance de 500 TRX, financements récursifs, sens économique et montant manquant', () => {
  const rows = [
    payment(1, 'X', 'A', 180_000_000),
    payment(2, 'Y', 'A', 120_000_000),
    payment(3, 'A', 'P', 300_000_000),
    payment(4, 'B', 'P', 200_000_000),
    payment(5, 'P', 'R', 500_000_000),
    payment(6, 'LATE', 'P', 500_000_000),
  ];
  const seed = rows[4];
  const reverse = (events: Relation[]) =>
    new Dataset(pack(new MovementIndex(events).prepare(seed.id, 'backward')));
  const results = run(reverse(rows), 'whole', { recursive: true });
  const r = results.find((r) => ends(r) === 'B:200000000,X:180000000,Y:120000000');
  assert.ok(r?.total);
  assert.deepEqual(r.structure, { depth: 2, splits: 0, merges: 2 });
  assert.equal(r.steps[0].to.value, 'R');
  const graph = scenarioGraph(r);
  assert.equal(scenarioRoot(r), seed.to.id);
  assert.equal(graph.nodes.find((v) => v.id === seed.to.id)?.depth, 0);
  assert.ok(graph.nodes.filter((v) => v.id !== seed.to.id).every((v) => v.parent));
  assert.ok(
    graph.edges.every((e) => {
      const proof = rows.find((p) => p.id === e.id)!;
      return e.from === proof.from.id && e.to === proof.to.id;
    }),
  );
  assert.equal(r.steps[0].funding?.length, 2);
  assert.equal(r.steps.find((s) => s.event === rows[2].id)?.funding?.length, 2);
  assert.ok(results.every((r) => !r.steps.some((s) => s.from.value === 'LATE')));
  const only = payment(2, 'A', 'P', 350_000_000);
  const partial = run(reverse([seed, only]), 'whole', { recursive: true }).find(
    (r) => r.traced === '350000000',
  );
  assert.equal(partial?.openOrigins?.[0].amount, '150000000');
  assert.equal(partial?.openOrigins?.[0].node.value, 'P');
  const nested = [seed, payment(3, 'A', 'P', 500_000_000), payment(1, 'X', 'A', 350_000_000)];
  const deeper = run(reverse(nested), 'whole', { recursive: true }).find(
    (r) => r.unresolved === '150000000' && ends(r) === 'X:350000000',
  );
  assert.equal(deeper?.openOrigins?.[0].node.value, 'A');
  assert.ok(
    run(reverse(nested), 'whole', { recursive: true }).some(
      (r) => r.total && ends(r) === 'A:150000000,X:350000000',
    ),
  );
  const twoCredits = [seed, only, payment(3, 'B', 'P', 100_000_000)];
  assert.ok(
    run(reverse(twoCredits), 'partial', { recursive: true }).some(
      (r) => r.traced === '450000000' && r.unresolved === '50000000',
    ),
  );
  const big = payment(2, 'A', 'P', 700_000_000);
  assert.ok(!run(reverse([seed, big]), 'whole', { recursive: true }).some((r) => r.total));
  assert.ok(
    run(reverse([seed, big]), 'partial', {
      recursive: true,
      target: { node: big.from.id, amount: seed.amount! },
    }).some((r) => r.total),
  );
  const spend = payment(3, 'P', 'S', 350_000_000);
  const index = new MovementIndex(
    [only, spend, seed],
    new Map([
      [
        'tron/t3',
        {
          events: [spend],
          proof: spend.proof,
          balances: [
            {
              account: spend.from.id,
              asset: spend.asset!.id,
              phase: 'after' as const,
              amount: '0',
            },
          ],
        },
      ],
    ]),
  );
  assert.ok(
    run(new Dataset(pack(index.prepare(seed.id, 'backward'))), 'partial', {
      recursive: true,
    }).every((r) => r.traced === '0'),
  );
});
test('provenance SPL par compte de jetons et mint, net Token-2022 et ordre de bloc', () => {
  const token = (
    height: number,
    from: string,
    to: string,
    account: string,
    destination: string,
    amount: string,
    mint = 'mint',
  ) =>
    relation(
      {
        ...payment(height, 'a', 'b', 1).proof,
        chain: 'sol',
        position: 'ix/0',
        raw: { parsed: { info: { source: account, destination } } },
      },
      vertex('sol', from),
      vertex('sol', to),
      'transfer',
      { id: 'sol:' + mint, symbol: 'TEST', decimals: 6 },
      amount,
    );
  const seed = token(10, 'P', 'R', 'p1', 'r', '510');
  seed.credited = '500';
  const valid = token(1, 'A', 'P', 'a', 'p1', '500'),
    wrongAccount = token(2, 'B', 'P', 'b', 'p2', '500');
  const wrongMint = token(3, 'C', 'P', 'c', 'p1', '500', 'other');
  const ambiguous = token(9, 'D', 'P', 'd', 'p1', '500');
  Object.assign(ambiguous.proof, { height: 10, blockHash: seed.proof.blockHash, index: null });
  const d = new Dataset(
    pack(
      new MovementIndex([seed, valid, wrongAccount, wrongMint, ambiguous]).prepare(
        seed.id,
        'backward',
      ),
    ),
  );
  const all = run(d, 'whole', { recursive: true }),
    r = all.find((r) => r.total)!;
  assert.deepEqual(all.filter((r) => r.total).map(ends), ['A:500']);
  assert.equal(r.steps[0].observed, '510');
  assert.equal(r.steps[0].net, '500');
  assert.equal(r.steps[0].charges?.[0].amount, '10');
  const legacy = structuredClone(seed);
  legacy.proof.raw = {};
  const unknown = structuredClone(valid);
  unknown.proof.raw = {};
  const isolated = run(
    new Dataset(pack(new MovementIndex([legacy, unknown]).prepare(legacy.id, 'backward'))),
    'partial',
    { recursive: true },
  );
  assert.ok(isolated.every((s) => s.traced === '0'));
  assert.equal(isolated[0].openOrigins?.[0].collectable, true);
  assert.ok(d.data.issues.some((i) => i.includes('Ordre')));
});
test('500 TRX se fragmentent à trois reprises et deux lots financent ensemble la sortie finale', () => {
  const rows = recursiveFixture(),
    d = dataset(rows);
  const destination = 'E:120000000,G:60000000,I:320000000';
  const all = run(d, 'whole', { recursive: true });
  const result = all.find((r) => r.total && ends(r) === destination);
  assert.ok(result);
  assert.deepEqual(result.structure, { depth: 4, splits: 3, merges: 1 });
  assert.equal(result.principal, '500000000');
  assert.equal(result.traced, result.principal);
  assert.deepEqual(
    result.steps.map((s) => s.depth),
    [0, 1, 1, 2, 2, 2, 2, 3, 3, 4],
  );
  assert.deepEqual(result.steps.at(-1)!.funding, [
    { event: rows[7].id, amount: '180000000' },
    { event: rows[8].id, amount: '140000000' },
  ]);
  for (const step of result.steps.slice(1))
    assert.equal(
      step.funding!.reduce((sum, f) => sum + BigInt(f.amount), 0n),
      BigInt(step.attributed),
    );
  assert.ok(all.some((r) => r.total && ends(r) === 'B:300000000,C:200000000'));
  assert.ok(!run(d).some((r) => ends(r) === destination));
  const targeted = run(d, 'partial', {
    recursive: true,
    target: { node: rows.at(-1)!.to.id, amount: '237123456' },
  });
  assert.ok(targeted.some((r) => r.total && r.steps.at(-1)!.funding!.length === 2));
  for (const r of targeted)
    assert.equal(r.ends.find((h) => h.node.value === 'I')?.amount, '237123456');
});
test('les extrêmes récursifs suivent une énumération indépendante, y compris les reliquats et les retours', () => {
  const rows = [
    payment(1, 'R', 'A', 5),
    payment(2, 'A', 'B', 3),
    payment(3, 'A', 'C', 2),
    payment(4, 'B', 'C', 2),
    payment(5, 'C', 'D', 4),
    payment(6, 'D', 'B', 3),
  ];
  for (const reading of ['whole', 'partial'] as const) {
    const witnesses = run(dataset(rows), reading, { recursive: true }).filter((r) => r.total);
    const accounts = ['B', 'C', 'D'];
    const distributions = new Set<string>();
    function enumerate(index: number, balances: Record<string, number>) {
      if (index === rows.length) {
        if (balances.A === 0) distributions.add(accounts.map((a) => balances[a] ?? 0).join(','));
        return;
      }
      const e = rows[index],
        cap = Number(e.amount),
        available = balances[e.from.value] ?? 0;
      for (let n = 0; n <= Math.min(available, cap); n++) {
        if (reading === 'whole' && n && n !== cap) continue;
        enumerate(index + 1, {
          ...balances,
          [e.from.value]: available - n,
          [e.to.value]: (balances[e.to.value] ?? 0) + n,
        });
      }
    }
    enumerate(1, { A: 5 });
    const actual = witnesses.map((r) =>
      accounts.map((a) => Number(r.ends.find((h) => h.node.value === a)?.amount ?? 0)),
    );
    for (const amounts of actual) assert.ok(distributions.has(amounts.join(',')));
    const expected = [...distributions].map((key) => key.split(',').map(Number));
    for (let i = 0; i < accounts.length; i++) {
      const extrema = (a: number[][]) => [
        Math.min(...a.map((v) => v[i])),
        Math.max(...a.map((v) => v[i])),
      ];
      assert.deepEqual(extrema(actual), extrema(expected));
    }
  }
});
test('premier total de chaque hypothèse, conservation, retour, ordre et cible intermédiaire exacte', () => {
  const events = split();
  events.push(payment(6, 'D', 'F', 500), payment(7, 'F', 'A', 500));
  const d = dataset(events),
    full = run(d).filter((r) => r.total);
  assert.deepEqual(full.map(ends).sort(), ['B:200,C:300', 'C:300,E:200', 'D:500']);
  const onward = run(d, 'whole', { prefix: full.find((r) => ends(r) === 'D:500')! }).filter(
    (r) => r.total,
  );
  assert.deepEqual(onward.map(ends), ['F:500']);
  const back = run(d, 'whole', { prefix: onward[0] }).filter((r) => r.total);
  assert.deepEqual(back.map(ends), ['A:500']);
  const e = [payment(1, 'R', 'A', 500), payment(2, 'A', 'B', 700), payment(3, 'A', 'C', 500)];
  assert.deepEqual(
    run(dataset(e))
      .filter((r) => r.total)
      .map(ends),
    ['C:500'],
  );
  assert.ok(
    run(dataset(e), 'partial', { target: { node: e[1].to.id, amount: '237' } }).some(
      (r) => r.total && ends(r) === 'B:237,C:263',
    ),
  );
  e[1].proof.height = 1;
  e[1].proof.index = null;
  assert.ok(!run(dataset(e), 'partial').some((r) => r.ends.some((h) => h.node.value === 'B')));
  assert.ok(dataset(e).data.issues.some((s) => s.includes('Ordre')));
});
test('plages entières comparées à une énumération indépendante sur de petits graphes', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const quantity = 3 + (seed % 4);
    const rows = [
      payment(1, 'R', 'A', quantity),
      payment(2, 'A', 'B', 1 + (seed % 5)),
      payment(3, 'B', 'C', 1 + (seed % 3)),
      payment(4, 'A', 'D', 1 + (seed % 6)),
      payment(5, 'A', 'E', quantity),
    ];
    for (const mode of ['whole', 'partial'] as const) {
      const expected = new Map<string, bigint[]>(),
        observed = new Map<string, bigint[]>();
      function record(store: Map<string, bigint[]>, v: Record<string, number>) {
        for (const k of ['B', 'C', 'D', 'E']) {
          const n = BigInt(v[k] ?? 0),
            pair = store.get(k) ?? [n, n];
          if (n < pair[0]) pair[0] = n;
          if (n > pair[1]) pair[1] = n;
          store.set(k, pair);
        }
      }
      function brute(i: number, v: Record<string, number>) {
        if (!v.A) {
          record(expected, v);
          return;
        }
        if (i === rows.length) return;
        const e = rows[i],
          a = e.from.value,
          b = e.to.value,
          cap = Number(e.amount);
        for (let n = 0; n <= Math.min(v[a] ?? 0, cap); n++)
          if (mode === 'partial' || n === 0 || n === cap)
            brute(i + 1, { ...v, [a]: (v[a] ?? 0) - n, [b]: (v[b] ?? 0) + n });
      }
      brute(1, { A: quantity });
      for (const r of run(dataset(rows), mode).filter((r) => r.total))
        record(observed, Object.fromEntries(r.ends.map((h) => [h.node.value, Number(h.amount)])));
      assert.deepEqual(observed, expected);
    }
  }
});
test('les frais documentés, la couverture et les soldes connus contraignent un scénario', () => {
  const ev = [payment(1, 'R', 'A', 500), payment(2, 'A', 'B', 492)],
    meta = { proof: { ...ev[1].proof, raw: { fee: '8', feePayer: 'A' } }, events: [ev[1]] };
  const idx = new MovementIndex(ev, new Map([['tron/t2', meta]]));
  let result = run(new Dataset(pack(idx.prepare(ev[0].id))));
  assert.ok(result.some((r) => r.total && r.traced === '492' && r.fees === '8'));
  assert.ok(!run(dataset(ev)).some((r) => r.fees !== '0'));
  const feeOnlySeed = payment(1, 'R', 'A', 8);
  const fees = new MovementIndex([feeOnlySeed, ev[1]], new Map([['tron/t2', meta]]));
  assert.ok(
    run(new Dataset(pack(fees.prepare(feeOnlySeed.id)))).some(
      (r) => r.total && r.traced === '0' && r.fees === '8' && r.ends.length === 0,
    ),
  );
  const complete = new MovementIndex(ev, new Map(), {
    status: 'complete',
    anchors: {},
    options: defaults,
    pending: 0,
    gaps: 0,
    events: 2,
    graphRevision: 1,
  });
  assert.ok(
    run(new Dataset(pack(complete.prepare(ev[0].id)))).some(
      (r) => r.traced === '492' && r.local === '8',
    ),
  );
  const rows = split();
  const closed = new MovementIndex(
    rows,
    new Map([
      [
        'tron/t3',
        {
          proof: rows[2].proof,
          events: [rows[2]],
          balances: [
            { asset: 'tron:native', account: rows[2].from.id, phase: 'after', amount: '0' },
          ],
        },
      ],
    ]),
  );
  result = run(new Dataset(pack(closed.prepare(rows[0].id))));
  assert.ok(result.some((r) => ends(r) === 'C:300,E:200'));
  assert.ok(!result.some((r) => r.total && ends(r) === 'B:200,C:300'));
});
test('Bitcoin dépense uniquement la sortie sélectionnée et répartit les frais de la transaction', () => {
  const t = (id: string, h: number, vin: any[], vout: [string, number][], fee: number) =>
    decodeBitcoin(
      {
        txid: id,
        status: { block_height: h, block_hash: 'b' + h, block_time: h },
        fee,
        vin,
        vout: vout.map(([who, value]) => ({ scriptpubkey_address: who, value })),
      },
      0,
    );
  const input = (id: string, n: number, who: string, value: number) => ({
    txid: id,
    vout: n,
    prevout: { scriptpubkey_address: who, value },
  });
  const origin = t(
    'start',
    1,
    [input('prev', 0, 'root', 160)],
    [
      ['A', 100],
      ['A', 50],
    ],
    10,
  );
  const other = t('other', 2, [input('start', 1, 'A', 50)], [['wrong', 48]], 2);
  const spend = t(
    'spend',
    3,
    [input('start', 0, 'A', 100)],
    [
      ['B', 40],
      ['C', 52],
    ],
    8,
  );
  const ds = [origin, other, spend],
    seed = origin.events.find((e) => e.proof.position === 'vout/0')!;
  const d = new Dataset(
    pack(
      new MovementIndex(
        ds.flatMap((tx) => tx.events),
        new Map(ds.map((tx) => ['btc/' + tx.proof.tx, tx])),
      ).prepare(seed.id),
    ),
  );
  const full = run(d).filter((r) => r.total);
  assert.ok(full.some((r) => ends(r) === 'B:40,C:52' && r.fees === '8'));
  assert.ok(full.every((r) => !ends(r).includes('wrong')));
  const recursive = run(d, 'whole', { recursive: true }).filter((r) => r.total);
  assert.ok(recursive.some((r) => ends(r) === 'B:40,C:52' && r.fees === '8'));
  assert.ok(recursive.every((r) => !ends(r).includes('wrong')));
  const backward = new Dataset(
    pack(
      new MovementIndex(
        ds.flatMap((d) => d.events),
        new Map(ds.map((d) => ['btc/' + d.proof.tx, d])),
      ).prepare(spend.events.find((e) => e.proof.position === 'vout/0')!.id, 'backward'),
    ),
  );
  const provenance = run(backward, 'partial', { recursive: true });
  assert.ok(provenance.some((r) => r.total && ends(r) === 'root:40'));
  assert.ok(
    provenance.every((r) =>
      r.steps.every(
        (s) =>
          s.to.value !== 'wrong' &&
          s.to.value !== 'C' &&
          s.event !== origin.events.find((e) => e.proof.position === 'vout/1')!.id,
      ),
    ),
  );
  assert.equal(provenance[0].steps[0].charges?.[0].amount, '8');
});
test('les deux reçus CCTP archivés établissent les USDC nets, les frais et le scénario autonome', async (t) => {
  const f = JSON.parse(readFileSync(new URL('./fixtures/cctp.json', import.meta.url), 'utf8'));
  const eth = decodeEvm('eth', f.tx, f.receipt, f.block, [], {
    [usdc.eth]: { symbol: 'USDC', decimals: 6 },
  });
  const sol = decodeSol(f.solana.tx, f.solana.block, f.solana.index),
    send = eth.signals![0],
    recv = sol.signals![0];
  const bridge = relation(
    {
      ...send.proof,
      position: 'bridge/' + send.proof.position,
      raw: { messageId: recv.key, event: { message: f.iris.messages[0].message } },
    },
    vertex('eth', eth.proof.tx, 'transaction'),
    vertex('sol', sol.proof.tx, 'transaction'),
    'bridge',
  );
  bridge.counterpart = recv.proof;
  bridge.protocol = send.protocol;
  const seed = eth.events.find((e) => e.kind === 'transfer' && e.from.value === send.sender)!;
  const events = [...eth.events, ...sol.events, bridge],
    receipts = new Map([
      ['eth/' + eth.proof.tx, eth],
      ['sol/' + sol.proof.tx, sol],
    ]);
  const idx = new MovementIndex(events, receipts);
  const out = run(new Dataset(pack(idx.prepare(seed.id))));
  const found = out.find((r) => r.total);
  assert.ok(found);
  assert.equal(found.traced, '41988084');
  assert.equal(found.fees, '4199');
  assert.ok(found.steps.some((s) => s.proofs.includes(bridge.id)));
  const joint = run(new Dataset(pack(idx.prepare(seed.id))), 'partial', { recursive: true }).find(
    (r) => r.total,
  );
  assert.ok(joint);
  assert.equal(joint.traced, found.traced);
  assert.ok(joint.steps.some((m) => m.kind === 'bridge' && m.funding?.length));
  const release = found.steps.find((s) => s.kind === 'bridge')!;
  const deposit = idx.prepare(seed.id, 'backward');
  assert.equal(deposit.seed.amount, seed.amount);
  assert.equal(deposit.seed.from.id, seed.to.id);
  const backward = run(new Dataset(pack(idx.prepare(release.event, 'backward'))), 'whole', {
    recursive: true,
  });
  const source = backward.find((r) => r.total && r.ends.some((h) => h.node.id === seed.from.id));
  assert.equal(source?.traced, '41988084');
  assert.equal(source?.fees, '0');
  assert.ok(source?.steps.some((s) => s.charges?.some((c) => c.amount === '4199')));
  const isolated = new MovementIndex(sol.events, new Map([['sol/' + sol.proof.tx, sol]]));
  assert.ok(
    run(new Dataset(pack(isolated.prepare(release.event, 'backward'))), 'partial', {
      recursive: true,
    }).every((r) => !r.total),
  );
  const incomplete = new MovementIndex(
    events.filter((e) => e.proof.chain !== 'sol'),
    receipts,
  );
  assert.ok(!run(new Dataset(pack(incomplete.prepare(seed.id)))).some((r) => r.total));
  const db = await database('', ':memory:');
  t.after(() => db.close());
  const id = await createRun(db, seed.from);
  for (const e of events) await insertEvent(db, id, e);
  await db.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
    id,
    'eth',
    eth.proof.tx,
    JSON.stringify(eth),
  ]);
  await insertNode(db, id, bridge.from, 1);
  assert.ok(!(await suggestions(db, id)).items.some((h) => h.reason === 'bridge'));
  assert.equal((await listSimulations(db, id)).length, 0);
  await db.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
    id,
    'sol',
    sol.proof.tx,
    JSON.stringify(sol),
  ]);
  const crossing = (await suggestions(db, id)).items.find((h) => h.reason === 'bridge');
  assert.equal(crossing?.seed.id, seed.id);
  assert.ok(crossing.proofs.includes(bridge.id));
  assert.equal((await listSimulations(db, id)).length, 0);
});
test('API, threads réels, arrêt, reprise et preuve figée après remplacement des événements SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracer-sim-test-')),
    db = await database('', join(dir, 'test.db'));
  try {
    await verifySimulationStore(db);
  } finally {
    await db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
test('Wormhole WTT lie la représentation à son origine et respecte la précision de chaque chaîne', async () => {
  const { base58 } = await import('@scure/base');
  const { W_SOL, W_TOKENS, pda } = await import('../apps/server/adapters/protocols.ts');
  const token = Buffer.alloc(32);
  token.fill(17, 12);
  const mint = base58.encode(
    Buffer.from(
      pda(Buffer.concat([Buffer.from('wrapped'), Buffer.from([0, 2]), token]), W_SOL),
      'hex',
    ),
  );
  const recipient = base58.encode(Buffer.alloc(32, 9)),
    amount = 100000000000n;
  const e = payment(1, 'U', 'V', amount),
    f = payment(2, 'S', 'T', 10);
  const a = relation(
    { ...e.proof, chain: 'eth', position: 'log/1' },
    vertex('eth', 'sender'),
    vertex('eth', W_TOKENS.eth!, 'contract'),
    'transfer',
    { id: 'eth:0x' + token.subarray(12).toString('hex'), decimals: 18, symbol: 'Origin' },
    String(amount),
  );
  const b = relation(
    { ...f.proof, chain: 'sol', position: 'ix/2' },
    vertex('sol', 'émission/sol', 'script'),
    vertex('sol', recipient),
    'transfer',
    { id: 'sol:' + mint, decimals: 8, symbol: 'Wrapped' },
    '10',
  );
  const payload = Buffer.alloc(133);
  payload[0] = 1;
  payload[32] = 10;
  token.copy(payload, 33);
  payload.writeUInt16BE(2, 65);
  Buffer.alloc(32, 9).copy(payload, 67);
  payload.writeUInt16BE(1, 99);
  const bridge = relation(
    {
      ...a.proof,
      position: 'bridge/log/2',
      raw: {
        messageId: '2/' + W_TOKENS.eth!.slice(2).padStart(64, '0') + '/1',
        transferPayload: payload.toString('hex'),
      },
    },
    vertex('eth', a.proof.tx, 'transaction'),
    vertex('sol', b.proof.tx, 'transaction'),
    'bridge',
  );
  bridge.counterpart = b.proof;
  bridge.protocol = 'Wormhole WTT';
  const graph = dataset([a, b, bridge]);
  assert.ok(
    run(graph).some(
      (r) => r.total && r.traced === String(amount) && r.steps.at(-1)!.attributed === '10',
    ),
  );
  const forged = { ...b, asset: { ...b.asset!, id: 'sol:another-mint' } };
  assert.ok(!run(dataset([a, forged, bridge])).some((r) => r.total));
});
test('les nombres au-delà de 64 bits conservent la dernière unité et les montants sans preuve restent distincts des frais', () => {
  const n = 2n ** 160n + 7n,
    ev = [payment(1, 'R', 'A', n), payment(2, 'A', 'B', n - 1n), payment(3, 'A', 'C', 1)];
  const out = run(dataset(ev));
  assert.ok(out.some((r) => r.total && r.traced === String(n)));
  assert.ok(
    run(dataset(ev.slice(0, 2))).some(
      (r) => r.traced === String(n - 1n) && r.unresolved === '1' && r.fees === '0',
    ),
  );
});
test('deux dossiers reprennent dans une nouvelle connexion après la perte d’un worker', async () => {
  const { claim, start } = await import('../apps/server/simulation/repository.ts');
  const { simulate } = await import('../apps/server/simulation/service.ts');
  const { control, createRun, insertEvent } = await import('../apps/server/store.ts');
  const dir = mkdtempSync(join(tmpdir(), 'tracer-sim-recovery-')),
    file = join(dir, 'test.db');
  let db = await database('', file);
  try {
    const simulations: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ev = split(),
        id = await createRun(db, ev[0].from, {});
      await db.atomic(async (q) => {
        for (const e of ev) await insertEvent(q, id, e);
      });
      await control(db, id, 'pause');
      simulations.push((await start(db, id, { seed: ev[0].id })).id);
    }
    const first = (await claim(db))!,
      second = (await claim(db))!;
    assert.notEqual(first.sim, second.sim);
    await db.rows('UPDATE sim_work SET wake=0 WHERE token IS NOT NULL');
    await db.close();
    db = await database('', file);
    await simulate(db, { threads: 3, untilIdle: true });
    const list = (id: string) =>
      db.rows('SELECT id FROM sim_results WHERE sim=$1 ORDER BY id', [id]);
    const [a, b] = await Promise.all(simulations.map(list));
    assert.deepEqual(a, b);
    const expected = ['whole', 'partial']
      .flatMap((m) => run(dataset(split()), m as Reading, { recursive: true }).map((s) => s.id))
      .sort();
    assert.deepEqual(
      a.map((r) => r.id),
      expected,
    );
    assert.equal(
      (await db.rows("SELECT COUNT(*) AS n FROM simulations WHERE status='complete'"))[0].n,
      2,
    );
  } finally {
    await db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
test('les ordres indépendants entre réseaux donnent les deux frontières possibles', async () => {
  const { transfer } = await import('../apps/server/simulation/index.ts');
  const rules = [
    payment(1, 'R', 'A', 500),
    payment(2, 'A', 'vault', 200),
    payment(3, 'A', 'B', 300),
    payment(4, 'mint', 'E', 200),
    payment(5, 'E', 'Z', 200),
  ];
  const [seed, lock, local, release, remote] = rules.map((e) => transfer(e)!);
  lock.pending = true;
  lock.credit = 'corridor';
  release.at.chain = remote.at.chain = 'sol';
  release.after = lock.id;
  release.debit = lock.credit;
  release.kind = 'bridge';
  const d = new Dataset(
    pack({
      seed,
      unit: seed.asset,
      list: [lock, local, release, remote],
      issues: [],
      observations: [],
      complete: false,
    }),
  );
  const paths = run(d)
    .filter((r) => r.total)
    .map(ends);
  assert.ok(paths.includes('B:300,E:200'));
  assert.ok(paths.includes('B:300,Z:200'));
});
test('les anciennes preuves sans décimales gardent la même unité de calcul que les nouvelles', () => {
  const ev = [payment(1, 'R', 'A', 500), payment(2, 'A', 'B', 500)];
  const asset = { id: 'tron:TToken', symbol: 'S', decimals: 6 };
  ev[0].asset = { ...asset, decimals: null };
  ev[1].asset = asset;
  const r = run(dataset(ev)).find((s) => s.total)!;
  assert.equal(r.unit.decimals, 6);
  assert.equal(r.traced, '500');
  ev[0].asset.decimals = 3;
  const conflict = dataset(ev);
  assert.equal(run(conflict).find((s) => s.total)!.unit.decimals, null);
  assert.ok(conflict.data.issues.some((v) => v.includes('Précisions contradictoires')));
});

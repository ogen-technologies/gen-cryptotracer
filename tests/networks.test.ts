import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveInput, normalizeStops } from '../packages/core/input.ts';
import {
  defaults,
  options,
  ONDO,
  displayAmount,
  vertex,
  allChains,
  type Chain,
  type Relation,
} from '../packages/core/model.ts';
import { database } from '../apps/server/db.ts';
import { createRun, getRun } from '../apps/server/store.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import type { Adapter, Decoded } from '../apps/server/adapters/base.ts';
import { bitcoin, decodeBitcoin } from '../apps/server/adapters/bitcoin.ts';
import { decodeEvm, decodeLog, evm, signature } from '../apps/server/adapters/evm.ts';
import { decodeSol, solana } from '../apps/server/adapters/solana.ts';
import { readReceipt } from '../apps/server/receipt-data.ts';
import { decodeTron } from '../apps/server/adapters/tron.ts';
import { bindCircle, bridgeMatch, evmSignals, wormCandidate } from '../apps/server/adapters/protocols.ts';
import { parseJSON } from '../apps/server/adapters/base.ts';
import { follows, chronology } from '../apps/server/chronology.ts';
const f = parseJSON(readFileSync(new URL('./fixtures/mainnet.json', import.meta.url), 'utf8'));
const c = parseJSON(readFileSync(new URL('./fixtures/cctp.json', import.meta.url), 'utf8'));
test('un identifiant public est validé et qualifié par réseau avant la recherche', () => {
  assert.deepEqual(
    resolveInput('0xfAbA6f8e4a5E8Ab82F62fe7C39859FA577269BE3').map((c) => c.node.chain),
    ['eth', 'bsc', 'etc'],
  );
  assert.equal(resolveInput('0xFabA6f8e4a5E8Ab82F62fe7C39859FA577269BE3').length, 0);
  assert.equal(resolveInput('a secret seed in many words').length, 0);
  assert.equal(resolveInput(f.btc.txid).filter((x) => x.node.type === 'transaction').length, 5);
  assert.equal(resolveInput(f.sol.tx.transaction.signatures[0])[0].node.type, 'transaction');
  const pub = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    resolved = resolveInput(pub);
  assert.ok(resolved.some((x) => x.node.value === '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH'));
  assert.ok(resolved.some((x) => x.node.value === '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'));
  assert.ok(resolved.some((x) => x.node.value.startsWith('bc1p')));
  assert.deepEqual(options(), defaults);
  assert.throws(() => options({ maxNodes: 0 }));
  assert.deepEqual(normalizeStops(['0xfAbA6f8e4a5E8Ab82F62fe7C39859FA577269BE3']).sort(), [
    'bsc:account:' + ONDO,
    'etc:account:' + ONDO,
    'eth:account:' + ONDO,
  ]);
});
test('les montants conservent leurs unités exactes, même au-delà de 2^53', () => {
  assert.equal(parseJSON('{"amount":100000000000000000003}').amount, '100000000000000000003');
  assert.equal(
    displayAmount('100000000000000000003', { id: 'eth:native', decimals: 18, symbol: 'ETH' }),
    '100,000000000000000003 ETH',
  );
});
test('Bitcoin au bloc 170 et dépense UTXO à plusieurs entrées', () => {
  const d = decodeBitcoin(f.btc);
  assert.equal(d.events.length, 3);
  assert.equal(d.events[1].amount, '1000000000');
  assert.equal(d.events[0].to.type, 'transaction');
  const spend = {
    ...f.btc,
    txid: 'f'.repeat(64),
    status: { ...f.btc.status, block_height: 171 },
    vin: [
      { txid: f.btc.txid, vout: 0, prevout: f.btc.vout[0] },
      { txid: 'b'.repeat(64), vout: 1, prevout: f.btc.vout[0] },
    ],
  };
  const rows = decodeBitcoin(spend).events;
  assert.equal(rows.length, 4);
  assert.ok(follows(d.events[1], rows[0]));
  assert.ok(!follows(d.events[1], rows[1]));
  assert.ok(rows.every((e) => e.from.type === 'transaction' || e.to.type === 'transaction'));
});
test('Bitcoin shares a compact transaction index across sequential receipts for the same block', async t => {
  const hashes = [f.btc.txid,'a'.repeat(64)];
  let lists = 0;
  t.mock.method(globalThis,'fetch',async (url:string) => {
    if (url.endsWith('/txids')) { lists++; return Response.json(hashes); }
    return Response.json({...f.btc,txid:url.split('/').at(-1)});
  });
  const source = bitcoin();
  for (const [index, hash] of hashes.entries()) assert.equal((await source.transaction(hash)).proof.index,index);
  assert.equal(lists,1);
});
test('reçus publics Ethereum, Ethereum Classic, BNB Smart Chain et TRON', () => {
  const eth = decodeEvm('eth', f.eth.tx, f.eth.receipt, f.eth.block, []);
  const ondo = eth.events.find((e) => e.asset?.id === 'eth:' + ONDO)!;
  assert.equal(ondo.asset?.symbol, 'ONDO');
  assert.equal(ondo.amount, BigInt(f.eth.receipt.logs[0].data).toString());
  assert.equal(ondo.proof.position, 'log/' + Number(f.eth.receipt.logs[0].logIndex));
  assert.equal(
    decodeEvm('etc', f.etc.tx, f.etc.receipt, f.etc.block, []).events[0].amount,
    BigInt(f.etc.tx.value).toString(),
  );
  assert.equal(
    decodeEvm('bsc', f.bsc.tx, f.bsc.receipt, f.bsc.block, []).events[0].to.value,
    f.bsc.tx.to.toLowerCase(),
  );
  const tron = decodeTron(f.tron.tx, f.tron.info, f.tron.block, f.tron.index);
  assert.equal(tron.events[0].amount, String(f.tron.tx.raw_data.contract[0].parameter.value.amount));
  assert.equal(tron.events[0].asset?.symbol, 'TRX');
  assert.equal(
    decodeEvm('eth', f.eth.tx, { ...f.eth.receipt, status: '0x0' }, f.eth.block, []).events.length,
    0,
  );
  const calldata = decodeEvm(
    'etc',
    { ...f.etc.tx, input: '0x1234', value: '0x0', toContract: false },
    f.etc.receipt,
    f.etc.block,
    [],
  ).events[0];
  assert.equal(calldata.kind, 'transfer');
  assert.equal(calldata.to.type, 'address');
  assert.equal(calldata.amount, '0');
});
test('l’index des autorisations retrouve le délégataire même sans paiement ni appel direct', async (t) => {
  const tx = f.eth.tx.hash,
    seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const q = new URL(url).searchParams;
    assert.equal(q.get('topic2'), '0x' + ONDO.slice(2).padStart(64, '0'));
    assert.equal(q.get('topic0_2_opr'), 'and');
    seen.push(q.get('topic0')!);
    return new Response(JSON.stringify({ status: '1', result: [{ transactionHash: tx }] }));
  });
  const result = await evm('eth').history(
    vertex('eth', ONDO),
    { height: 100, hash: 'pin', time: 1000 },
    { step: 4 },
  );
  assert.deepEqual(result.ids, [tx]);
  assert.equal(result.next, null);
  assert.equal(seen.length, 2);
});
test('autorisations et lots NFT ont des événements indépendants de tout paiement', () => {
  const p = decodeBitcoin(f.btc).proof;
  const addr = '0x' + '1'.repeat(40),
    word = (v: number) => BigInt(v).toString(16).padStart(64, '0'),
    t = (v: number) => '0x' + word(v);
  const proof = { ...p, chain: 'eth' as const, position: 'log/0' };
  const a = decodeLog(proof, {
    address: addr,
    topics: [signature('Approval(address,address,uint256)'), t(2), t(3)],
    data: t(42),
  });
  assert.equal(a[0].kind, 'approval');
  assert.equal(a[0].amount, '42');
  const lot = decodeLog(proof, {
    address: addr,
    topics: [signature('TransferBatch(address,address,address,uint256[],uint256[])'), t(1), t(2), t(3)],
    data: '0x' + [64, 160, 2, 7, 9, 2, 100, 200].map(word).join(''),
  });
  assert.deepEqual(
    lot.map((e) => [e.asset?.tokenId, e.amount]),
    [
      ['7', '100'],
      ['9', '200'],
    ],
  );
  assert.notEqual(lot[0].id, lot[1].id);
});
test('un compte SPL fermé est rattaché à son propriétaire historique', () => {
  const t = structuredClone(f.sol.tx),
    a = t.transaction.message.accountKeys;
  const src = a[0].pubkey,
    dst = a[1].pubkey,
    mint = a[3].pubkey,
    owner = a[4].pubkey;
  t.meta.preTokenBalances = [{ accountIndex: 0, mint, owner, uiTokenAmount: { decimals: 6 } }];
  t.meta.postTokenBalances = [{ accountIndex: 1, mint, owner: dst, uiTokenAmount: { decimals: 6 } }];
  t.transaction.message.instructions = [
    {
      program: 'spl-token',
      programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      parsed: {
        type: 'transfer',
        info: { source: src, destination: dst, authority: owner, amount: '71' },
      },
    },
  ];
  t.meta.innerInstructions = [];
  const e = decodeSol(t, f.sol.block, f.sol.index).events.find((e) => e.kind === 'transfer')!;
  assert.equal(e.from.value, owner);
  assert.equal(e.to.value, dst);
  assert.equal(e.amount, '71');
});
test('Wormhole 709468 resolves the real operation in both directions and checks supplied identities', async (t) => {
  const s = decodeEvm('eth', f.worm.tx, f.worm.receipt, f.worm.block, []).signals[0];
  const sol = structuredClone(f.sol.tx);
  const ix = sol.transaction.message.instructions.find(
    (x: any) => x.accounts?.[2] === f.sol.posted.account,
  );
  ix.postedVaa = f.sol.posted.data;
  const r = decodeSol(sol, f.sol.block, f.sol.index).signals[0];
  assert.ok(bridgeMatch(s, r));
  const operation = JSON.parse(readFileSync(new URL('./fixtures/wormhole-709468.json', import.meta.url), 'utf8'));
  let answer = operation;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.ok(url.endsWith('/' + s.key));
    return Response.json(answer);
  });
  assert.equal(await wormCandidate(s), r.proof.tx);
  assert.equal(await wormCandidate(r), s.proof.tx);
  answer = { data: operation };
  assert.equal(await wormCandidate(s), r.proof.tx);
  for (const fields of [{ sequence: '709467' }, { id: 'another/message' },
    { sourceChain: { ...operation.sourceChain, chainId: 4 } },
    { sourceChain: { ...operation.sourceChain, transaction: { txHash: 'wrong' } } }]) {
    answer = { ...operation, ...fields };
    assert.equal(await wormCandidate(s), undefined);
  }
  assert.equal(s.destination, 'sol');
  assert.match(s.key, /709468$/);
  assert.ok(!bridgeMatch(s, { ...r, key: r.key + '0' }));
  assert.ok(!bridgeMatch(s, { ...r, payload: 'different' }));
  const fake = structuredClone(f.worm.receipt);
  fake.logs.forEach((l: any) => {
    l.address = '0x' + '0'.repeat(40);
  });
  assert.deepEqual(evmSignals(s.proof, f.worm.tx, fake), []);
});
test('Solana requires the requested signature in the finalized block, including index zero', async (t) => {
  const sample = structuredClone(f.sol.tx);
  sample.transaction.message.instructions = [{ program:'system', programId:'11111111111111111111111111111111',
    parsed:{type:'transfer',info:{source:'sender',destination:'recipient',lamports:42}} }];
  sample.meta.innerInstructions = [];
  const hash = sample.transaction.signatures[0];
  const block = { blockhash: f.sol.block.hash, blockTime: f.sol.block.time / 1000, signatures: [hash] };
  let reply = block;
  let blockReads = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { method } = JSON.parse(String(init.body));
    if (method === 'getBlock') blockReads++;
    return Response.json({ result: method === 'getTransaction' ? sample : reply });
  });
  const adapter = solana();
  for (const invalid of [{ signatures: [] }, { signatures: undefined }, { signatures: [hash,hash] },
    { blockhash: '' }]) {
    reply = { ...block, ...invalid } as typeof block;
    await assert.rejects(adapter.transaction(hash), /bloc Solana|Bloc Solana/);
  }
  await assert.rejects(adapter.transaction('incorrect'), /signature demandée/);
  reply = block;
  const before = blockReads;
  const [receipt] = await Promise.all([adapter.transaction(hash), adapter.transaction(hash)]);
  assert.equal(receipt.proof.index, 0);
  assert.ok(receipt.events.some(e => e.amount === '42'));
  assert.equal(blockReads - before, 1);
  for (const index of [null, -1])
    assert.equal(readReceipt(JSON.stringify({ ...receipt, proof: { ...receipt.proof, index } }), 'sol', hash), undefined);
  assert.ok(readReceipt(JSON.stringify(receipt), 'sol', hash));
  const db = await database('',':memory:');
  t.after(() => db.close());
  const pinned: Adapter = { ...adapter, anchor:async () => f.sol.block, block:async () => f.sol.block };
  const adapters = Object.fromEntries(allChains.map(chain => [chain,pinned])) as Adapters;
  const id = await createRun(db,vertex('sol',hash,'transaction'),{maxDepth:1});
  const legacy = { ...receipt, proof:{...receipt.proof,index:-1} };
  await db.rows("INSERT INTO receipts(run,chain,tx,data) VALUES($1,'sol',$2,$3)", [id,hash,JSON.stringify(legacy)]);
  reply = { ...block, signatures:[] };
  await tick(db,adapters);
  assert.equal((await getRun(db,id))?.status,'partial');
  assert.equal((await getRun(db,id))?.events,0);
  assert.ok((await db.rows('SELECT reason FROM gaps WHERE run=$1',[id]))[0].reason.includes('signature'));
});
test('Blockscout diagnoses a multi-page cursor cycle and retains decoded evidence', async (t) => {
  const pages: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/internal-transactions')) {
      pages.push(new URL(url).search);
      assert.ok(pages.length <= 3);
      return Response.json({ items: [], next_page_params: pages.length === 2 ? { index: 6 } : { index: 5 } });
    }
    const { method } = JSON.parse(String(init.body));
    const results: Record<string,unknown> = { eth_getTransactionByHash: f.eth.tx,
      eth_getTransactionReceipt: f.eth.receipt, eth_getBlockByHash: f.eth.block, eth_getCode: '0x' };
    return Response.json({ result: results[method] ?? '0x0' });
  });
  const receipt = await evm('eth').transaction(f.eth.tx.hash);
  assert.deepEqual(pages, ['', '?index=5', '?index=6']);
  assert.ok(receipt.gaps?.some(gap => gap.includes('Pagination répétée')));
  assert.ok(receipt.events.length);
});
test('CCTP V2 associe le burn à son nonce attesté et à la réception USDC', async (t) => {
  const send = decodeEvm('eth', c.tx, c.receipt, c.block, []).signals[0],
    receive = decodeSol(c.solana.tx, c.solana.block, c.solana.index).signals[0];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(c.iris)));
  assert.equal(bridgeMatch(send, receive), false);
  const bound = await bindCircle(send);
  assert.ok(bridgeMatch(bound, receive));
  assert.equal(bound.lookup, c.solana.tx.transaction.signatures[0]);
  assert.ok(!bridgeMatch({ ...bound, target: 'other' }, receive));
});
test('le worker traverse un pont confirmé dans les deux sens et conserve une réception manquante comme lacune', async (t) => {
  const source = decodeEvm('eth', c.tx, c.receipt, c.block, []),
    destination = decodeSol(c.solana.tx, c.solana.block, c.solana.index);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(c.iris)));
  let delivered = true;
  const adapter = (chain: Chain): Adapter => {
    const data = chain === 'eth' ? source : destination;
    const anchor = { height: data.proof.height, hash: data.proof.blockHash, time: data.proof.time };
    return {
      chain,
      async anchor() {
        return anchor;
      },
      async block() {
        return anchor;
      },
      async history(n) {
        return {
          ids: chain === 'eth' && n.value === source.signals[0].sender ? [source.proof.tx] : [],
          next: null,
        };
      },
      async transaction(tx): Promise<Decoded> {
        assert.equal(tx, data.proof.tx);
        return chain === 'sol' && !delivered ? { ...data, signals: [] } : data;
      },
    };
  };
  const adapters = Object.fromEntries(allChains.map((chain) => [chain, adapter(chain)])) as Adapters;
  const db = await database('', ':memory:');
  try {
    for (const [initial, confirmed] of [
      [source, true],
      [destination, true],
      [source, false],
    ] as const) {
      delivered = confirmed;
      const id = await createRun(db, vertex(initial.proof.chain, initial.proof.tx, 'transaction'));
      for (let i = 0; i < 200; i++) {
        if (!(await tick(db, adapters))) break;
      }
      const links = await db.rows("SELECT id,payload FROM events WHERE run=$1 AND kind='bridge'", [id]);
      assert.equal(links.length, delivered ? 1 : 0);
      assert.equal((await getRun(db, id))?.status, delivered ? 'complete' : 'partial');
      if (delivered) {
        const edge: Relation = JSON.parse(links[0].payload);
        assert.equal(edge.counterpart?.tx, destination.proof.tx);
        const outgoing = source.events.find((e) => e.kind === 'transfer')!,
          incoming = destination.events.find((e) => e.kind === 'transfer')!;
        assert.ok(
          (await chronology(db, id, outgoing.id, 'out', 0, 200))?.items.some((e) => e.id === edge.id),
        );
        assert.ok(
          (await chronology(db, id, edge.id, 'out', 0, 200))?.items.some((e) => e.id === incoming.id),
        );
        assert.ok(
          (await chronology(db, id, incoming.id, 'in', 0, 200))?.items.some((e) => e.id === edge.id),
        );
        assert.ok(
          (await chronology(db, id, edge.id, 'in', 0, 200))?.items.some((e) => e.id === outgoing.id),
        );
      }
    }
  } finally {
    await db.close();
  }
});

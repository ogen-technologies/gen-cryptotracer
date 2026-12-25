import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { createRun, insertNode, insertEvent } from '../apps/server/store.ts';
import type { Store } from '../apps/server/db.ts';
import { relation, vertex, type Graph, type Relation } from '../packages/core/model.ts';
import type { FlowMap, FlowSnapshot, PairActivity, PairCommon, PairDetail } from '../packages/core/flows.ts';
import type { FlowMoment } from '../packages/core/flow-time.ts';
import type { MapDates } from '../packages/core/map-view.ts';

export async function verifyFlows(db: Store) {
  const api = app(db);
  try {
    const a = vertex('tron', 'alice'),
      b = vertex('tron', 'bob'),
      c = vertex('tron', 'carol'),
      d = vertex('eth', 'send', 'transaction'),
      e = vertex('sol', 'receive', 'transaction');
    const id = await createRun(db, a, {}, 'Paires', true);
    const prefix = '/api/v1/runs/' + id;
    const usdt = { id: 'tron:usd', symbol: 'USDT', decimals: 6 },
      rare = { id: 'tron:nft', symbol: 'Lot', decimals: 0, tokenId: '987654321' };
    const proof = (position: string) => ({
      chain: 'tron' as const,
      tx: 'one',
      position,
      index: 0,
      height: 1,
      time: 40,
      source: 'Exemple',
      raw: {},
      blockHash: 'block',
    });
    const proofB = relation({ ...proof('bridge'), chain: 'eth', tx: 'same' }, d, e, 'bridge');
    proofB.counterpart = { ...proof('receive'), chain: 'sol', tx: 'same', time: 75 };
    const rows: Relation[] = [
      relation(proof('send'), a, b, 'transfer', usdt, '100000000'),
      relation(proof('back'), b, a, 'transfer', usdt, '20000000'),
      relation(proof('approval'), a, b, 'approval', usdt, '99999999999999999999'),
      relation(proof('another'), a, c, 'transfer', usdt, '7000000'),
      relation(proof('item'), b, c, 'transfer', rare, '900719925474099300001'),
      relation(proof('self'), c, c, 'transfer', rare, '2'),
      relation(proof('unknown'), b, c, 'transfer', { id: 'tron:x', symbol: 'X', decimals: null }),
      proofB,
    ];
    await db.atomic(async (q) => {
      for (const n of [b, c, d, e]) await insertNode(q, id, n, 1, a.id);
      for (const r of rows) await insertEvent(q, id, r);
    });
    const read = async <T>(path: string, params: Record<string, string>) => {
      const res = await api.inject(prefix + path + '?' + new URLSearchParams(params));
      assert.equal(res.statusCode, 200, res.body.slice(0, 200));
      return res.json<T>();
    };
    const pair = (x: string, y: string, extra: Record<string, string> = {}) =>
      read<PairDetail>('/flows/pair', { a: x, b: y, ...extra });
    const filter = (basis: string, unit: typeof usdt | typeof rare, min: string, max: string, peers=true) =>
      ({mode:'full', amountFilter:JSON.stringify({basis,asset:unit.id,tokenId:'tokenId' in unit?unit.tokenId:undefined,min,max,peers})});
    const exactAmount = filter('transfer',usdt,'20000000','20000000');
    const points = { a: a.id, b: b.id };
    const pairActivity = (extra: Record<string,string>) =>
      read<PairActivity>('/flows/pair/activity', { ...points, ...extra });
    const common = (extra: Record<string,string>) =>
      read<PairCommon>('/flows/pair/common', { ...points, ...extra });
    assert.equal((await pairActivity({ direction: 'ba', tx: 'ONE', bin: '0' })).items[0].event.id, rows[1].id);
    assert.equal((await pairActivity({ eventKind: 'transfer' })).histogram.bins[0], 2);
    assert.equal((await pairActivity({ kind: 'approval', eventKind: 'transfer' })).total, 0);
    assert.equal((await pairActivity({ ...exactAmount, direction: 'ab' })).total, 0);
    assert.equal((await pairActivity({ a: d.id, b: e.id, from: '60', to: '90' })).items[0].at, 75);
    assert.equal((await pairActivity({ a: b.id, b: c.id, asset: rare.id, tokenId: rare.tokenId })).total, 1);
    const shared = await common({});
    assert.equal(shared.total, 1);
    assert.equal(shared.items[0].node.id, c.id);
    assert.deepEqual(shared.items[0].patterns.map(p => p.kind), ['target']);
    assert.equal((await common({ assets: JSON.stringify([usdt]) })).total, 0);
    assert.equal((await common({ a: b.id })).total, 0);
    assert.equal((await read<FlowMap>('/flows',exactAmount)).pairs[0].events,1);
    assert.deepEqual((await pair(a.id,b.id,exactAmount)).proofs.map(e=>e.id),[rows[1].id]);
    assert.equal((await read<FlowMap>('/flows',filter('transfer',usdt,'110000000','130000000'))).pairs.length,0);
    assert.equal((await read<FlowMap>('/flows',filter('transfer',rare,'900719925474099300001','900719925474099300001'))).pairs.length,1);
    const turnover = await read<FlowMap>('/flows',filter('volume',rare,'900719925474099300003','900719925474099300003'));
    assert.deepEqual(turnover.matchedWallets,[c.id]);
    const page = await read<{moments:FlowMoment[]}>('/flows/timeline',exactAmount);
    assert.deepEqual(page.moments.map(m=>m[0]),[rows[1].id]);
    const invalid = await api.inject(prefix+'/flows?'+new URLSearchParams(filter('transfer',usdt,'5','1')));
    assert.equal(invalid.statusCode,400);
    await db.rows('INSERT INTO profile_assets(run,node,id,priority,lookup,data) VALUES($1,$2,$3,2,$4,$5)',[
      id,a.id,JSON.stringify([usdt.id,null]),usdt.symbol,JSON.stringify({...usdt,category:'token',amount:'0',standard:'fixture',source:'fixture'})]);
    const balances = await read<FlowMap>('/flows', filter('balance',usdt,'0','0',false));
    assert.deepEqual(balances.matchedWallets,[a.id]);
    assert.equal(balances.pairs.length,0);
    const walletFilter = { basis: 'wallets', peers: true,
      balance: { asset: usdt.id, min: '0', max: '0' }, volume: { asset: usdt.id, min: '127000000', max: '127000000' } };
    const combined = { mode: 'full', amountFilter: JSON.stringify(walletFilter) };
    assert.deepEqual((await read<FlowMap>('/flows', combined)).matchedWallets, [a.id]);
    assert.deepEqual((await pair(a.id, b.id, combined)).proofs.map(e => e.id).sort(), rows.slice(0,3).map(e => e.id).sort());
    const disjoint = { ...walletFilter, volume: { asset: rare.id, tokenId: rare.tokenId, min: '1' } };
    assert.deepEqual((await read<FlowMap>('/flows', { amountFilter: JSON.stringify(disjoint) })).matchedWallets, []);
    assert.deepEqual((await read<FlowMap>('/flows', { amountFilter: JSON.stringify({ ...walletFilter, peers:false }) })).pairs, []);
    for (const bad of [{ basis: 'wallets' }, { ...walletFilter, asset: usdt.id }, { basis:'transfer',asset:usdt.id,min:'1',volume:walletFilter.volume }])
      assert.equal((await api.inject(prefix+'/flows?'+new URLSearchParams({amountFilter:JSON.stringify(bad)}))).statusCode,400);
    assert.ok((await read<typeof usdt[]>('/flows/assets',{})).some(v=>v.id===usdt.id));
    const full = await read<FlowMap>('/flows', { mode: 'full' }),
      first = await pair(a.id, b.id);
    assert.equal(first.pair.transactions, 1);
    assert.deepEqual([first.pair.transactionsAB, first.pair.transactionsBA], [1, 1]);
    assert.equal(first.pair.events, 3);
    assert.equal(first.pair.ab, 2);
    assert.equal(first.pair.ba, 1);
    assert.equal(first.pair.volumes[0].ab, '100000000');
    assert.equal(first.pair.volumes[0].ba, '20000000');
    assert.equal(first.proofs.length, 3);
    assert.equal((await pair(b.id, a.id, { offset: '1', limit: '1' })).pair.volumes[0].ab, '20000000');
    assert.equal((await pair(b.id, a.id, { offset: '1', limit: '1' })).proofs.length, 1);
    assert.equal((await pair(a.id, b.id, { kind: 'approval' })).pair.volumes.length, 0);
    const group = 'group:tron:1:address',
      grouped = await pair(a.id, group, { mode: 'compact' });
    const foldedGraph = await read<Graph>('/graph', { mode: 'compact' });
    assert.deepEqual(foldedGraph.nodes.find((n) => n.id === group)?.groupParents, [a.id]);
    assert.equal(grouped.pair.transactions, 1);
    assert.equal(grouped.pair.events, 4);
    assert.equal(grouped.pair.volumes[0].ab, '107000000');
    assert.equal((await pairActivity({ b: group, mode: 'compact', direction: 'ab' })).total, 3);
    assert.equal((await common({ b: group, mode: 'compact' })).total, 0);
    assert.equal((await common({ b: group, mode: 'compact', groups: JSON.stringify({ [group]: 1 }) })).items[0].node.id, b.id);
    const partial = await pair(a.id, group, {
      mode: 'compact',
      groups: JSON.stringify({ [group]: 1 }),
    });
    assert.equal(partial.pair.volumes[0].ab, '7000000');
    assert.equal(partial.pair.events, 1);
    assert.equal((await pair(a.id, b.id, { mode: 'compact' })).pair.events, 3);
    const inside = await pair(group, group, { mode: 'compact' });
    assert.equal(inside.pair.events, 3);
    assert.equal(inside.pair.transactions, 1);
    const nft = inside.pair.volumes.find((v) => inside.assets[v.asset].tokenId)!;
    assert.equal(nft.ab, '900719925474099300003');
    assert.equal(nft.ba, '0');
    assert.equal(inside.pair.missing, 1);
    assert.equal(inside.pair.volumes.find((v) => inside.assets[v.asset].id === 'tron:x')?.abUnknown, 1);
    const bridge = await pair(d.id, e.id);
    assert.equal(bridge.pair.transactions, 2);
    assert.equal(bridge.pair.volumes.length, 0);
    assert.deepEqual([bridge.first, bridge.last], [40, 75]);
    const inWindow = (from: number, to: number) => ({ from: String(from), to: String(to) });
    const bounded = await read<FlowMap>('/flows', { mode: 'full', ...inWindow(40,75) });
    const byEndpoints = (data: FlowMap) => [...data.pairs].sort((a,b) => a.a.localeCompare(b.a) || a.b.localeCompare(b.b));
    assert.deepEqual(byEndpoints(bounded), byEndpoints(full));
    const one = await pair(a.id, b.id, inWindow(40,40));
    assert.deepEqual(one.pair, first.pair);
    assert.deepEqual(one.proofs.map(e => e.id), first.proofs.map(e => e.id));
    const landing = await pair(d.id, e.id, inWindow(75,75));
    assert.deepEqual([landing.first,landing.last,landing.pair.transactions,landing.pair.events], [75,75,1,1]);
    assert.deepEqual(landing.proofs.map(e => e.id), [proofB.id]);
    assert.equal(landing.pair.observedSide,'b');
    assert.equal((await pair(e.id,d.id,inWindow(75,75))).pair.observedSide,'a');
    assert.equal((await pair(d.id,e.id,inWindow(41,74))).pair.events, 0);
    assert.equal((await pair(d.id,e.id,inWindow(40,40))).pair.transactions, 1);
    const boundedGroup = await pair(a.id,group,{mode:'compact',...inWindow(40,40)});
    assert.deepEqual(boundedGroup.pair, grouped.pair);
    const histogram = await read<import('../packages/core/flows.ts').FlowHistogram>('/flows/time', {});
    assert.deepEqual([histogram.from,histogram.to,histogram.bins.reduce((a,b) => a+b,0)], [40,75,rows.length+1]);
    const activity = (params: Record<string, string>) => read<{ moments: FlowMoment[] }>('/flows/timeline', params);
    const timeline = await activity(inWindow(75,75));
    assert.deepEqual(timeline.moments.map(m => [m[0],m[3],m[9]]), [[proofB.id,75,'arrival']]);
    assert.deepEqual((await activity({ asset: usdt.id })).moments.map(m => m[0]).sort(), [rows[0].id, rows[1].id, rows[3].id].sort());
    assert.equal((await activity({ asset: rare.id, tokenId: rare.tokenId })).moments.length, 2);
    assert.deepEqual((await activity({ asset: rare.id, tokenId: 'other' })).moments, []);
    assert.equal((await api.inject(prefix+'/flows?from=76&to=40')).statusCode,400);
    assert.equal((await api.inject(prefix+'/flows?from=oops')).statusCode,400);
    const replay = await api.inject(prefix+'/flows/replay?mode=full');
    assert.equal(replay.statusCode,200,replay.body.slice(0,200));
    const chunks = replay.body.trim().split('\n').map(s => JSON.parse(s));
    assert.equal(chunks[0].snapshot.topology.totalNodes,5);
    assert.equal(chunks.flatMap(c => c.moments ?? []).length,rows.length+1);
    assert.deepEqual(chunks.at(-1),{done:true});
    const suffix = await api.inject(prefix+'/flows/replay?mode=full&startAt=75');
    assert.equal(suffix.statusCode, 200);
    const anchored = suffix.body.trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(anchored[0].snapshot, chunks[0].snapshot);
    assert.deepEqual(anchored.flatMap(c => c.moments ?? []), timeline.moments);
    assert.deepEqual((await activity({ startAt:'75' })).moments, timeline.moments);
    for (const route of ['/flows/replay', '/flows/timeline']) {
      for (const query of ['startAt=bad', 'startAt=0', 'startAt=100&from=40&to=75'])
        assert.equal((await api.inject(prefix + route + '?' + query)).statusCode, 400);
    }
    const reversedBridge = await pair(e.id, d.id);
    assert.deepEqual([reversedBridge.pair.transactionsAB, reversedBridge.pair.transactionsBA], [0, 2]);
    assert.equal((await pair(a.id, e.id)).pair.events, 0);
    assert.equal((await read<FlowMap>('/flows', { focus: b.id, mode: 'path' })).pairs.length, 1);
    assert.equal(
      full.pairs.reduce((n, p) => n + p.events, 0),
      rows.length,
    );
    assert.equal((await api.inject(prefix + '/flows/pair?a=bad&b=other')).statusCode, 404);
    assert.equal((await api.inject(prefix + '/flows?groups=invalid')).statusCode, 400);
    await db.atomic((q) =>
      insertEvent(q, id, relation({ ...proof('new'), tx: 'two' }, a, b, 'transfer', usdt, '0')),
    );
    const next = await pair(a.id, b.id);
    assert.ok(next.revision > full.revision);
    assert.equal(next.pair.transactions, 2);
    const synced = await read<FlowSnapshot>('/flows', {
      mode: 'compact',
      graphRevision: String(full.revision),
    });
    assert.equal(synced.revision, next.revision);
    assert.equal(synced.topology?.graphRevision, synced.revision);
    assert.equal(synced.topology?.grouped, true);
    assert.equal(
      (await read<FlowSnapshot>('/flows', { graphRevision: String(next.revision) })).topology,
      undefined,
    );
    const later = relation({ ...proof('later'), time: 100, tx: 'later' }, a, b, 'transfer', usdt, '12000000');
    await db.atomic(q => insertEvent(q, id, later));
    const window = { ...combined, from: '40', to: '40' };
    const histogramFor = async (params: Record<string,string>) =>
      (await read<import('../packages/core/flows.ts').FlowHistogram>('/flows/time', params)).bins.reduce((a,b) => a+b, 0);
    assert.equal(await histogramFor(combined), 0);
    assert.deepEqual((await read<FlowMap>('/flows', window)).matchedWallets, [a.id]);
    assert.ok(await histogramFor(window) > (await activity(window)).moments.length, 'the histogram includes activity beyond the period for the same eligible wallets');
    assert.equal(await histogramFor({ ...window, from:'100', to:'100' }), 0);
    assert.deepEqual((await activity({ ...window, startAt:'40' })).moments, (await activity(window)).moments);
    const rootTx = vertex('tron', 'one', 'transaction');
    const seeded = await createRun(db, rootTx, {}, 'Transaction racine', true);
    await db.atomic(async (q) => {
      for (const n of [a, b]) await insertNode(q, seeded, n, 1, rootTx.id);
      await insertEvent(q, seeded, rows[0]);
    });
    const seededFlows = (dates: string) => api.inject('/api/v1/runs/' + seeded + '/flows?mode=full&' + dates);
    const observed = await seededFlows('from=40&to=40');
    assert.equal(observed.statusCode, 200);
    assert.deepEqual(observed.json<FlowMap>().transactionNodes, [[rootTx.id, a.id, b.id]]);
    assert.equal((await seededFlows('from=41&to=75')).json<FlowMap>().transactionNodes, undefined);
    // Two entries of the same NFT contract and a fungible asset share one on-chain transaction.
    const anotherItem = { ...rare, tokenId: '0' };
    const scopedProof = relation(proof('same-pair'), b, c, 'transfer', anotherItem, '7');
    await insertEvent(db, id, scopedProof);
    const scope = (...assets: { id: string; tokenId?: string }[]) => ({
      mode: 'full', assets: JSON.stringify(assets.map(({ id, tokenId }) => ({ id, tokenId }))),
    });
    const selected = scope(anotherItem, rare, anotherItem);
    const filtered = await read<FlowMap>('/flows', selected);
    assert.deepEqual(filtered.selectedAssets, [{ id: rare.id, tokenId: '0' }, { id: rare.id, tokenId: rare.tokenId }]);
    const both = await pair(b.id, c.id, selected);
    assert.equal(both.pair.transactions, 1);
    assert.equal(both.pair.events, 2);
    assert.deepEqual(both.proofs.map(p => p.id).sort(), [scopedProof.id, rows[4].id].sort());
    assert.deepEqual(Object.fromEntries(both.pair.volumes.map(v => [both.assets[v.asset].tokenId, v.ab])), {
      '0': '7', [rare.tokenId]: '900719925474099300001',
    });
    assert.deepEqual((await pair(b.id,c.id,scope(anotherItem))).proofs.map(p => p.id), [scopedProof.id]);
    assert.equal((await pair(b.id,c.id,scope({id:rare.id}))).pair.events, 0);
    assert.deepEqual((await pair(a.id,b.id,{ ...scope(usdt), kind:'approval' })).proofs.map(p => p.id), [rows[2].id]);
    assert.deepEqual((await pair(d.id,e.id,scope(usdt,rare))).proofs, []);
    assert.equal(await histogramFor(selected), 3);
    assert.equal(await histogramFor(scope(anotherItem)), 1);
    assert.equal((await activity({ ...selected, from: '40', to: '40' })).moments.length, 3);
    for (const mismatch of [exactAmount, combined])
      assert.equal((await api.inject(prefix + '/flows/timeline?' + new URLSearchParams({ ...selected, ...mismatch }))).statusCode, 400);
    const stream = await api.inject(prefix + '/flows/replay?' + new URLSearchParams(selected));
    assert.equal(stream.statusCode, 200);
    const frames = stream.body.trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(frames[0].snapshot.selectedAssets, filtered.selectedAssets);
    assert.deepEqual(frames.flatMap(f => (f.moments ?? []).map((m: FlowMoment) => m[0])).sort(), [scopedProof.id, rows[4].id, rows[5].id].sort());
    const folded = await pair(group, group, { ...selected, mode:'compact' });
    assert.equal(folded.pair.transactions, 1);
    assert.equal(folded.pair.events, 3);
    const namesake = { ...usdt, id:'tron:usd-copy', decimals: 18 };
    const copyProof = relation(proof('another-contract'), b, c, 'transfer', namesake, '10');
    await insertEvent(db, id, copyProof);
    assert.deepEqual((await pair(b.id,c.id,scope(namesake))).proofs.map(p => p.id), [copyProof.id]);
    assert.equal((await pair(b.id,c.id,scope(usdt))).pair.events, 0);
    for (const assets of ['{}', 'null', '[null]', '[{"id":""}]', '[{"id":"asset","tokenId":1}]'])
      assert.equal((await api.inject(prefix + '/flows?' + new URLSearchParams({ assets }))).statusCode, 400);
    const dates = async (params: Record<string, string>) => new Map(await read<MapDates>('/graph/dates', params));
    assert.equal((await dates({ mode: 'compact' })).get(group), 40);
    const send = vertex('eth', 'out'), receive = vertex('sol', 'in'), missing = vertex('sol', 'unknown');
    const tx = vertex('eth', 'same', 'transaction'), receipt = vertex('btc', 'bare', 'transaction');
    const token = vertex('tron', 'usd', 'contract');
    await db.atomic(async q => {
      for (const n of [send, receive, missing, tx, receipt, token]) await insertNode(q, id, n, 2, b.id);
      await insertEvent(q, id, { ...relation({ ...proofB.proof, position: 'bridge2' }, send, receive, 'bridge'), counterpart: proofB.counterpart });
      await insertEvent(q, id, relation({ ...proofB.proof, position: 'pending' }, send, missing, 'bridge'));
      await insertEvent(q, id, relation({ ...proof('early'), time: 12 }, c, b, 'call'));
      await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)',
        [id, 'btc', 'bare', JSON.stringify({ proof: { time: 23 } })]);
    });
    const fullDates = await dates({ mode: 'full' });
    assert.deepEqual([send, receive, missing, tx, receipt, token].map(n => fullDates.get(n.id)), [40,75,undefined,40,23,40]);
    assert.equal((await dates({ mode:'compact' })).get(group), 12, 'an earlier proof moves its folded group');
    const pathDates = await dates({ mode: 'path', focus: receive.id });
    assert.equal(pathDates.get(receive.id), 75);
    assert.equal(pathDates.has(c.id), false);
    const intermediaries = ['ordered','same-time','reversed','other-token','no-date','first-only','second-only']
      .map(value => vertex('tron', value));
    await db.atomic(async q => {
      for (const [i, x] of intermediaries.entries()) {
        await insertNode(q, id, x, 2, a.id);
        const deposit = { ...proof('credit' + i), time: i === 4 ? 0 : 100 };
        const debit = { ...proof('debit' + i), tx: 'other', time: i === 1 ? 100 : i === 2 ? 80 : 200 };
        if (i !== 6) await insertEvent(q, id, relation(deposit, a, x, 'transfer', rare, '34'));
        if (i === 0) await insertEvent(q, id, relation({ ...deposit, time: 193, position: 'closest' }, a, x, 'transfer', rare, '34'));
        if (i !== 5) await insertEvent(q, id, relation(debit, x, b, 'transfer',
          i === 3 ? { ...rare, tokenId: 'other' } : rare, '32'));
      }
    });
    const examples = await common({ mode:'compact' });
    const related = examples.items.filter(item => intermediaries.some(n => item.node.id === n.id));
    assert.equal(related.length, 5);
    const relays = related.flatMap(item => item.patterns.filter(p => p.kind === 'ab'));
    assert.equal(relays.length, 1);
    assert.equal(relays[0].first.to.id, intermediaries[0].id);
    assert.equal(relays[0].first.proof.time, 193);
    assert.equal(relays[0].second.amount, '32');
    const reverse = await common({ a: b.id, b: a.id, ...scope(rare) });
    assert.equal(reverse.items.filter(item => item.patterns.some(p => p.kind === 'ba')).length, 1);
    assert.equal((await common(inWindow(194, 200))).total, 0);
    assert.equal((await common({ ...scope(rare), limit: '1' })).items.length, 1);
    assert.equal((await pair(a.id, b.id, { summary: '1' })).proofs.length, 0);
    for (const [field, value] of [['bin','-1'],['bin','32'],['eventKind','fake'],['direction','invalid']])
      assert.equal((await api.inject(prefix + '/flows/pair/activity?' + new URLSearchParams({ ...points, [field]: value }))).statusCode,400);
  } finally {
    await api.close();
  }
}

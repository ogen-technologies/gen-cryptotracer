import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { createRun, getRun, insertNode, insertEvent, queue } from '../apps/server/store.ts';
import type { Store } from '../apps/server/db.ts';
import { executeJob, tick, type Adapters } from '../apps/server/engine.ts';
import { PendingReads } from '../apps/server/reads.ts';
import { claimJobs, capacities } from '../apps/server/jobs.ts';
import { rankNeighbor } from '../apps/server/exploration.ts';
import { dispatchWatch } from '../apps/server/branch-updates.ts';
import { start } from '../apps/server/simulation/repository.ts';
import { suggestions } from '../apps/server/simulation/suggestions.ts';
import { simulate } from '../apps/server/simulation/service.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { archived, listSimulations } from '../apps/server/simulation/reads.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  vertex,
  relation,
  nativeAsset,
  allChains,
  type Graph,
  type GraphCounts,
  type Vertex,
} from '../packages/core/model.ts';

const address = (c: string) => vertex('eth', '0x' + c.repeat(40));
const [a, b, c, d, e, z] = ['1', '2', '3', '4', '5', '6'].map(address);
const event = (from: Vertex, to: Vertex, height: number, amount = '12') =>
  relation(
    {
      chain: 'eth',
      height,
      time: height * 1000,
      tx: '0x' + height.toString(16).padStart(64, '0'),
      blockHash: 'block' + height,
      index: 0,
      position: 'log/0',
      raw: {},
      source: 'fixture',
    },
    from,
    to,
    'transfer',
    nativeAsset('eth'),
    amount,
  );

export async function verifyRefresh(db: Store) {
  const project = 'refresh-fixture';
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Refresh',1)",[project]);
  const id = await createRun(db,a,{explorationMode:'manual'},'Refresh point',false,1,project);
  const api = app(db), path = '/api/v1/runs/'+id+'/branches/refresh';
  const post = (body:object) => api.inject({method:'POST',url:path,payload:{node:a.id,...body}});
  const records = [event(a,b,1),event(a,c,2),event(b,d,3)];
  const calls: string[] = [];
  let height = 1;
  const block = async (h:number) => ({height:h,time:h*1000,hash:'block'+h});
  const adapter: import('../apps/server/adapters/base.ts').Adapter = {
    chain:'eth',anchor:()=>block(height),block,historyStreams:['native'],
    async history(n,anchor) {
      calls.push(n.id+'/'+anchor.height);
      return {ids:records.filter(e=>e.from.id===n.id && e.proof.height<=anchor.height+1).map(e=>e.proof.tx),next:null};
    },
    async transaction(hash) { const e = records.find(e=>e.proof.tx===hash)!; return {proof:e.proof,events:[e]}; },
  };
  const adapters = Object.fromEntries(allChains.map(c=>[c,adapter])) as Adapters;
  async function drain() {
    for (let i=0;i<80;i++) if (!(await tick(db,adapters))) return;
    assert.fail('refresh failed to settle');
  }
  try {
    await drain();
    assert.equal((await getRun(db,id))!.events,1);
    height = 3;
    assert.equal((await post({neighbors:true})).json().queued,2);
    assert.equal((await post({neighbors:true})).json().queued,0);
    const retryAt = Date.now() + 90_000;
    const [postponed] = await db.rows(
      "UPDATE jobs SET state='ready',wake=$3,attempt=2 WHERE run=$1 AND node=$2 AND task='index' RETURNING id",
      [id, a.id, retryAt],
    );
    assert.ok(postponed);
    assert.ok(await tick(db, adapters));
    const [backoff] = await db.rows('SELECT wake,attempt FROM jobs WHERE run=$1 AND id=$2', [id, postponed.id]);
    assert.deepEqual([backoff.wake, backoff.attempt], [retryAt, 2]);
    await db.rows('UPDATE jobs SET wake=0 WHERE run=$1 AND id=$2', [id, postponed.id]);
    await drain();
    const updated = (await getRun(db,id))!;
    assert.equal(updated.anchors.eth?.height,3);
    assert.equal(updated.events,3);
    assert.equal(updated.status,'waiting');
    assert.ok(calls.includes(b.id+'/3'));
    assert.ok(!calls.includes(d.id+'/3'));
    assert.equal((await post({minutes:15,neighbors:false})).statusCode,200);
    assert.ok((await api.inject(path+'?node='+encodeURIComponent(a.id))).json().due > Date.now());
    const monitored = (await api.inject('/api/v1/runs/' + id + '/branches?monitoring=1')).json();
    assert.equal(monitored.monitored, 1);
    assert.deepEqual(monitored.items.map((row: {id:string;watchMinutes:number}) => [row.id, row.watchMinutes]), [[a.id, 15]]);
    await db.rows('UPDATE branch_updates SET due=1 WHERE run=$1 AND minutes>0',[id]);
    await api.inject({method:'POST',url:'/api/v1/runs/'+id+'/actions/pause',payload:{}});
    await dispatchWatch(db);
    assert.equal((await getRun(db,id))!.status,'paused');
    await db.rows("UPDATE runs SET status='waiting' WHERE id=$1",[id]);
    height = 4;
    await dispatchWatch(db);
    await drain();
    assert.equal((await getRun(db,id))!.anchors.eth?.height,4);
    assert.ok(!calls.includes(b.id+'/4'));
    assert.equal((await post({minutes:0})).statusCode,200);
    await db.rows('INSERT INTO replay_holds(run,owner,expires) VALUES($1,$2,$3)',[id,'test',Date.now()+60000]);
    assert.equal((await post({})).statusCode,409);
  } finally {
    await api.close();
    await db.rows('DELETE FROM runs WHERE id=$1',[id]);
    await db.rows('DELETE FROM projects WHERE id=$1',[project]);
  }
}

export async function verifyExploration(db: Store) {
  const api = app(db),
    dir = await mkdtemp(join(tmpdir(), 'tracer-grants-')),
    cases: string[] = [];
  try {
    const id = await createRun(db, a, { direction: 'out' });
    cases.push(id);
    const base = '/api/v1/runs/' + id;
    const state = async () => (await getRun(db, id))!;
    const post = async (path: string, payload: object) => {
      const r = await api.inject({ method: 'POST', url: base + path, payload });
      assert.ok(r.statusCode >= 200 && r.statusCode < 300, r.body);
      return r.json();
    };
    const between = async (p: string, q: string) =>
      (await api.inject(base + '/connections?' + new URLSearchParams({ a: p, b: q }))).json();
    const [lease] = await claimJobs(db, 1, capacities(1));
    assert.equal(lease.node, a.id);
    await post('/mode', { mode: 'manual' });
    const records = [event(a, b, 1), event(b, c, 2), event(c, d, 3), event(d, e, 4)];
    const histories: string[] = [];
    const adapter: import('../apps/server/adapters/base.ts').Adapter = {
      chain: 'eth',
      anchor: async () => ({ height: 10, hash: 'pin', time: 10 }),
      block: async () => ({ height: 10, hash: 'pin', time: 10 }),
      async history(n: Vertex, _anchor: unknown, cursor: { page?: number }) {
        histories.push(n.id);
        const ids = records.filter((e) => e.from.id === n.id).map((e) => e.proof.tx);
        return cursor.page ? { ids, next: null } : { ids: [], next: { page: 1 } };
      },
      async transaction(hash: string) {
        const e = records.find((e) => e.proof.tx === hash)!;
        return { proof: e.proof, events: [e] };
      },
    };
    const adapters = Object.fromEntries(allChains.map((chain) => [chain, adapter])) as Adapters;
    async function drain() {
      for (let i = 0; i < 100; i++) if (!(await tick(db, adapters))) return;
      assert.fail('collection did not settle');
    }
    await executeJob(db, adapters, lease, new PendingReads());
    await drain();
    assert.deepEqual(histories, [a.id, a.id]);
    assert.equal((await state()).status, 'waiting');
    assert.equal((await state()).events, 1);
    assert.equal(
      (await db.rows('SELECT active_since FROM runs WHERE id=$1', [id]))[0].active_since,
      null,
    );
    await post('/seeds', { input: d.value, candidate: d.id, depth: 0 });
    const tx = vertex('eth', records[3].proof.tx, 'transaction');
    await post('/seeds', { input: tx.value, candidate: tx.id, depth: 0 });
    assert.equal((await between(a.id, d.id)).found, false);
    assert.equal((await state()).events, 1);
    await post('/actions/pause', {});
    await Promise.all([
      post('/branches/explore', { node: b.id, depth: 1 }),
      post('/branches/explore', { node: b.id, depth: 2 }),
    ]);
    assert.equal((await state()).status, 'paused');
    await post('/mode', { mode: 'auto' });
    await post('/mode', { mode: 'manual' });
    assert.equal((await state()).status, 'paused');
    const branches = (await api.inject(base + '/branches')).json().items;
    assert.equal(branches.find((n: { id: string }) => n.id === b.id).grantedDepth, 2);
    const stale = await api.inject({
      method: 'POST',
      url: base + '/branches/explore',
      payload: { node: b.id, depth: 3, expectedMode: 'auto' },
    });
    assert.equal(stale.statusCode, 409);
    await post('/actions/limits', { options: { maxNodes: 25 } });
    assert.equal((await state()).options.maxNodes, 25);
    assert.equal((await state()).status, 'paused');
    assert.equal(
      (
        await api.inject({
          method: 'POST',
          url: base + '/actions/limits',
          payload: { options: { direction: 'in' } },
        })
      ).statusCode,
      400,
    );
    const capture = join(dir, 'case.sqlite'),
      signal = new AbortController().signal;
    await makeSnapshot(db, id, capture, 'backup', true, {}, signal, () => {});
    const restored = await restoreSnapshot(db, capture, signal);
    cases.push(restored.id);
    const scopes = await db.rows('SELECT node,depth FROM exploration_requests WHERE run=$1', [
      restored.id,
    ]);
    assert.deepEqual(
      scopes.map((r) => [r.node, Number(r.depth)]),
      [[b.id, 2]],
    );
    assert.equal((await getRun(db, restored.id))!.options.explorationMode, 'manual');
    await post('/actions/resume', {});
    await drain();
    assert.equal((await state()).status, 'waiting');
    assert.equal((await state()).events, 3);
    const trail = await between(a.id, d.id);
    assert.deepEqual(
      trail.steps.map((s: { event: string }) => s.event),
      records.slice(0, 3).map((e) => e.id),
    );
    assert.ok(!histories.includes(d.id));
    await post('/mode', { mode: 'auto' });
    await drain();
    assert.equal((await state()).status, 'complete');
    assert.ok(histories.includes(d.id));
    assert.ok((await between(a.id, tx.id)).found);
    for (const mode of ['full', 'compact']) {
      const picture = (await api.inject(base + '/graph?mode=' + mode)).json<Graph>();
      assert.equal(picture.nodes.find((n) => n.id === tx.id)?.seed, true);
      assert.ok(
        picture.edges.some(
          (link) =>
            link.from === tx.id &&
            link.to === d.id &&
            link.count === 0 &&
            link.eventId === records[3].id,
        ),
      );
      const values = (
        await api.inject(
          base + '/graph?mode=' + mode + '&structureRevision=' + picture.structureRevision,
        )
      ).json<GraphCounts>();
      assert.equal(values.totalEvents, 4);
      assert.equal(
        values.counts.reduce((sum, row) => sum + row[3], 0),
        4,
      );
    }
    const manifest = (await api.inject(base + '/seeds')).json<Vertex[]>();
    assert.deepEqual(new Set(manifest.map((n) => n.id)), new Set([a.id, d.id, tx.id]));
    assert.equal((await state()).events, 4);
    await simulate(db, { threads: 1, untilIdle: true });
    assert.ok((await suggestions(db, id)).items.some((s) => s.reason === 'meeting'));
    const saved = event(a, b, 1);
    const existing = await createRun(
      db,
      a,
      { explorationMode: 'manual' },
      'Recorded transfer',
      false,
      0,
    );
    cases.push(existing);
    await insertNode(db, existing, b, 1, a.id, saved.id);
    await insertEvent(db, existing, saved);
    const promoted = await api.inject({
      method: 'POST',
      url: '/api/v1/runs/' + existing + '/seeds',
      payload: { input: b.value, candidate: b.id, depth: 0 },
    });
    assert.equal(promoted.statusCode, 200);
    await simulate(db, { threads: 1, untilIdle: true });
    const [meeting] = (await suggestions(db, existing)).items;
    assert.deepEqual(await listSimulations(db, existing), []);
    assert.equal(meeting.reason, 'meeting');
    assert.deepEqual(meeting.proofs, [saved.id]);
    const fork = await post('/fork', { options: { direction: 'in', explorationMode: 'manual' } });
    cases.push(fork.id);
    assert.equal(fork.root.id, a.id);
    assert.equal(fork.events, 0);
    assert.equal(fork.options.direction, 'in');
    assert.equal((await state()).options.direction, 'out');
    assert.equal((await state()).events, 4);
    const [grant] = await db.rows(
      'SELECT depth FROM exploration_requests WHERE run=$1 AND node=$2',
      [fork.id, a.id],
    );
    assert.equal(grant.depth, 1);
    const [job] = await claimJobs(db, 1, capacities(1));
    assert.equal(job.run, fork.id);
    const changed = await api.inject({
      method: 'POST',
      url: '/api/v1/runs/' + fork.id + '/actions/limits',
      payload: { options: { maxSeconds: 0 } },
    });
    assert.equal(changed.json().status, 'limited');
    const [released] = await db.rows('SELECT state,token,cursor FROM jobs WHERE run=$1 AND id=$2', [
      fork.id,
      job.id,
    ]);
    assert.equal(released.state, 'ready');
    assert.equal(released.token, null);
    assert.deepEqual(JSON.parse(released.cursor), {});
  } finally {
    await api.close();
    for (const id of cases) await db.rows('DELETE FROM runs WHERE id=$1', [id]);
    await rm(dir, { recursive: true, force: true });
  }
}

export async function verifyPriorities(db: Store) {
  const id = await createRun(db, a);
  try {
    await db.atomic(async (q) => {
      await q.rows('DELETE FROM jobs WHERE run=$1', [id]);
      for (const [i, n] of [z, b, c, d, e].entries()) {
        await insertNode(q, id, n, 1, a.id);
        await queue(q, id, n.id, 'history', 1);
        await q.rows('UPDATE jobs SET turn=$3 WHERE run=$1 AND node=$2', [id, n.id, i]);
      }
      for (let i = 0; i < 10; i++) await rankNeighbor(q, id, b.id, event(a, b, i + 1, '15'));
      await rankNeighbor(q, id, c.id, event(a, c, 20, '100'));
      const other = event(a, d, 21, '99999999999999999999999');
      other.asset = { ...other.asset!, id: 'eth:token' };
      await rankNeighbor(q, id, d.id, other);
      await rankNeighbor(q, id, e.id, event(a, e, 22, '1'));
    });
    const jobs = await claimJobs(db, 5, capacities(5));
    assert.deepEqual(
      jobs.map((j) => j.node),
      [c.id, d.id, b.id, z.id, e.id],
    );
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

export async function verifyReceiptExpansion(db: Store) {
  const records = [event(z, b, 1), event(z, c, 2), event(b, c, 3), event(b, d, 4), event(c, e, 5)];
  const tx = vertex('eth', records[2].proof.tx, 'transaction');
  const id = await createRun(db, z, { explorationMode: 'manual', direction: 'out' });
  const api = app(db),
    histories: string[] = [],
    receipts: string[] = [];
  const adapter: import('../apps/server/adapters/base.ts').Adapter = {
    chain: 'eth',
    anchor: async () => ({ height: 10, hash: 'pin', time: 10 }),
    block: async () => ({ height: 10, hash: 'pin', time: 10 }),
    async history(n) {
      histories.push(n.id);
      return { ids: records.filter((r) => r.from.id === n.id).map((r) => r.proof.tx), next: null };
    },
    async transaction(hash) {
      receipts.push(hash);
      const e = records.find((r) => r.proof.tx === hash)!;
      return { proof: e.proof, events: [e] };
    },
  };
  const adapters = Object.fromEntries(allChains.map((chain) => [chain, adapter])) as Adapters;
  const drain = async () => {
    for (let i = 0; i < 80; i++) if (!(await tick(db, adapters))) return;
    assert.fail('collector did not settle');
  };
  const post = async (path: string, payload: object) => {
    const r = await api.inject({ method: 'POST', url: '/api/v1/runs/' + id + path, payload });
    assert.ok(r.statusCode >= 200 && r.statusCode < 300, r.body);
  };
  try {
    await drain();
    await post('/seeds', { input: tx.value, candidate: tx.id, depth: 1 });
    await drain();
    assert.deepEqual(histories, [z.id]);
    assert.equal((await getRun(db, id))?.status, 'waiting');
    const foreignFrom = vertex('bsc', b.value),
      foreignTo = vertex('bsc', c.value);
    const foreign = relation(
      { ...records[2].proof, chain: 'bsc' },
      foreignFrom,
      foreignTo,
      'transfer',
      nativeAsset('bsc'),
      '1',
    );
    await insertNode(db, id, foreignFrom, 0);
    await insertNode(db, id, foreignTo, 1, foreignFrom.id, foreign.id);
    await insertEvent(db, id, foreign);
    await post('/branches/explore', { node: tx.id, depth: 2 });
    await drain();
    assert.deepEqual(
      new Set(histories),
      new Set([z.id, b.id, c.id]),
      'expand already known receipt participants',
    );
    assert.equal(receipts.filter((x) => x === tx.value).length, 1);
    assert.equal((await getRun(db, id))?.events, 6);
  } finally {
    await api.close();
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

export async function verifyBusyWallet(db: Store) {
  const id = await createRun(db, a);
  try {
    const funding = event(a, b, 1, '10000000000000000000000000000000000');
    const payouts = [event(b, c, 2, '10000'), event(b, d, 3, '10001')];
    const noise = Array.from({ length: 34 }, (_, i) => event(a, b, i + 4, '1'));
    await db.atomic(async (q) => {
      for (const n of [b, c, d]) await insertNode(q, id, n, 1, a.id);
      const latePayment = event(a, b, 100, '9' + funding.amount);
      for (const e of [funding, ...payouts, ...noise, latePayment]) {
        await insertEvent(q, id, e);
      }
    });
    const split = (await suggestions(db, id)).items.find((s) => s.reason === 'split');
    assert.equal(
      split?.seed.id,
      funding.id,
      'later low-value activity must not hide the earlier funding',
    );
    assert.ok(payouts.every((p) => split.proofs.includes(p.id)));
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

export async function verifyAutomatic(db: Store) {
  const id = await createRun(db, a);
  try {
    const rows = [event(a, b, 2, '100'), event(b, c, 3, '15'), event(b, d, 4, '40')];
    await db.atomic(async (q) => {
      for (const n of [b, c, d]) await insertNode(q, id, n, 1, a.id);
      for (const e of rows) {
        await insertEvent(q, id, e);
        await q.rows('INSERT INTO receipts(run,chain,tx,data) VALUES($1,$2,$3,$4)', [
          id,
          'eth',
          e.proof.tx,
          JSON.stringify({ proof: e.proof, events: [e] }),
        ]);
      }
    });
    await simulate(db, { threads: 1, untilIdle: true });
    const before = await db.rows('SELECT used,scenario_used FROM storage_cases WHERE run=$1', [id]);
    const [first, repeated] = await Promise.all([suggestions(db, id), suggestions(db, id)]);
    assert.deepEqual(first, repeated);
    const split = first.items.find((s) => s.reason === 'split')!;
    assert.equal(split.seed.id, rows[0].id);
    assert.deepEqual(await listSimulations(db, id), []);
    assert.deepEqual(
      await db.rows('SELECT used,scenario_used FROM storage_cases WHERE run=$1', [id]),
      before,
    );
    const s = await start(db, id, { seed: split.seed.id, direction: split.direction });
    assert.deepEqual(s.research?.budget, { hops: 0, receipts: 0, seconds: 0 });
    assert.equal((await getRun(db, id))!.status, 'running');
    await simulate(db, { threads: 1, untilIdle: true });
    assert.equal((await listSimulations(db, id))[0].status, 'complete');
    assert.equal((await archived(db, s.version, s.seed)).amount, '100');
    assert.equal((await listSimulations(db, id)).length, 1);
    await db.atomic(async (q) => {
      const unrelated = event(z, e, 10);
      await insertNode(q, id, z, 2);
      await insertNode(q, id, e, 2);
      await insertEvent(q, id, unrelated);
    });
    await simulate(db, { threads: 1, untilIdle: true });
    assert.equal((await listSimulations(db, id)).length, 1);
    const additional = event(z, b, 1, '33');
    await db.atomic(async (q) => {
      await insertEvent(q, id, additional);
    });
    await simulate(db, { threads: 1, untilIdle: true });
    const updated = await suggestions(db, id);
    const merge = updated.items.find((s) => s.reason === 'merge');
    assert.equal(merge?.direction, 'backward');
    assert.ok(merge.proofs.includes(additional.id));
    assert.equal((await listSimulations(db, id)).length, 1);
    assert.equal(s.coverage.events, 3);
    await assert.rejects(archived(db, s.version, additional.id));
  } finally {
    await db.rows('DELETE FROM runs WHERE id=$1', [id]);
  }
}

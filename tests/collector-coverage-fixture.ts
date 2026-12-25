import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../apps/server/app.ts';
import { SourceError, type Adapter } from '../apps/server/adapters/base.ts';
import type { Store } from '../apps/server/db.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import { control, createRun } from '../apps/server/store.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { allChains, nativeAsset, relation, vertex } from '../packages/core/model.ts';

export async function verifyIncremental(db: Store) {
  const project = randomUUID();
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Coverage',1)", [project]);
  const root = vertex('eth', '0x' + '1'.repeat(40));
  const peer = vertex('eth', '0x' + '2'.repeat(40));
  const nextPeer = vertex('eth', '0x' + '3'.repeat(40));
  const ids = await Promise.all(
    ['incremental', 'full'].map((name) =>
      createRun(db, root, { explorationMode: 'manual' }, name, false, 1, project),
    ),
  );
  const api = app(db);
  const post = (id: string, body: object) =>
    api.inject({
      method: 'POST',
      url: '/api/v1/runs/' + id + '/branches/refresh',
      payload: { node: root.id, ...body },
    });
  const head = async (id: string) => {
    const [row] = await db.rows('SELECT head FROM branch_coverage WHERE run=$1 AND node=$2', [
      id,
      root.id,
    ]);
    return row?.head && JSON.parse(row.head).height;
  };
  let height = 1400,
    fork = 0,
    rateLimit = false,
    hole = false;
  const heights = Array.from({ length: 24 }, (_, i) => 50 + 55 * i);
  let history = [...heights],
    pages = 0;
  const floors: (number | undefined)[] = [];
  const pageReads: [number, number][] = [];
  const hash = (h: number) => '0x' + h.toString(16).padStart(64, '0');
  const block = async (h: number) => ({
    height: h,
    time: h * 12_000,
    hash: 'coverage/' + fork + '/' + h,
  });
  const adapter: Adapter = {
    chain: 'eth',
    anchor: () => block(height),
    block,
    historyStreams: ['transfers'],
    async history(n, pin, cursor, _options, _account, since) {
      assert.equal(n.id, root.id);
      pages++;
      floors.push(since?.height);
      const sorted = history
        .filter((h) => h <= pin.height && h >= (since?.height ?? 0))
        .sort((a, b) => b - a);
      const offset = Number(cursor.offset ?? 0);
      pageReads.push([pin.height, offset]);
      return {
        ids: sorted.slice(offset, offset + 2).map(hash),
        next: offset + 2 < sorted.length ? { stream: 'transfers', offset: offset + 2 } : null,
        gaps: hole && offset === 2 ? ['Fixture index gap'] : [],
      };
    },
    async transaction(tx) {
      const h = Number(BigInt(tx));
      if (rateLimit && h === 1410) throw new SourceError('Receipt throttled', 60_000);
      const b = await block(h);
      const proof = {
        chain: 'eth' as const,
        tx,
        time: b.time,
        height: h,
        blockHash: b.hash,
        index: 0,
        position: 'log/0',
        source: 'fixture',
        raw: {},
      };
      return {
        proof,
        events: [
          relation(
            proof,
            root,
            fork && h !== 1460 ? nextPeer : peer,
            'transfer',
            nativeAsset('eth'),
            String(h),
          ),
        ],
      };
    },
  };
  const adapters = Object.fromEntries(allChains.map((c) => [c, adapter])) as Adapters;
  async function drain() {
    for (let i = 0; i < 400; i++) if (!(await tick(db, adapters))) return;
    assert.fail('collector did not settle');
  }
  try {
    await drain();
    assert.deepEqual(await Promise.all(ids.map(head)), [1400, 1400]);
    const [incremental, full] = ids;
    height = 1450;
    history.push(1199, 1410); // One late index entry below the previous head.
    pages = 0;
    floors.length = 0;
    rateLimit = true;
    assert.equal((await post(incremental, {})).statusCode, 202);
    await drain();
    assert.equal(await head(incremental), 1400);
    assert.ok(floors.length && floors.every((f) => f === 1100));
    await control(db, incremental, 'pause');
    assert.equal(await head(incremental), 1400);
    rateLimit = false;
    await db.rows("UPDATE jobs SET wake=0 WHERE run=$1 AND reason='Receipt throttled'", [
      incremental,
    ]);
    await control(db, incremental, 'resume');
    await drain();
    assert.equal(await head(incremental), 1450);
    const deltaPages = pages;
    pages = 0;
    floors.length = 0;
    await post(full, { mode: 'full' });
    await drain();
    const fullPages = pages;
    assert.ok(floors.every((f) => f === undefined));
    assert.ok(deltaPages < fullPages);
    const proofs = (id: string) =>
      db.rows('SELECT id,payload FROM event_records WHERE run=$1 ORDER BY id', [id]);
    assert.deepEqual(await proofs(incremental), await proofs(full));
    assert.equal((await proofs(incremental)).length, 26);
    // Repair the missing page at its original cut. Monitoring never replays unrelated old pages.
    height = 1455;
    hole = true;
    await post(incremental, {});
    await drain();
    assert.equal(await head(incremental), 1450);
    hole = false;
    height++;
    history.push(21);
    floors.length = 0;
    pageReads.length = 0;
    await post(incremental, {});
    await drain();
    assert.deepEqual(pageReads[0], [1455, 2]);
    assert.ok(pageReads.some(([pin, offset]) => pin === 1456 && offset === 0));
    assert.ok(floors.every((f) => f !== undefined && f >= 1150));
    assert.equal(await head(incremental), 1456);
    assert.equal((await proofs(incremental)).length, 26);
    await post(incremental, { mode: 'full' });
    await drain();
    assert.equal((await proofs(incremental)).length, 27);

    for (const n of [root, peer]) {
      await api.inject({ method:'PUT', url:'/api/v1/runs/' + incremental + '/tags',
        payload:{ node:n.id, tag:{ title:'Branch tag', foreground:'#001122', background:'#ddeeff' } } }).then(r => assert.equal(r.statusCode, 200));
      await db.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3)', [
        incremental,
        n.id,
        '#7ba5ff',
      ]);
      assert.equal(
        (await post(incremental, { node: n.id, minutes: 60, neighbors: true })).statusCode,
        200,
      );
    }
    fork = 1;
    height = 1460;
    history = [1458];
    await post(incremental, {});
    await drain();
    const choices = await db.rows(
      'SELECT node,color,minutes FROM branch_pending_choices WHERE run=$1',
      [incremental],
    );
    assert.deepEqual(
      choices.map((c) => [c.node, c.color, c.minutes]),
      [[peer.id, '#7ba5ff', 60]],
    );
    assert.equal(
      (await db.rows('SELECT node FROM highlights WHERE run=$1', [incremental]))[0].node,
      root.id,
    );
    assert.equal(
      (
        await db.rows('SELECT minutes FROM branch_updates WHERE run=$1 AND node=$2', [
          incremental,
          root.id,
        ])
      )[0].minutes,
      60,
    );
    assert.equal(
      (await db.rows('SELECT 1 FROM nodes WHERE run=$1 AND id=$2', [incremental, peer.id])).length,
      0,
    );
    const branches = (
      await api.inject('/api/v1/runs/' + incremental + '/branches?monitoring=1')
    ).json();
    const visibleTags = async () => (await api.inject('/api/v1/runs/' + incremental + '/tags')).json();
    assert.deepEqual((await visibleTags()).map((t:{ node:string }) => t.node), [root.id]);
    assert.equal(branches.monitored, 2);
    assert.equal(branches.items.find((b: { id: string }) => b.id === peer.id).stage, 'rediscovery');
    const directory = await mkdtemp(join(tmpdir(), 'coverage-archive-'));
    try {
      const file = join(directory, 'backup.sqlite'),
        signal = new AbortController().signal;
      const backup = await makeSnapshot(
        db,
        incremental,
        file,
        'backup',
        true,
        {},
        signal,
        () => {},
      );
      assert.equal(backup.counts.branch_pending_choices, 1);
      assert.equal(backup.counts.node_tags, 2);
      const restored = await restoreSnapshot(db, file, signal);
      assert.equal(
        (await db.rows('SELECT color FROM branch_pending_choices WHERE run=$1', [restored.id]))[0]
          .color,
        '#7ba5ff',
      );
      assert.equal((await post(restored.id, { node: peer.id, minutes: 0 })).statusCode, 200);
      assert.equal(
        (await db.rows('SELECT minutes FROM branch_pending_choices WHERE run=$1', [restored.id]))[0]
          .minutes,
        0,
      );
      await db.rows('DELETE FROM runs WHERE project=$1', [restored.project]);
      await db.rows('DELETE FROM projects WHERE id=$1', [restored.project]);
      const share = join(directory, 'transmission.sqlite');
      const manifest = await makeSnapshot(
        db,
        incremental,
        share,
        'transmission',
        false,
        {},
        signal,
        () => {},
      );
      assert.equal(manifest.counts.branch_pending_choices, 0);
      assert.equal(manifest.counts.node_tags, 0);
      const image = new DatabaseSync(share, { readOnly: true });
      try {
        assert.equal(image.prepare('SELECT COUNT(*) AS n FROM branch_coverage').get()?.n, 0);
      } finally {
        image.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    history.push(1460);
    height++;
    await post(incremental, {});
    await drain();
    assert.ok((await visibleTags()).some((t:{ node:string }) => t.node === peer.id));
    assert.equal(
      (await db.rows('SELECT 1 FROM branch_pending_choices WHERE run=$1', [incremental])).length,
      0,
    );
    assert.equal(
      (
        await db.rows('SELECT color FROM highlights WHERE run=$1 AND node=$2', [
          incremental,
          peer.id,
        ])
      )[0].color,
      '#7ba5ff',
    );
    assert.equal(
      (
        await db.rows('SELECT neighbors FROM branch_updates WHERE run=$1 AND node=$2', [
          incremental,
          peer.id,
        ])
      )[0].neighbors,
      1,
    );
    assert.equal((await proofs(full)).length, 26);
    return { deltaPages, fullPages, proofs: 26 };
  } finally {
    await api.close();
    for (const id of ids) await db.rows('DELETE FROM runs WHERE id=$1', [id]);
    await db.rows('DELETE FROM projects WHERE id=$1', [project]);
  }
}

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from '../apps/server/app.ts';
import { createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { storeReceipt } from '../apps/server/project-storage.ts';
import { projectRead } from '../apps/server/project-reads.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { writeAccountSnapshot } from '../apps/server/profile-snapshots.ts';
import { makeSnapshot, restoreSnapshot } from '../apps/server/archives/snapshot.ts';
import { runFromRow } from '../apps/server/case-store.ts';
import { requestDeletion, deletionPage } from '../apps/server/case-deletion.ts';
import { selectionBytes } from '../apps/server/archives/selection.ts';
import { vertex, relation, nativeAsset, type Graph, type Run } from '../packages/core/model.ts';
import type { FlowSnapshot } from '../packages/core/flows.ts';
import { mapGroupId } from '../packages/core/map-view.ts';
import { type Store } from '../apps/server/sql.ts';

export async function verifyDensePostgresMap(db: Store) {
  const project = randomUUID(), hub = vertex('tron', 'dense-hub');
  const wallets = 1200, transfers = 4800;
  const asset = nativeAsset('tron');
  await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Dense map',1)", [project]);
  for (const root of [hub, vertex('eth', 'second-hub')]) {
    const point = await createRun(db, root, { explorationMode: 'manual' }, 'Branch', false, 0, project);
    await db.atomic(async q => {
      if (root.id !== hub.id) await insertNode(q, point, hub, 1, root.id);
      await q.rows(`INSERT INTO nodes(run,project,id,chain,value,type,depth,parent,via)
        SELECT $1,$2,'tron:account:wallet-'||i,'tron','wallet-'||i,'address',1,$3,'e-'||i
        FROM generate_series(1,$4::integer) i`, [point, project, hub.id, wallets]);
      await q.rows(`INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload)
        SELECT $1,'e-'||i,$2,'tron:account:wallet-'||(1+(i-1)%$3::integer),'transfer',$4,'500',i,i,'tx-'||i,'0',$5
        FROM generate_series(1,$6::integer) i`, [point, hub.id, wallets, asset.id, JSON.stringify({asset}), transfers]);
      await q.rows('UPDATE runs SET node_count=node_count+$2,event_count=$3,graph_revision=graph_revision+1 WHERE id=$1',
        [point, wallets, transfers]);
    });
  }
  const api = app({ ...db, snapshot: read => db.snapshot(async q => {
    await q.rows("SET LOCAL statement_timeout='5s'");
    return read(q);
  }) });
  try {
    const res = await api.inject('/api/v1/projects/' + project + '/atlas/flows?mode=auto&topology=1');
    assert.equal(res.statusCode, 200, res.body.slice(0, 400));
    const snapshot = res.json<FlowSnapshot>();
    assert.equal(snapshot.topology?.grouped, true);
    assert.equal(snapshot.topology.totalNodes, wallets + 2);
    assert.equal(snapshot.topology.totalEvents, transfers);
    assert.equal(snapshot.topology.edges.reduce((n, e) => n + e.count, 0), transfers);
    assert.equal(snapshot.pairs.reduce((n, p) => n + p.transactions, 0), transfers);
    assert.equal(snapshot.pairs.flatMap(p => p.volumes).reduce((n, v) => n + BigInt(v.ab) + BigInt(v.ba), 0n),
      BigInt(transfers) * 500n);
  } finally {
    await api.close();
  }
}

export async function verifyProjectMapContinuity(db: Store) {
  const api = app(db);
  const project = randomUUID();
  const atlas = '/api/v1/projects/' + project + '/atlas';
  const root = vertex('tron', 'subject');
  const child = vertex('tron', 'neighbor');
  async function read<T>(path: string) {
    const response = await api.inject(atlas + path);
    assert.equal(response.statusCode, 200, response.body.slice(0, 400));
    return response.json<T>();
  }
  try {
    await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Groups',1)", [project]);
    const first = await createRun(db, root, { explorationMode: 'manual' }, 'First', false, 0, project);
    const transfer = relation({
      chain: 'tron', tx: 'transfer', position: '0', index: 0, height: 1, blockHash: 'first',
      time: 100, source: 'fixture', raw: {},
    }, root, child, 'transfer', nativeAsset('tron'), '500');
    await db.atomic(async q => {
      await insertNode(q, first, child, 1, root.id, transfer.id);
      await insertEvent(q, first, transfer);
      await q.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3)', [first, child.id, '#77d6ff']);
    });
    const compact = '/graph?mode=compact';
    const bucket = (await read<Graph>(compact)).nodes.find(n => n.count)!.id;
    const expanded = compact + '&' + new URLSearchParams({ groups: JSON.stringify({ [bucket]: -1 }) });
    const check = async () => {
      const folded = (await read<Graph>(compact)).nodes.find(n => n.count)!;
      assert.equal(folded.id, bucket);
      assert.equal(mapGroupId(folded), bucket);
      const revealed = (await read<Graph>(expanded)).nodes.find(n => n.id === child.id)!;
      assert.deepEqual(revealed.pointIds, [first]);
      assert.equal(mapGroupId(revealed), bucket);
      const legacy = compact + '&' + new URLSearchParams({ groups: JSON.stringify({ 'group:tron:1:address': -1 }) });
      assert.ok((await read<Graph>(legacy)).nodes.some(n => n.id === child.id));
      const members = await read<{items: {id: string}[]}>('/nodes?group=' + encodeURIComponent(bucket));
      assert.deepEqual(members.items.map(n => n.id), [child.id]);
      const flows = await read<FlowSnapshot>('/flows?mode=compact&topology=1');
      assert.equal(flows.topology?.nodes.find(n => n.count)?.id, bucket);
      assert.deepEqual(new Set([flows.pairs[0].a, flows.pairs[0].b]), new Set([root.id, bucket]));
      assert.equal(flows.pairs[0].transactions, 1);
      const [mark] = await read<{homePoint: string; point: string}[]>('/highlights');
      assert.deepEqual([mark.homePoint, mark.point], [first, first]);
    };
    await check();
    await createRun(db, vertex('eth', 'second'), { explorationMode: 'manual' }, 'Second', false, 0, project);
    await check();
  } finally {
    await api.close();
  }
}

export async function verifyProject(db: Store) {
  const api = app(db),
    project = randomUUID(),
    other = randomUUID();
  const temp = await mkdtemp(join(tmpdir(), 'layered-project-'));
  const signal = new AbortController().signal;
  const a = vertex('tron', 'A'),
    b = vertex('tron', 'B'),
    c = vertex('tron', 'C');
  const proof = {
    chain: 'tron' as const,
    tx: 'abc',
    time: 200,
    height: 2,
    blockHash: 'block2',
    position: '0',
    index: 0,
    source: 'fixture',
    raw: { secret: 'verified proof' },
  };
  const move = relation(proof, a, b, 'transfer', nativeAsset('tron'), '500');
  const prior = relation(
    { ...proof, tx: 'earlier', height: 1, time: 100 },
    c,
    a,
    'transfer',
    nativeAsset('tron'),
    '500',
  );
  const receipt = { proof, events: [move], signals: [] };
  try {
    await db.rows("INSERT INTO projects(id,name,created) VALUES($1,'Case',1),($2,'Other',1)", [
      project,
      other,
    ]);
    const [one, two, foreign] = await Promise.all([
      createRun(db, b, {}, 'Destination', false, 1, project),
      createRun(db, c, {}, 'Origin', false, 1, project),
      createRun(db, c, {}, 'Foreign', false, 1, other),
    ]);
    for (const id of [one, two])
      await db.atomic(async (q) => {
        for (const node of [a, b]) await insertNode(q, id, node, 1, id === one ? b.id : c.id);
        await insertEvent(q, id, move);
        await storeReceipt(q, id, 'tron', 'abc', JSON.stringify(receipt), project);
        await q.rows('INSERT INTO notes(run,node,body) VALUES($1,$2,$3)', [
          id,
          a.id,
          id === one ? 'active-private' : 'secondary-private',
        ]);
        await q.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3)', [
          id,
          a.id,
          id === one ? '#e76f51' : '#ffbb77',
        ]);
      });
    await db.atomic((q) => insertEvent(q, two, prior));
    const read = async (path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', payload?: any) => {
      const res = await api.inject({ url: '/api/v1' + path, method, payload });
      assert.ok(res.statusCode < 300, res.statusCode + ' ' + path + ' ' + res.body.slice(0, 400));
      return res.json();
    };
    const view = '/projects/' + project + '/views/' + [one, two].join(',');
    const atlas = '/projects/' + project + '/atlas';
    const canonical = await read(atlas + '/graph?mode=full');
    assert.equal(canonical.totalNodes, 3);
    assert.equal(canonical.totalEvents, 2);
    assert.deepEqual(new Set(canonical.nodes.find((n:any) => n.id === a.id).pointIds), new Set([one,two]));
    const compact = await read(atlas + '/graph?mode=compact');
    assert.ok(compact.nodes.some((n:any) => n.id === b.id) && compact.nodes.some((n:any) => n.id === c.id));
    const at = (node:string,x:number) => ({ node, position: {x,y:42,z:-3} });
    const positions = atlas + '/positions';
    const moveNodes = (mode:string, revision:number, changes:unknown[]) =>
      api.inject({method:'PUT', url:'/api/v1'+positions, payload:{mode,revision,changes}});
    assert.deepEqual(await read(positions), {revision:0,positions:[]});
    assert.equal((await moveNodes('plan',0,[at(a.id,25),at(c.id,14)])).statusCode,200);
    assert.equal((await moveNodes('orbit',0,[at(a.id,11)])).statusCode,409);
    assert.equal((await moveNodes('plan',1,[at(a.id,99),at('missing',7)])).statusCode,404);
    assert.equal((await moveNodes('orbit',1,[at(b.id,100),at(a.id,17)])).statusCode,200);
    assert.equal((await moveNodes('orbit',2,[{node:b.id,position:null}])).statusCode,200);
    const persisted = await read(positions);
    assert.equal(persisted.revision,3);
    assert.deepEqual(persisted.positions.map((p:any)=>[p.node,p.mode,p.x]), [
      [a.id,'orbit',17],[a.id,'plan',25],[c.id,'plan',14],
    ]);
    const annotations = atlas + '/annotations';
    const annotate = (points:string[], value:string) => api.inject({method:'PUT',url:'/api/v1'+annotations,
      payload:{node:a.id,points,edit:{kind:'note',value}}});
    assert.equal((await annotate([one,two],'shared note')).statusCode,200);
    assert.equal((await annotate([one,foreign],'wrong project')).statusCode,404);
    const layers = await read(annotations+'?node='+encodeURIComponent(a.id));
    assert.deepEqual(layers.map((r:any)=>r.note),['shared note','shared note']);
    assert.equal(new Set(layers.map((r:any)=>r.color)).size,2);
    await annotate([one],'active-private');
    await annotate([two],'secondary-private');
    const tagPath = '/runs/' + one + '/tags';
    const tag = { title: ' Épargne_50% ', foreground: '#FFFFFF', background: '#682969' };
    const rootBefore = await read('/runs/' + one);
    const saved = await read(tagPath, 'PUT', { node: a.id, tag });
    assert.deepEqual(saved.tag, { ...tag, title: 'Épargne_50%', foreground: '#ffffff', point: one, node: a.id });
    assert.equal((await read(tagPath, 'PUT', { node: a.id, tag })).marksRevision, saved.marksRevision);
    assert.equal((await read('/runs/' + one)).graphRevision, rootBefore.graphRevision);
    for (const invalid of [{ ...tag, title:' ' }, { ...tag, title:'a\nb' },
      { ...tag, title:'x'.repeat(65) }, { ...tag, background:'transparent' }]) {
      assert.equal((await api.inject({ method:'PUT', url:'/api/v1' + tagPath, payload:{ node:a.id, tag:invalid } })).statusCode, 400);
    }
    assert.equal((await api.inject({ method:'PUT', url:'/api/v1' + tagPath, payload:{ node:c.id, tag } })).statusCode, 404);
    const tagTwo = { title:'Transit Beta', foreground:'#ffeedd', background:'#335577' };
    await read('/runs/' + two + '/tags', 'PUT', { node:a.id, tag:tagTwo });
    assert.deepEqual((await read(view + '/tags')).map((t:any) => t.title), ['Épargne_50%', 'Transit Beta']);
    const reverse = '/projects/' + project + '/views/' + [two, one].join(',');
    assert.equal((await read(reverse + '/tags'))[0].point, two);
    assert.deepEqual((await read(view + '/nodes?search=' + encodeURIComponent('EPARGNE_50%'))).items.map((n:any) => n.id), [a.id]);
    assert.equal((await read(view + '/nodes?search=EPARGNEx50')).total, 0);
    assert.equal((await read('/runs/' + one + '/nodes?search=Transit')).total, 0);
    assert.equal((await read('/runs/' + foreign + '/tags')).length, 0);
    await read(tagPath, 'PUT', { node:b.id, tag:tagTwo });
    assert.equal((await read('/runs/' + one + '/highlights')).length, 1);
    await read(tagPath + '?node=' + encodeURIComponent(b.id), 'DELETE');
    assert.equal((await read(tagPath)).length, 1);
    const graph = await read(view + '/graph?mode=full');
    assert.equal(graph.totalNodes, 3);
    assert.equal(graph.totalEvents, 2);
    assert.deepEqual(
      new Set(graph.nodes.find((n: any) => n.id === a.id).pointIds),
      new Set([one, two]),
    );
    assert.equal((await read('/runs/' + one + '/graph?mode=full')).totalEvents, 1);
    const shared = await read(view + '/evidence?event=' + encodeURIComponent(move.id));
    assert.equal(shared.proof.raw.secret, 'verified proof');
    assert.deepEqual(new Set(shared.pointIds), new Set([one, two]));
    assert.deepEqual(
      (await read(view + '/evidence?event=' + encodeURIComponent(prior.id))).pointIds,
      [two],
    );
    assert.deepEqual(
      (await read(view + '/receipt?chain=tron&tx=abc')).receipt,
      JSON.parse(JSON.stringify(receipt)),
    );
    assert.equal((await read(view + '/events')).total, 2);
    assert.equal((await read(view + '/flows?mode=full')).pairs.length, 2);
    assert.equal(
      (await api.inject('/api/v1/projects/' + project + '/views/' + one + ',' + foreign + '/graph'))
        .statusCode,
      404,
    );
    assert.equal(
      (await db.rows('SELECT id FROM project_documents WHERE project=$1', [project])).length,
      3,
    );
    const entries = await db.rows('SELECT * FROM runs WHERE id IN ($1,$2)', [one, two]);
    let calls = 0;
    const fetch = async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { ids: ['abc'] };
    };
    await Promise.all(
      entries.map((r) => projectRead(db, runFromRow(r as any), 'complete', fetch, () => true)),
    );
    assert.equal(calls, 1);
    for (const row of entries)
      await projectRead(db, runFromRow(row as any), 'gap', fetch, () => false);
    assert.equal(calls, 3);
    const sim = await read('/runs/' + one + '/simulations', 'POST', {
      seed: move.id,
      direction: 'backward',
      points: [one, two],
      principal: '500',
    });
    const frozen = await db.rows('SELECT id FROM sim_events WHERE version=$1', [sim.version]);
    assert.ok(frozen.some((e) => e.id === prior.id));
    const excluded = await read('/runs/' + one + '/exports/selection?points=' + one);
    assert.deepEqual(excluded[0].missing, [two]);
    const tabular = await read(
      '/runs/' + one + '/export/json?points=' + one + ',' + two + '&notes=1',
    );
    assert.deepEqual(tabular.positions, persisted.positions);
    const oneLayer = await read('/runs/'+one+'/export/json?points='+one);
    assert.deepEqual(oneLayer.positions.map((p:any)=>p.node),[a.id,a.id]);
    assert.equal(tabular.events.length, 2);
    assert.equal(tabular.layers.flatMap((l: any) => l.notes).length, 2);
    assert.deepEqual(tabular.layers.map((l:any) => l.tags[0].title), ['Épargne_50%', 'Transit Beta']);
    const publicJson = await read('/runs/' + one + '/export/json?points=' + one + ',' + two);
    assert.ok(!JSON.stringify(publicJson).includes('Épargne_50%'));
    assert.ok(!JSON.stringify(publicJson).includes('Transit Beta'));
    assert.ok(!JSON.stringify(await read('/runs/' + one + '/export/json')).includes('Épargne_50%'));
    assert.equal((await read('/runs/' + one + '/export/json?notes=1')).tags[0].title, 'Épargne_50%');
    const selected = await makeSnapshot(
      db,
      one,
      join(temp, 'share.sqlite'),
      'transmission',
      false,
      {
        selected: c.id,
        detail: { pin: a.id, near: c.id },
        scenario: { sim: sim.id },
        cameras: { plan: { pivotId: c.id } },
      },
      signal,
      () => {},
      undefined,
      [one],
    );
    assert.deepEqual(selected.view, { detail: { pin: a.id }, cameras: {} });
    assert.equal(selected.counts.project_positions, 2);
    assert.equal(selected.counts.simulations, 0);
    assert.equal(selected.counts.notes, 0);
    assert.equal(selected.counts.node_tags, 0);
    const snapshot = join(temp, 'backup.sqlite');
    const all = await makeSnapshot(
      db,
      one,
      snapshot,
      'backup',
      true,
      {},
      signal,
      () => {},
      undefined,
      [one, two],
    );
    assert.equal(all.counts.simulations, 1);
    assert.equal(all.unique?.events, 2);
    const restored = await restoreSnapshot(db, snapshot, signal);
    assert.notEqual(restored.project, project);
    assert.deepEqual((await read('/projects/'+restored.project+'/atlas/positions')).positions,persisted.positions);
    assert.equal(all.counts.node_tags, 2);
    assert.ok((await read('/projects/'+restored.project+'/atlas/tags')).some((t:any)=>t.point===restored.folder && t.title===saved.tag.title));
    const restoredProject = await read('/projects/' + restored.project);
    assert.equal(restoredProject.points.length, 2);
    assert.ok(restoredProject.points.every((p: Run) => p.status === 'paused'));
    assert.equal(
      (await read('/projects/'+restored.project+'/exports/selection?folders='+restored.folder)).scenarios,
      1,
    );
    const profilePath = atlas + '/profile?node=' + encodeURIComponent(a.id);
    if (db.dialect === 'pg') {
      // Reproduce eight simultaneous map reads. A new inspector and its membership check still have a connection.
      let release!: () => void, ready!: () => void, occupants = 0;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const full = new Promise<void>(resolve => { ready = resolve; });
      const maps = Array.from({length: 8}, () => db.snapshot(async () => {
        if (++occupants === 8) ready();
        await gate;
      }));
      await full;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Inspector waited for a map connection')), 5000);
        });
        const loaded = await Promise.race([read(profilePath), timeout]);
        assert.equal(loaded.count, 2);
      } finally {
        clearTimeout(timer);
        release();
        await Promise.all(maps);
      }
    }
    const profile = await read(profilePath);
    assert.equal(profile.count, 2);
    assert.equal(profile.note, '');
    assert.deepEqual(profile.directions, { in: 1, out: 1, self: 0, context: 0 });
    assert.deepEqual([profile.volumes[0].in, profile.volumes[0].out], ['500', '500']);
    const peers = await read(atlas + '/peers?node=' + encodeURIComponent(a.id));
    assert.deepEqual(peers.items.map((row: any) => row.node.id), [b.id, c.id]);
    const activity = await read(atlas + '/events?node=' + encodeURIComponent(a.id));
    assert.deepEqual(activity.items.map((row: any) => row.id), [move.id, prior.id]);
    // Both points have observed A. Always use the newest complete holdings observation once.
    for (const [index, owner] of [one, two].entries()) {
      const observation = new AccountReading();
      observation.snapshot.observedAt = 100 + index;
      observation.assets.set('native', { ...nativeAsset('tron'), category: 'native', standard: 'TRX',
        source: 'fixture', amount: String(30 + index) });
      await db.atomic(q => writeAccountSnapshot(q, owner, a.id, 'assets', observation));
    }
    const assets = await read(profilePath + '&part=assets');
    assert.equal(assets.total, 1);
    assert.equal(assets.items[0].amount, '31');
    await Promise.all([0, 1].map(() => read(atlas + '/profile', 'POST', { node: a.id, part: 'assets', refresh: true })));
    const queued = await db.rows("SELECT run,state FROM profile_requests WHERE run IN ($1,$2) AND node=$3 AND part='assets'", [one,two,a.id]);
    assert.deepEqual(queued.map(job => [job.run, job.state]), [[two, 'queued']]);

    // C was discovered exclusively by point two. Point one's private layer can still annotate it.
    const crossTag = { ...tagTwo, title: 'Cross-point lead' };
    for (const edit of [{ kind: 'note', value: 'Follow this lead' }, { kind: 'mark', value: '#7ba5ff' }, { kind: 'tag', value: crossTag }])
      await read(annotations, 'PUT', { node: c.id, points: [one], edit });
    const crossLayers = await read(annotations + '?node=' + encodeURIComponent(c.id));
    assert.deepEqual(crossLayers.find((l: any) => l.point === one),
      { point: one, observed: false, note: 'Follow this lead', color: '#7ba5ff', tag: crossTag });
    assert.equal(crossLayers.find((l: any) => l.point === two).observed, true);
    assert.ok((await read(atlas + '/tags')).some((t: any) => t.node === c.id && t.point === one));
    assert.ok((await read(atlas + '/highlights')).some((h: any) => h.id === c.id && h.color === '#7ba5ff'));
    assert.deepEqual((await read(atlas + '/nodes?search=Cross-point')).items.map((n:any) => n.id), [c.id]);
    assert.equal((await read(atlas + '/profile?node=' + encodeURIComponent(c.id))).count, 1);
    const partial = await read('/runs/' + one + '/export/json?points=' + one + '&notes=1');
    assert.ok(!JSON.stringify(partial).includes(crossTag.title));
    assert.ok(!JSON.stringify(partial).includes('Follow this lead'));
    const partialBackup = await makeSnapshot(db, one, join(temp,'partial.sqlite'), 'backup', true, {}, signal, () => {}, undefined, [one]);
    assert.equal(partialBackup.counts.node_tags, 1);
    assert.equal(partialBackup.counts.highlights, 1);
    const sharedBackup = join(temp, 'with-annotations.sqlite');
    await makeSnapshot(db, one, sharedBackup, 'backup', true, {}, signal, () => {}, undefined, [one,two]);
    const recovered = await restoreSnapshot(db, sharedBackup, signal);
    const recoveredLayers = await read('/projects/' + recovered.project + '/atlas/annotations?node=' + encodeURIComponent(c.id));
    assert.ok(recoveredLayers.some((l:any) => !l.observed && l.tag?.title === crossTag.title && l.color === '#7ba5ff'));
    // A cap applies to combined memberships and canonical evidence, atomically.
    const projectUsage = async () =>
      Number((await db.rows('SELECT used FROM storage_cases WHERE run=$1', [project]))[0].used);
    const used = await projectUsage();
    assert.ok(used > 0);
    await db.rows('UPDATE storage_cases SET cap=used WHERE run=$1', [project]);
    await assert.rejects(
      db.atomic((q) => insertNode(q, one, vertex('tron', 'over-capacity'), 2)),
      { statusCode: 507 },
    );
    assert.equal(await projectUsage(), used);
    await db.rows('UPDATE storage_cases SET cap=NULL WHERE run=$1', [project]);
    assert.ok((await selectionBytes(db, [one])) < (await selectionBytes(db, [one, two])));
    async function remove(id: string) {
      await requestDeletion(db, id);
      for (let i = 0; i < 100; i++) {
        if (!(await db.rows('SELECT 1 FROM runs WHERE id=$1', [id])).length) return;
        await deletionPage(db, id, async () => {});
      }
      assert.fail('Deletion did not finish.');
    }
    await remove(one);
    assert.ok((await projectUsage()) < used);
    const [sum] = await db.rows(
      'SELECT SUM(bytes) AS bytes FROM storage_units WHERE run IN ($1,$2)',
      [project, two],
    );
    assert.equal(await projectUsage(), Number(sum.bytes));
    assert.equal(
      (await read('/runs/' + two + '/evidence?event=' + encodeURIComponent(move.id))).proof.raw
        .secret,
      'verified proof',
    );
    const [mark] = await db.rows('SELECT color FROM highlights WHERE run=$1 AND node=$2', [
      two,
      a.id,
    ]);
    assert.equal(mark.color, '#ffbb77');
    await remove(two);
    assert.equal(await projectUsage(), 0);
    assert.equal(
      (await db.rows('SELECT id FROM project_documents WHERE project=$1', [project])).length,
      0,
    );
  } finally {
    await api.close();
    await rm(temp, { recursive: true, force: true });
  }
}

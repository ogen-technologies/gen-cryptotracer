import assert from 'node:assert/strict';
import { app } from '../apps/server/app.ts';
import { createAtlas } from '../apps/server/atlas-storage.ts';
import { deletionPage, requestDeletion } from '../apps/server/case-deletion.ts';
import { createFolder } from '../apps/server/project-folders.ts';
import type { Conn, Row, Store } from '../apps/server/sql.ts';
import type { FlowMap } from '../packages/core/flows.ts';
import { nativeAsset, relation, vertex } from '../packages/core/model.ts';

export async function denseProject(db: Store) {
  const project = 'dense-project';
  const addresses = Array.from({ length: 10000 }, (_, i) => vertex('tron', 'wallet-' + i));
  const { atlas, folders } = await db.atomic(async (q) => {
    await q.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,1)', [project, 'Densité']);
    const atlas = await createAtlas(q, project);
    const folders = [await createFolder(q, project, 'A'), await createFolder(q, project, 'B')];
    return { atlas, folders };
  });
  // Match collector publication batches so PostgreSQL can reclaim old quota-row versions.
  for (let i = 0; i < addresses.length; i += 100) {
    const args: unknown[] = [atlas, project];
    const values = addresses
      .slice(i, i + 100)
      .map(
        (n) => '($1,$2,$' + args.push(n.id) + ',$' + args.push(n.value) + ",'tron','address',1)",
      );
    await db.rows(
      'INSERT INTO nodes(run,project,id,value,chain,type,depth) VALUES ' + values.join(','),
      args,
    );
  }
  for (let i = 0; i < 25000; i += 100) {
    const args: unknown[] = [atlas];
    const values = Array.from({ length: 100 }, (_, j) => {
      const k = i + j;
      const e = relation(
        {
          chain: 'tron',
          height: k,
          blockHash: 'block' + k,
          time: 1000 + k,
          index: 0,
          position: '0',
          tx: 'tx' + k,
          source: 'fixture',
          raw: {},
        },
        addresses[k % addresses.length],
        addresses[(k + 1) % addresses.length],
        'transfer',
        nativeAsset('tron'),
        '1',
      );
      return (
        '($1,' +
        [
          e.id,
          e.from.id,
          e.to.id,
          e.kind,
          e.asset!.id,
          e.amount,
          e.proof.time,
          e.proof.height,
          e.proof.tx,
          '0',
          JSON.stringify(e),
        ]
          .map((v) => '$' + args.push(v))
          .join(',') +
        ')'
      );
    });
    await db.rows(
      'INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES ' +
        values.join(','),
      args,
    );
  }
  await db.rows(
    'UPDATE runs SET node_count=10000,event_count=25000,graph_revision=1,structure_revision=1 WHERE id=$1',
    [atlas],
  );
  return { project, atlas, folders };
}

export async function verifyDenseFolderDeletion(db: Store) {
  const { project, atlas, folders } = await denseProject(db);
  // Include SQLite's foreign-key checks, which are implicit in the DELETE statement.
  if (db.dialect === 'sqlite') {
    const plan = await db.rows('EXPLAIN QUERY PLAN DELETE FROM runs WHERE id=$1', [folders[0]]);
    assert.deepEqual(plan.filter((step) => step.detail.startsWith('SCAN ')), []);
  }
  const statements: string[] = [];
  const observed: Store = {
    ...db,
    atomic: (fn) =>
      db.atomic((q) => {
        const traced: Conn = {
          rows: <T extends Row>(sql: string, args?: unknown[]) => {
            statements.push(sql);
            return q.rows<T>(sql, args);
          },
        };
        return fn(traced);
      }),
  };
  for (const id of folders) {
    await requestDeletion(observed, id);
    while ((await db.rows('SELECT 1 FROM case_deletions WHERE run=$1', [id])).length)
      await deletionPage(observed, id, async () => {});
  }
  assert.deepEqual(
    statements.filter((s) =>
      /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:nodes|events|receipts|project_documents|project_entities)\b/i.test(
        s,
      ),
    ),
    [],
  );
  const [r] = await db.rows(
    'SELECT node_count,event_count,graph_revision FROM runs WHERE id=$1',
    [atlas],
  );
  assert.deepEqual([r.node_count, r.event_count, r.graph_revision], [10000, 25000, 1]);
  const api = app({ ...db, snapshot: read => db.snapshot(async q => {
    if (db.dialect === 'pg') await q.rows("SET LOCAL statement_timeout='10s'");
    return read(q);
  }) });
  try {
    const params = new URLSearchParams({ mode: 'compact', groups: JSON.stringify({ 'group:tron:1:address': 80 }) });
    const res = await api.inject('/api/v1/projects/' + project + '/atlas/flows?' + params);
    assert.equal(res.statusCode, 200, res.body.slice(0, 300));
    const { pairs } = res.json<FlowMap>();
    assert.equal(pairs.reduce((sum, p) => sum + p.events, 0), 25000);
    assert.equal(pairs.flatMap(p => p.volumes).reduce((sum, v) => sum + BigInt(v.ab) + BigInt(v.ba), 0n), 25000n);
  } finally {
    await api.close();
  }
}

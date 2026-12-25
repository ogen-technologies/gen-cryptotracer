import { mkdtemp, rm, stat } from 'node:fs/promises';
import { openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import sqliteInit from '@sqlite.org/sqlite-wasm';
import { database } from '../apps/server/db.ts';
import { createRun } from '../apps/server/store.ts';
import { caseReads } from '../apps/server/case-reads.ts';
import { compactPairs } from '../apps/server/atlas-facts.ts';
import { makeSnapshot } from '../apps/server/archives/snapshot.ts';
import { packageSnapshot } from '../apps/server/archives/container.ts';
import { openImage } from '../apps/web/src/portable/database.ts';
import { vertex, relation, nativeAsset } from '../packages/core/model.ts';
const args = process.argv.slice(2).map(Number),
  sizes = args.length ? args : [100000, 1000000],
  signal = new AbortController().signal;
for (const size of sizes) {
  if (!Number.isSafeInteger(size) || size <= 0) throw Error('Nombre de relations invalide.');
  const dir = await mkdtemp(join(process.env.ATLAS_BENCH_TMP || tmpdir(), 'atlas-bench-')),
    file = join(dir, 'live.sqlite');
  let db = await database('', file);
  try {
    const root = vertex('tron', 'racine'),
      id = await createRun(db, root, {});
    await db.close();
    const sql = new DatabaseSync(file);
    sql.exec('PRAGMA journal_mode=DELETE;PRAGMA synchronous=OFF;BEGIN');
    const n = sql.prepare(
      "INSERT INTO nodes(run,id,chain,value,type,depth,parent,via) VALUES(?,?,'tron',?,'address',1,?,?)",
    );
    const event = sql.prepare(
      "INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload) VALUES(?,?,?,?,'transfer',?,'1000',?,?,?,'contract/0',?)",
    );
    const count = Math.min(size, 2048),
      points = Array.from({ length: count }, (_, i) =>
        vertex('tron', 'adresse-' + String(i).padStart(4, '0')),
      ),
      asset = nativeAsset('tron');
    for (let i = 0; i < size; i++) {
      const w = points[i % count],
        tx = 'tx' + String(i).padStart(8, '0'),
        e = relation(
          {
            chain: 'tron',
            tx,
            position: 'contract/0',
            height: i,
            blockHash: 'h' + i,
            time: i,
            index: 0,
            source: 'jeu synthétique',
            raw: {},
          },
          root,
          w,
          'transfer',
          asset,
          '1000',
        );
      if (i < count) n.run(id, w.id, w.value, root.id, e.id);
      event.run(id, e.id, root.id, w.id, asset.id, i, i, tx, JSON.stringify(e));
    }
    sql
      .prepare(
        "UPDATE runs SET event_count=?,node_count=?,graph_revision=?,status='paused' WHERE id=?",
      )
      .run(size, count + 1, size + count, id);
    sql.exec('COMMIT;ANALYZE');
    sql.close();
    db = await database('', file);
    let mark = performance.now();
    while (await db.atomic((q) => compactPairs(q, 'sqlite', id, 512))) {}
    console.log(JSON.stringify({ size, phase: 'index', ms: Math.round(performance.now() - mark) }));
    async function measure(routes: ReturnType<typeof caseReads>, mode: string) {
      const req = { params: { id }, query: { mode: 'compact' } },
        sample = async () => {
          const t = performance.now();
          const [g, f] = await Promise.all([
            routes.get('/graph')!(req),
            routes.get('/flows')!(req),
          ]);
          if (
            g.totalEvents !== size ||
            f.pairs.reduce((n: number, p: any) => n + p.transactions, 0) !== size
          )
            throw Error('Résultats incohérents.');
          return performance.now() - t;
        };
      const cold = await sample(),
        times = [];
      for (let i = 0; i < 30; i++) times.push(await sample());
      times.sort((a, b) => a - b);
      const latencies: Record<string, number> = {};
      const read = async (route: string, query: Record<string, string>) => {
        const start = performance.now(),
          value = await routes.get(route)!({ params: { id }, query });
        latencies[route] = Math.round(performance.now() - start);
        return value;
      };
      const histogram = await read('/flows/time', { mode: 'compact' });
      const from = Math.max(1, Math.floor(size / 4)), to = Math.max(from, Math.floor(size / 2));
      if (size > 1) {
        const bounded = await read('/flows', { mode: 'compact', from: String(from), to: String(to) });
        if (histogram.to !== size-1 || bounded.pairs.reduce((n: number,p: {events:number}) => n+p.events,0) !== to-from+1)
          throw Error('Fenêtre de flux incohérente.');
      }
      const pair = await read('/flows/pair', {
        mode: 'compact',
        a: root.id,
        b: 'group:tron:1:address',
      });
      if (pair.pair.events !== size || pair.pair.transactions !== size)
        throw Error('Comparaison incomplète.');
      const profile = await read('/profile', { node: root.id });
      if (profile.volumes[0].out !== String(size * 1000)) throw Error('Fiche incohérente.');
      const journal = await read('/events', { limit: '25' });
      await read('/chronology', { event: journal.items[0].id, direction: 'in', limit: '25' });
      await read('/nodes', { search: points[0].value, limit: '25' });
      console.log(
        JSON.stringify({
          size,
          mode,
          lectures_ms: latencies,
          cold_ms: Math.round(cold),
          warm_p95_ms: Number(times[28].toFixed(2)),
        }),
      );
    }
    await measure(caseReads(db), 'live');
    const image = join(dir, 'enquete.sqlite'),
      dest = join(dir, 'artifact');
    mark = performance.now();
    const m = await makeSnapshot(db, id, image, 'transmission', false, undefined, signal, () => {});
    const result = await packageSnapshot(
      image,
      dest,
      'dist/web/portable.html',
      m,
      signal,
      () => {},
    );
    console.log(
      JSON.stringify({
        size,
        format: result.name.split('.').pop(),
        file_bytes: result.bytes,
        seconds: (performance.now() - mark) / 1000,
      }),
    );
    const fd = openSync(image, 'r');
    try {
      const local = openImage(await sqliteInit(), (await stat(image)).size, (o, n) => {
        const a = Buffer.alloc(n);
        return a.subarray(0, readSync(fd, a, 0, n, o));
      });
      try {
        await measure(caseReads(local), 'sqlite-wasm');
      } finally {
        await local.close();
      }
    } finally {
      closeSync(fd);
    }
  } finally {
    await db.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}

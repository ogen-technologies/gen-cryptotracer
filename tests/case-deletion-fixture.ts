import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { createRun } from '../apps/server/store.ts';
import { exportDir, inventoryPage, reserveFile, finishFile } from '../apps/server/storage/usage.ts';
import { vertex } from '../packages/core/model.ts';

// Start with an unmetered installation, as during an upgrade, then inventory real
// rows. Seeding the fixture also stays independent of metering insert performance.
export async function verifyLargeDeletion(file: string, url = '') {
  const legacy = await database(url, file, true);
  const root = vertex('eth', '0x' + '1'.repeat(40));
  const id = await createRun(legacy, root);
  const other = await createRun(legacy, root);
  const sequence = (n: number) => url
    ? 'WITH seq(i) AS (SELECT generate_series(1,' + n + ')) '
    : 'WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<' + n + ') ';
  try {
    await legacy.rows(sequence(8349) + `INSERT INTO nodes(run,id,chain,value,type,depth,parent,map_order)
      SELECT $1,'eth:node-'||i,'eth','node-'||i,'address',1,$2,i+1 FROM seq`, [id, root.id]);
    await legacy.rows(sequence(20342) + `INSERT INTO events(run,id,a,b,kind,ts,height,tx,position,payload)
      SELECT $1,'event-'||i,$2,'eth:node-'||((i-1)%8349+1),'call',i,i,'tx-'||i,'0','{}' FROM seq`, [id, root.id]);
    await legacy.rows("INSERT INTO receipts(run,chain,tx,data) SELECT run,'eth',tx,'{}' FROM events WHERE run=$1", [id]);
    await legacy.rows("INSERT INTO sim_versions(id,run,revision,coverage) VALUES('version',$1,1,'{}'),('other-version',$2,1,'{}')", [id, other]);
    await legacy.rows(`INSERT INTO simulations(id,version,identity,seed,title,created,status,found)
      VALUES('scenario','version','s','root','s',0,'complete',19800),('retained','other-version','s','root','s',0,'complete',2200)`);
    await legacy.rows(sequence(22000) + `INSERT INTO sim_results(sim,id,reading,complete,payload)
      SELECT CASE WHEN i%10=0 THEN 'retained' ELSE 'scenario' END,'result-'||i,'forward',1,$1 FROM seq`,
      [JSON.stringify({ note: 'x'.repeat(650) })]);
    await legacy.rows("UPDATE runs SET node_count=8350,event_count=20342,status='paused' WHERE id=$1", [id]);
  } finally { await legacy.close(); }
  const db = await database(url, file);
  let api = app(db);
  try {
    while (await inventoryPage(db)) {}
    const artifact = randomUUID(), spool = exportDir(db), dir = join(spool, artifact);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'download'), 'case');
    await db.rows("INSERT INTO case_exports(id,run,data,updated) VALUES($1,$2,'{}',0)", [artifact, id]);
    await reserveFile(db, artifact, id, 4, dir);
    await finishFile(db, artifact, 4);
    const quota = async () => (await db.rows('SELECT used,files FROM storage_policy WHERE id=1'))[0];
    const before = await quota();
    const otherCharge = (await db.rows('SELECT used FROM storage_cases WHERE run=$1', [other]))[0].used;
    await api.ready();
    const path = '/api/v1/runs/' + id;
    const start = performance.now();
    const submit = () => api.inject({ method: 'DELETE', url: path + '?background=1' });
    assert.equal((await submit()).statusCode, 202);
    const ack = performance.now() - start;
    assert.equal((await submit()).statusCode, 202);
    assert.equal((await api.inject(path)).statusCode, 404);
    assert.equal((await api.inject(path + '/graph')).statusCode, 404);
    assert.equal((await api.inject('/api/v1/runs')).json().some((r: { id: string }) => r.id === id), false);
    let longestRead = 0;
    async function probe() {
      const read = performance.now();
      assert.equal((await api.inject('/api/v1/runs/' + other)).statusCode, 200);
      longestRead = Math.max(longestRead, performance.now() - read);
      assert.ok(performance.now() - start < 60000, 'case deletion stalled');
      return (await api.inject('/api/v1/case-deletions')).json()[0];
    }
    for (;;) {
      const job = await probe();
      assert.ok(job);
      if (job.removed > 0) {
        if (!url) break;
        const [ticket] = await db.rows('SELECT stage,cursor FROM case_deletions WHERE run=$1', [id]);
        if (ticket?.stage === 'sim_results' && JSON.parse(ticket.cursor).block > 0 && job.section === 'results' && job.tablePercent !== undefined) {
          assert.ok(job.tablePercent >= 0 && job.tablePercent < 100);
          break;
        }
      }
      await delay(15);
    }
    await api.close();
    assert.deepEqual(await quota(), before, 'deletion keeps its quota reservation across restart');
    if (url) await db.rows('VACUUM FULL sim_results');
    api = app(db);
    await api.ready();
    assert.equal((await api.inject({ method: 'PUT', url: '/api/v1/runs/' + other + '/note',
      payload: { node: root.id, body: 'still writable' } })).statusCode, 200);
    while (await probe()) await delay(15);
    assert.ok(!existsSync(dir));
    assert.deepEqual(await db.rows("SELECT 1 FROM sim_results WHERE sim='scenario' LIMIT 1"), []);
    assert.equal((await db.rows("SELECT COUNT(*) AS n FROM sim_results WHERE sim='retained'"))[0].n, 2200);
    for (const table of ['events', 'nodes', 'receipts', 'case_exports', 'storage_units', 'storage_cases', 'storage_files', 'atlas_dirty'])
      assert.deepEqual(await db.rows('SELECT 1 FROM ' + table + ' WHERE run=$1 LIMIT 1', [id]), []);
    assert.equal((await db.rows('SELECT body FROM notes WHERE run=$1', [other]))[0].body, 'still writable');
    const after = await quota();
    assert.equal(after.used, otherCharge + 64 + Buffer.byteLength(root.id + 'still writable'));
    assert.equal(after.files, 0);
    return `8,350 nodes / 20,342 events / 20,342 receipts / 19,800 scenario results: accepted ${Math.round(ack)} ms, completed ${Math.round(performance.now()-start)} ms, longest other-case read ${Math.round(longestRead)} ms`;
  } finally {
    await api.close();
    await db.close();
  }
}

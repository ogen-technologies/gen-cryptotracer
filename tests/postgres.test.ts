import { verifyModeSwitch } from './mode-switch-fixture.ts';
import { verifyPrimaryStorage } from './primary-storage-fixture.ts';
import { verifyDensePostgresMap, verifyProject, verifyProjectMapContinuity } from './project-fixture.ts';
import { verifyDurableProject } from './durable-project-fixture.ts';
import { verifyDenseFolderDeletion } from './dense-project-fixture.ts';
import { verifyIncremental } from './collector-coverage-fixture.ts';
import { inventoryPage } from '../apps/server/storage/usage.ts';
import { verifyStorage } from './storage-fixture.ts';
import { verifyLargeDeletion } from './case-deletion-fixture.ts';
import {
  verifyExploration,
  verifyRefresh,
  verifyPriorities,
  verifyAutomatic,
  verifyReceiptExpansion,
  verifyBusyWallet,
} from './exploration-fixture.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { database } from '../apps/server/db.ts';
import { verifySimulationStore } from './simulation-store.ts';
import { verifyResearch } from './research-fixture.ts';
import { verifyProvenance } from './provenance-fixture.ts';
import { verifyFundingFamilies } from './funding-fixture.ts';
import { verifySupervision } from './supervision-fixture.ts';
import { verifyAccountProfiles } from './account-profile-fixture.ts';
import { verifyFlows } from './flow-fixture.ts';
import { verifyPartialMap } from './partial-map-fixture.ts';
import { verifyReplayHolds } from './replay-hold-fixture.ts';
import { app } from '../apps/server/app.ts';
import { seedExample, exampleId } from '../apps/server/example.ts';
import { createRun, insertNode, getRun, graph } from '../apps/server/store.ts';
import { tick, type Adapters } from '../apps/server/engine.ts';
import { explore } from '../apps/server/scheduler.ts';
import { claimJobs, capacities } from '../apps/server/jobs.ts';
import type { Adapter } from '../apps/server/adapters/base.ts';
import { vertex, allChains, relation, nativeAsset, type Vertex } from '../packages/core/model.ts';
const bin = process.env.TEST_PG_BIN || resolve('node_modules/@embedded-postgres/linux-x64/native/bin');
test(
  'PostgreSQL réel, migration concurrente, instantané, agrégation et workers concurrents',
  {
    skip: !existsSync(join(bin, 'initdb'))
      ? 'Renseigner TEST_PG_BIN pour activer PostgreSQL éphémère.'
      : false,
    timeout: 60000,
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cryptotracer-pg-')),
      data = join(root, 'db'),
      socket = join(root, 'sock');
    mkdirSync(socket);
    const exec = (cmd: string, args: string[]) =>
      execFileSync(join(bin, cmd), args, { stdio: 'pipe', timeout: 30000 });
    let started = false;
    try {
      exec('initdb', ['-A', 'trust', '-U', 'tracer', '--no-sync', '-D', data]);
      exec('pg_ctl', [
        '-D',
        data,
        '-l',
        join(root, 'pg.log'),
        '-o',
        "-k '" + socket + "' -h '' -p 54837",
        '-w',
        'start',
      ]);
      started = true;
      const url =
        'postgresql://tracer@localhost/postgres?host=' + encodeURIComponent(socket) + '&port=54837';
      const [db, db2] = await Promise.all([database(url), database(url)]);
      try {
        await db.rows('CREATE DATABASE durable_project');
        const durableUrl = new URL(url);
        durableUrl.pathname = '/durable_project';
        const durable = await database(durableUrl.href);
        try {
          await verifyDurableProject(durable);
          await verifyDenseFolderDeletion(durable);
        } finally {
          await durable.close();
        }
        await db.rows('CREATE DATABASE case_cleanup');
        const cleanupUrl = new URL(url);
        cleanupUrl.pathname = '/case_cleanup';
        t.diagnostic(await verifyLargeDeletion('', cleanupUrl.href));
        await db.rows('CREATE DATABASE storage_inventory');
        const legacyUrl = new URL(url);
        legacyUrl.pathname = '/storage_inventory';
        const legacy = await database(legacyUrl.href, '', true);
        const oldId = await createRun(legacy, vertex('eth', 'inventory'));
        await legacy.rows("INSERT INTO notes(run,node,body) VALUES($1,'a','é')", [oldId]);
        await legacy.close();
        const upgrade = await database(legacyUrl.href);
        try {
          await assert.rejects(
            upgrade.rows("INSERT INTO notes(run,node,body) VALUES($1,'b','b')", [oldId]),
            /Inventaire/,
          );
          while (await inventoryPage(upgrade, 1)) {}
          const [notes] = await upgrade.rows(
            "SELECT bytes FROM storage_units WHERE run=$1 AND kind='notes'",
            [oldId],
          );
          assert.equal(notes.bytes, 67);
          await verifyPrimaryStorage(upgrade);
        } finally {
          await upgrade.close();
        }
        await verifyStorage(db, db2);
        await verifyExploration(db);
        await verifyModeSwitch(db);
        await verifyRefresh(db);
        t.diagnostic(JSON.stringify(await verifyIncremental(db)));
        await verifyReceiptExpansion(db);
        await verifyBusyWallet(db);
        await verifyPriorities(db);
        await verifyAutomatic(db);
        await verifyAccountProfiles(db);
        await verifySupervision(db);
        await verifySimulationStore(db);
        await verifyProvenance(db);
        await verifyFundingFamilies(db);
        await verifyResearch(db);
        await Promise.all([seedExample(db), seedExample(db2)]);
        const demo = (await getRun(db, exampleId))!;
        assert.equal(demo.events, 49);
        const rootNode = vertex('eth', '0x' + '0'.repeat(39) + '1'),
          id = await createRun(db, rootNode);
        // A V1 queue already contains work when the new worker first opens the database.
        await db.rows('ALTER TABLE jobs DROP COLUMN chain');
        await db.rows('DROP VIEW atlas_node_records');
        await db.rows('DROP VIEW node_records');
        await db.rows('ALTER TABLE nodes DROP COLUMN map_order');
        const migrated = await database(url);
        try {
          assert.equal(
            (await migrated.rows('SELECT chain FROM jobs WHERE run=$1', [id]))[0].chain,
            'eth',
          );
          assert.deepEqual(await claimJobs(migrated, 3, capacities(3), '', { eth: ['history'] }), []);
          const [ordered] = await migrated.rows(
            'SELECT COUNT(map_order) AS n,COUNT(DISTINCT map_order) AS distinct_n FROM nodes WHERE run=$1',
            [exampleId],
          );
          assert.equal(ordered.n, 43);
          assert.equal(ordered.distinct_n, 43);
        } finally {
          await migrated.close();
        }
        const peers = ['2', '3'].map((digit) => vertex('eth', '0x' + digit.repeat(40)));
        let inflight = 0,
          peak = 0;
        const fake = {
          async transaction(tx: string) {
            inflight++;
            peak = Math.max(peak, inflight);
            await new Promise((resolve) => setTimeout(resolve, 30));
            inflight--;
            const proof = {
              chain: 'eth' as const,
              tx,
              height: 1,
              blockHash: 'pin',
              time: 1,
              index: Number(tx),
              source: 'Fixture',
              position: 'log/0',
              raw: {},
            };
            return {
              proof,
              events: [
                relation(proof, rootNode, peers[Number(tx)], 'transfer', nativeAsset('eth'), '17'),
              ],
            };
          },
          async anchor() {
            return { height: 1, hash: 'pin', time: 1 };
          },
          async block() {
            return { height: 1, hash: 'pin', time: 1 };
          },
          async history(n: Vertex) {
            return {
              ids: n.id === rootNode.id ? ['0', '1'] : [String(peers.findIndex((p) => p.id === n.id))],
              next: null,
            };
          },
        };
        const adapters = Object.fromEntries(
          allChains.map((c): [typeof c, Adapter] => [c, { ...fake, chain: c }]),
        ) as Adapters;
        await tick(db, adapters);
        await Promise.all([
          explore(db, adapters, { concurrency: 1, untilIdle: true }),
          explore(db2, adapters, { concurrency: 1, untilIdle: true }),
        ]);
        const done = (await getRun(db, id))!;
        assert.equal(done.status, 'complete');
        assert.equal(done.nodes, 3);
        assert.equal(done.events, 2);
        assert.equal(peak, 2);
        await db.atomic(async (q) => {
          for (let i = 0; i < 421; i++)
            await insertNode(
              q,
              exampleId,
              vertex('eth', '0x' + (i + 9000).toString(16).padStart(40, '0')),
              1,
              demo.root.id,
            );
        });
        const g = await graph(db, (await getRun(db, exampleId))!);
        assert.equal(g.grouped, true);
        assert.equal(
          g.edges.reduce((n, e) => n + e.count, 0),
          49,
        );
        const partial = await db.snapshot((q) =>
          graph(q, demo, undefined, false, { mode: 'compact', groups: { 'group:eth:1:address': 12 } }),
        );
        assert.equal(
          partial.nodes.filter(
            (n) => !n.count && n.chain === 'eth' && n.depth === 1 && n.type === 'address',
          ).length,
          12,
        );
        assert.equal(
          partial.edges.reduce((n, e) => n + e.count, 0),
          49,
        );
        await verifyFlows(db);
        await verifyPartialMap(db);
        await verifyProject(db);
        await verifyProjectMapContinuity(db);
        await verifyDensePostgresMap(db);
        await verifyReplayHolds(db, db2);
        const api = app(db);
        try {
          const prefix = '/api/v1/runs/' + id;
          const profile = await api.inject(prefix + '/profile?node=' + encodeURIComponent(rootNode.id));
          assert.equal(profile.statusCode, 200, profile.body);
          assert.deepEqual(profile.json().directions, { in: 0, out: 2, self: 0, context: 0 });
          assert.equal(profile.json().volumes[0].out, '34');
          const second = await api.inject(
            prefix + '/peers?limit=1&offset=1&node=' + encodeURIComponent(rootNode.id),
          );
          assert.equal(second.json().total, 2);
          const out = await api.inject(
            prefix + '/events?side=out&node=' + encodeURIComponent(rootNode.id),
          );
          assert.equal(out.json().items.length, 2);
          assert.equal(
            (await api.inject({ method: 'DELETE', url: '/api/v1/runs/' + id })).statusCode,
            204,
          );
          assert.equal(await getRun(db2, id), undefined);
          assert.equal((await db2.rows('SELECT id FROM events WHERE run=$1', [id])).length, 0);
          assert.equal((await getRun(db2, exampleId))?.events, 49);
        } finally {
          await api.close();
        }
      } finally {
        await Promise.all([db.close(), db2.close()]);
      }
    } finally {
      if (started) exec('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

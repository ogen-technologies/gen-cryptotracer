import { openStates, technicalTasks } from './job-scope.ts';
import { refreshProbe } from './storage/probe.ts';
import { discoverySchema, installAtlas } from './atlas-storage.ts';
import { installProjectStorage } from './project-storage.ts';
import { registerUnitSum } from './sqlite-money.ts';
import { defaultBookmarkColor } from '../../packages/core/bookmarks.ts';
import { scenarioCapacityMessage, recordRefusal } from './storage/capacity.ts';
import { installStorage, branchSchema } from './storage/schema.ts';
import { storageError, inventoryMessage } from './storage/usage.ts';
import { installFacts } from './atlas-facts.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pg from 'pg';
import { simulationSchema } from './simulation/schema.ts';
pg.types.setTypeParser(20, Number); // All BIGINT columns are heights, counters or epoch milliseconds.
import { jsonText, receivedTransaction, sqliteBindings, transferRanking, type Conn, type Row, type Store } from './sql.ts';
export { receivedTransaction, type Conn, type Row, type Store } from './sql.ts';
const layerMarks = `CREATE TABLE IF NOT EXISTS highlights (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  node TEXT NOT NULL,color TEXT NOT NULL DEFAULT '${defaultBookmarkColor}',PRIMARY KEY(run,node))`;
const schema = [
  'CREATE TABLE IF NOT EXISTS service_workers (id TEXT PRIMARY KEY, service TEXT NOT NULL,seen BIGINT NOT NULL,capacity INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,created BIGINT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS seeded_examples (id TEXT PRIMARY KEY)',
  "CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL, settings TEXT NOT NULL, status TEXT NOT NULL, created BIGINT NOT NULL, revision BIGINT NOT NULL DEFAULT 0, anchors TEXT NOT NULL DEFAULT '{}', example INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', used_ms BIGINT NOT NULL DEFAULT 0, active_since BIGINT, node_count BIGINT NOT NULL DEFAULT 0, event_count BIGINT NOT NULL DEFAULT 0)",
  'CREATE TABLE IF NOT EXISTS replay_holds (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, owner TEXT NOT NULL, expires BIGINT NOT NULL, PRIMARY KEY(run,owner))',
  'CREATE INDEX IF NOT EXISTS replay_holds_expiry ON replay_holds(expires)',
  'CREATE TABLE IF NOT EXISTS nodes (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, chain TEXT NOT NULL, value TEXT NOT NULL, type TEXT NOT NULL, label TEXT, depth INTEGER NOT NULL, parent TEXT, via TEXT, PRIMARY KEY(run,id))',
  'CREATE TABLE IF NOT EXISTS case_exports (id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, data TEXT NOT NULL, updated BIGINT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS case_exports_run ON case_exports(run,updated)',
  'CREATE INDEX IF NOT EXISTS nodes_value ON nodes(run,value)',
  'CREATE TABLE IF NOT EXISTS branch_updates(run TEXT NOT NULL,node TEXT NOT NULL,requested BIGINT NOT NULL DEFAULT 0,started BIGINT NOT NULL DEFAULT 0,minutes INTEGER NOT NULL DEFAULT 0 CHECK(minutes IN (0,15,60,360,1440)),neighbors INTEGER NOT NULL DEFAULT 0 CHECK(neighbors IN (0,1)),due BIGINT NOT NULL DEFAULT 0,CHECK(requested>=started AND started>=0 AND due>=0),PRIMARY KEY(run,node),FOREIGN KEY(run,node) REFERENCES nodes(run,id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS branch_updates_pending ON branch_updates(run,node) WHERE requested>started',
  'CREATE INDEX IF NOT EXISTS branch_updates_due ON branch_updates(due,run) WHERE minutes>0',
  'CREATE TABLE IF NOT EXISTS branch_coverage(run TEXT NOT NULL,node TEXT NOT NULL,stream TEXT NOT NULL,scope TEXT NOT NULL,head TEXT,staged TEXT,repair TEXT,dirty INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(run,node,stream),FOREIGN KEY(run,node) REFERENCES nodes(run,id) ON DELETE CASCADE)',
  'CREATE TABLE IF NOT EXISTS branch_pending_choices(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,chain TEXT NOT NULL,value TEXT NOT NULL,type TEXT NOT NULL,color TEXT,minutes INTEGER NOT NULL,neighbors INTEGER NOT NULL,PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS provider_limits(origin TEXT PRIMARY KEY,retry_at BIGINT NOT NULL DEFAULT 0,next_start BIGINT NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS provider_observations(chain TEXT NOT NULL,capability TEXT NOT NULL,origin TEXT NOT NULL,success BIGINT NOT NULL,PRIMARY KEY(chain,capability,origin))',
  'CREATE TABLE IF NOT EXISTS profile_snapshots (run TEXT NOT NULL,node TEXT NOT NULL,part TEXT NOT NULL,observed BIGINT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(run,node,part),FOREIGN KEY(run,node) REFERENCES nodes(run,id) ON DELETE CASCADE)',
  "CREATE INDEX IF NOT EXISTS profile_identity_nodes ON profile_snapshots(run,node) WHERE part='identity'",
  'CREATE TABLE IF NOT EXISTS profile_assets (run TEXT NOT NULL,node TEXT NOT NULL,id TEXT NOT NULL,priority INTEGER NOT NULL,lookup TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(run,node,id),FOREIGN KEY(run,node) REFERENCES nodes(run,id) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS profile_asset_page ON profile_assets(run,node,priority,lookup,id)',
  "CREATE TABLE IF NOT EXISTS profile_requests (run TEXT NOT NULL,node TEXT NOT NULL,part TEXT NOT NULL,state TEXT NOT NULL,requested BIGINT NOT NULL,finished BIGINT NOT NULL DEFAULT 0,retry_at BIGINT NOT NULL DEFAULT 0,issues TEXT NOT NULL DEFAULT '[]',token TEXT,wake BIGINT NOT NULL DEFAULT 0,PRIMARY KEY(run,node,part),FOREIGN KEY(run,node) REFERENCES nodes(run,id) ON DELETE CASCADE)",
  "CREATE INDEX IF NOT EXISTS profile_due ON profile_requests(requested) WHERE state IN ('queued','running')",
  'CREATE INDEX IF NOT EXISTS nodes_depth ON nodes(run,chain,depth,type)',
  'CREATE TABLE IF NOT EXISTS events (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, asset TEXT, amount TEXT, ts BIGINT NOT NULL, height BIGINT NOT NULL, tx TEXT NOT NULL, position TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(run,id))',
  'CREATE INDEX IF NOT EXISTS events_pair_time ON events(run,a,b,ts DESC,height DESC,id)',
  'CREATE INDEX IF NOT EXISTS events_pair ON events(run,a,b,tx)',
  'CREATE INDEX IF NOT EXISTS events_from ON events(run,a,ts,id)',
  'CREATE INDEX IF NOT EXISTS events_to ON events(run,b,ts,id)',
  'CREATE INDEX IF NOT EXISTS events_time ON events(run,ts,id)',
  'CREATE INDEX IF NOT EXISTS events_forward_height ON events(run,a,height,id)',
  'CREATE INDEX IF NOT EXISTS events_reverse_height ON events(run,b,height,id)',
  'CREATE INDEX IF NOT EXISTS events_journal ON events(run,ts DESC,height DESC,id)',
  'CREATE INDEX IF NOT EXISTS events_tx ON events(run,tx)',
  'CREATE INDEX IF NOT EXISTS events_asset ON events(run,asset) WHERE asset IS NOT NULL',
  "CREATE INDEX IF NOT EXISTS events_asset_largest ON events(run,asset,length(ltrim(amount,'0')) DESC,ltrim(amount,'0') DESC,id) WHERE kind='transfer' AND asset IS NOT NULL AND amount IS NOT NULL AND ltrim(amount,'0')<>''",
  "CREATE TABLE IF NOT EXISTS jobs (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, node TEXT NOT NULL, task TEXT NOT NULL, cursor TEXT NOT NULL, initial TEXT NOT NULL, depth INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'ready', turn BIGINT NOT NULL, token TEXT, wake BIGINT NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(run,id))",
  'CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(state,wake,turn,depth)',
  'CREATE INDEX IF NOT EXISTS jobs_run ON jobs(run,state)',
  "CREATE INDEX IF NOT EXISTS runs_running ON runs(id) WHERE status='running'",
  'CREATE INDEX IF NOT EXISTS jobs_node_tasks ON jobs(run,node,task,state)',
  "CREATE INDEX IF NOT EXISTS jobs_live ON jobs(run,wake,node,task) WHERE state='leased' AND token IS NOT NULL",
  layerMarks,
  'CREATE TABLE IF NOT EXISTS exploration_seeds (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,vertex TEXT NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS exploration_requests (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,depth BIGINT NOT NULL,PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS exploration_frontier (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,remaining BIGINT NOT NULL,PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS exploration_ranks (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,asset TEXT NOT NULL,amount TEXT NOT NULL,PRIMARY KEY(run,node,asset))',
  'CREATE TABLE IF NOT EXISTS exploration_assets (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,asset TEXT NOT NULL,turn BIGINT NOT NULL,PRIMARY KEY(run,asset))',
  'CREATE INDEX IF NOT EXISTS exploration_rank_order ON exploration_ranks(run,asset,length(amount) DESC,amount DESC,node)',
  'CREATE TABLE IF NOT EXISTS exploration_checks (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,asset TEXT NOT NULL,stamp TEXT NOT NULL,proof TEXT NOT NULL,turn BIGINT NOT NULL,PRIMARY KEY(run,node,asset))',
  'CREATE INDEX IF NOT EXISTS exploration_checks_due ON exploration_checks(turn,run)',
  'CREATE TABLE IF NOT EXISTS exploration_signatures (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,asset TEXT NOT NULL,direction TEXT NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(run,node,asset,direction))',
  'CREATE TABLE IF NOT EXISTS exploration_watch (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,origin TEXT NOT NULL,asset TEXT NOT NULL,PRIMARY KEY(run,node,origin,asset))',
  'CREATE INDEX IF NOT EXISTS events_arc ON events(run,a,b,kind)',
  'CREATE TABLE IF NOT EXISTS notes (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, node TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS node_tags (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, node TEXT NOT NULL, title TEXT NOT NULL, foreground TEXT NOT NULL, background TEXT NOT NULL, lookup TEXT NOT NULL, PRIMARY KEY(run,node))',
  'CREATE TABLE IF NOT EXISTS receipts (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, chain TEXT NOT NULL, tx TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,chain,tx))',
  'CREATE TABLE IF NOT EXISTS gaps (run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, job TEXT NOT NULL, node TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(run,job,reason))',
  'CREATE TABLE IF NOT EXISTS pending_gap_checks(run TEXT NOT NULL,job TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(run,job,reason),FOREIGN KEY(run,job,reason) REFERENCES gaps(run,job,reason) ON DELETE CASCADE)',
  'CREATE INDEX IF NOT EXISTS gaps_node ON gaps(run,node)',
];
export async function database(
  url = process.env.DATABASE_URL,
  file = process.env.TRACER_SQLITE || '.data/projects.sqlite',
  archive = false,
): Promise<Store> {
  let db: Store;
  if (url) {
    // Let PostgreSQL release an in-flight read when its console process disconnects.
    const connectionChecks = '-c client_connection_check_interval=2s';
    const pool = new pg.Pool({
      connectionString: url,
      max: 8,
      options: connectionChecks,
    });
    const wrap = (query: pg.Pool | pg.PoolClient): Conn => ({
      dialect: 'pg',
      refreshStorageProbe: refreshProbe,
      rows: async (sql, values = []) => (await query.query(sql, values)).rows,
    });
    async function transaction<T>(begin: string, fn: (q: Conn) => Promise<T>, source = pool) {
      const client = await source.connect();
      try {
        await client.query(begin);
        const value = await fn(wrap(client));
        await client.query('COMMIT');
        return value;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    }
    // Interactive record reads can proceed even when every map/export connection is busy.
    // pg opens these connections on demand, so a collection-only process uses none of them.
    const records = new pg.Pool({ connectionString: url, max: 2, application_name: 'cryptotracer-inspector',
      options: connectionChecks + ' -c default_transaction_read_only=on' });
    const inspection: Store = {
      ...wrap(records),
      dialect: 'pg',
      atomic: () => Promise.reject(Error('Lecture seule.')),
      snapshot: fn => transaction('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', fn, records),
      close: () => records.end(),
    };
    db = {
      ...wrap(pool),
      dialect: 'pg',
      inspection,
      atomic: (fn) => transaction('BEGIN', fn),
      snapshot: (fn) => transaction('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', fn),
      close: async () => { await Promise.all([pool.end(), inspection.close()]); },
    };
  } else {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    const sqlite = new DatabaseSync(file);
    registerUnitSum(sqlite);
    sqlite.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    const connection: Conn = {
      dialect: 'sqlite',
      refreshStorageProbe: refreshProbe,
      async rows<T extends Row>(sql: string, values: any[] = []) {
        const { query, bind } = sqliteBindings(sql, values);
        return sqlite.prepare(query).all(...bind) as T[];
      },
    };
    let previous: Promise<unknown> = Promise.resolve();
    function serial<T>(work: () => Promise<T>) {
      const next = previous.then(work, work);
      previous = next.catch(() => {});
      return next;
    }
    function transaction<T>(begin: string, fn: (q: Conn) => Promise<T>) {
      return serial(async () => {
        sqlite.exec(begin);
        try {
          const result = await fn(connection);
          sqlite.exec('COMMIT');
          return result;
        } catch (e) {
          sqlite.exec('ROLLBACK');
          throw e;
        }
      });
    }
    db = {
      dialect: 'sqlite',
      rows: (sql, v) => serial(() => connection.rows(sql, v)),
      atomic: (fn) => transaction('BEGIN IMMEDIATE', fn),
      snapshot: (fn) => transaction('BEGIN', fn),
      isolatedSnapshot:
        file === ':memory:'
          ? (fn) => transaction('BEGIN', fn)
          : async (fn) => {
              const reader = new DatabaseSync(file, { readOnly: true });
              try {
                registerUnitSum(reader);
                reader.exec('PRAGMA busy_timeout=10000; BEGIN');
                return await fn({
                  rows: async <T extends Row>(sql: string, values?: any[]) => {
                    const { query, bind } = sqliteBindings(sql, values);
                    return reader.prepare(query).all(...bind) as T[];
                  },
                });
              } finally {
                reader.close();
              }
            },
      async close() {
        await previous;
        sqlite.close();
      },
    };
  }
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT pg_advisory_xact_lock(19450377)');
    for (const sql of [...schema, ...simulationSchema, ...branchSchema, ...discoverySchema]) await q.rows(sql);
    await q.rows(
      'CREATE INDEX IF NOT EXISTS events_received_tx ON events(run,' +
        receivedTransaction(db.dialect) +
        ") WHERE kind='bridge'",
    );
    await installFacts(q, db.dialect);
    const pgMode = db.dialect === 'pg';
    const updateColumns = await q.rows(pgMode
      ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='branch_updates'"
      : 'PRAGMA table_info(branch_updates)');
    if (!updateColumns.some(c => c.name === 'mode'))
      await q.rows("ALTER TABLE branch_updates ADD COLUMN mode TEXT NOT NULL DEFAULT 'incremental' CHECK(mode IN ('incremental','full'))");
    const simColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='simulations'"
        : 'PRAGMA table_info(simulations)',
    );
    if (!simColumns.some((c) => c.name === 'settings'))
      await q.rows('ALTER TABLE simulations ADD COLUMN settings TEXT');
    const rangeColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='sim_ranges'"
        : 'PRAGMA table_info(sim_ranges)',
    );
    for (const field of ['min_result', 'max_result'])
      if (!rangeColumns.some((c) => c.name === field))
        await q.rows('ALTER TABLE sim_ranges ADD COLUMN ' + field + ' TEXT');
    for (const endpoint of ['a', 'b'] as const) {
      const { order, filter } = transferRanking(db.dialect, endpoint);
      await q.rows(`CREATE INDEX IF NOT EXISTS events_amount_${endpoint}
        ON events(run,${endpoint},asset,${order}) WHERE ${filter}`);
    }
    const exampleColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='sim_examples'"
        : 'PRAGMA table_info(sim_examples)',
    );
    for (const name of ['split_count', 'max_depth'])
      if (!exampleColumns.some((c) => c.name === name))
        await q.rows('ALTER TABLE sim_examples ADD COLUMN ' + name + ' INTEGER NOT NULL DEFAULT 0');
    if (!exampleColumns.some((c) => c.name === 'summary'))
      await q.rows('ALTER TABLE sim_examples ADD COLUMN summary TEXT');
    if (!exampleColumns.some((c) => c.name === 'explained'))
      await q.rows("ALTER TABLE sim_examples ADD COLUMN explained TEXT NOT NULL DEFAULT '0'");
    if (!exampleColumns.some((c) => c.name === 'origin_key'))
      await q.rows("ALTER TABLE sim_examples ADD COLUMN origin_key TEXT NOT NULL DEFAULT ''");
    if (!exampleColumns.some((c) => c.name === 'deep_amount'))
      await q.rows("ALTER TABLE sim_examples ADD COLUMN deep_amount TEXT NOT NULL DEFAULT '0'");
    await q.rows(
      "CREATE INDEX IF NOT EXISTS sim_examples_funding ON sim_examples(sim,reading,origin_key,complete DESC,length(explained) DESC,explained DESC,length(deep_amount) DESC,deep_amount DESC,max_depth DESC,hops DESC,result) WHERE origin_key<>''",
    );
    await q.rows(
      'CREATE INDEX IF NOT EXISTS sim_examples_origins ON sim_examples(sim,reading,complete DESC,length(explained) DESC,explained DESC,split_count DESC,max_depth DESC,hops DESC,family)',
    );
    await q.rows(
      'CREATE INDEX IF NOT EXISTS sim_examples_structure ON sim_examples(sim,reading,complete DESC,split_count DESC,max_depth DESC,hops DESC,family)',
    );
    const raw = (k: string) =>
      pgMode
        ? "(payload::jsonb->'proof'->'raw'->>'" + k + "')"
        : "CAST(json_extract(payload,'$.proof.raw." + k + "') AS TEXT)";
    await q.rows(
      'CREATE INDEX IF NOT EXISTS events_prevout ON events(run,a,' +
        raw('txid') +
        ',' +
        raw('vout') +
        ") WHERE position LIKE 'vin/%'",
    );
    await q.rows(
      "CREATE INDEX IF NOT EXISTS events_bridge_from ON events(run,a) WHERE kind='bridge'",
    );
    await q.rows(
      "CREATE INDEX IF NOT EXISTS events_bridge_to ON events(run,b) WHERE kind='bridge'",
    );
    const nodeColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='nodes'"
        : 'PRAGMA table_info(nodes)',
    );
    if (!nodeColumns.some((c) => c.name === 'map_order')) {
      // The order survives refreshes and works for writes from older collectors during an upgrade.
      if (pgMode)
        await q.rows(
          'ALTER TABLE nodes ADD COLUMN map_order BIGINT GENERATED BY DEFAULT AS IDENTITY',
        );
      else {
        await q.rows('ALTER TABLE nodes ADD COLUMN map_order INTEGER');
        await q.rows('UPDATE nodes SET map_order=rowid');
        await q.rows(
          'CREATE TRIGGER nodes_map_order_insert AFTER INSERT ON nodes WHEN NEW.map_order IS NULL BEGIN UPDATE nodes SET map_order=NEW.rowid WHERE rowid=NEW.rowid; END',
        );
      }
    }
    await q.rows('CREATE INDEX IF NOT EXISTS nodes_map_order ON nodes(run,map_order,id)');
    await q.rows('CREATE INDEX IF NOT EXISTS nodes_parent_order ON nodes(run,parent,map_order,id)');
    const markColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='highlights'"
        : 'PRAGMA table_info(highlights)',
    );
    if (!markColumns.some((c) => c.name === 'color'))
      await q.rows(
        `ALTER TABLE highlights ADD COLUMN color TEXT NOT NULL DEFAULT '${defaultBookmarkColor}'`,
      );
    // A project layer may annotate a wallet first discovered by a different point.
    if (pgMode) {
      const prior = await q.rows("SELECT conname FROM pg_constraint WHERE conrelid='highlights'::regclass AND confrelid='nodes'::regclass");
      for (const {conname} of prior) {
        await q.rows('ALTER TABLE highlights DROP CONSTRAINT "' + String(conname).replaceAll('"','""') + '"');
        await q.rows('ALTER TABLE highlights ADD FOREIGN KEY(run) REFERENCES runs(id) ON DELETE CASCADE');
      }
    } else if ((await q.rows('PRAGMA foreign_key_list(highlights)')).some(f=>f.table==='nodes')) {
      const triggers = await q.rows("SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name='highlights'");
      await q.rows(layerMarks.replace('IF NOT EXISTS highlights','replacement_marks'));
      await q.rows('INSERT INTO replacement_marks(run,node,color) SELECT run,node,color FROM highlights');
      await q.rows('DROP TABLE highlights');
      await q.rows('ALTER TABLE replacement_marks RENAME TO highlights');
      for (const {sql} of triggers) await q.rows(sql);
    }
    const runColumns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='runs'"
        : 'PRAGMA table_info(runs)',
    );
    for (const [name, type] of [
      ['project', 'TEXT REFERENCES projects(id)'],
      ['last_activity', 'BIGINT'],
      ['anchor_at', 'BIGINT NOT NULL DEFAULT 0'],
      ['retry_node', 'TEXT'],
      ['retry_job', 'TEXT'],
      ['marks_revision', 'BIGINT NOT NULL DEFAULT 0'],
      ['evidence_epoch', 'BIGINT NOT NULL DEFAULT 0'],
      ['structure_revision', 'BIGINT NOT NULL DEFAULT 0'],
      ['dispatch_turn', 'BIGINT NOT NULL DEFAULT 0'],
      ['priority_turn', 'INTEGER NOT NULL DEFAULT 0'],
    ])
      if (!runColumns.some((c) => c.name === name))
        await q.rows('ALTER TABLE runs ADD COLUMN ' + name + ' ' + type);
    await q.rows('CREATE INDEX IF NOT EXISTS runs_project ON runs(project,created,id)');
    if (!runColumns.some((c) => c.name === 'graph_revision'))
      await q.rows('ALTER TABLE runs ADD COLUMN graph_revision BIGINT NOT NULL DEFAULT 0');
    if (!runColumns.some((c) => c.name === 'structure_revision')) {
      const rootId = jsonText(db.dialect, 'root', 'id');
      await q.rows(
        `INSERT INTO exploration_seeds(run,node,vertex,active) SELECT id,${rootId},root,1
         FROM runs WHERE ${rootId} IS NOT NULL ON CONFLICT DO NOTHING`,
      );
    }
    const columns = await q.rows(
      pgMode
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='jobs'"
        : 'PRAGMA table_xinfo(jobs)',
    );
    if (!columns.some((c) => c.name === 'provider'))
      await q.rows('ALTER TABLE jobs ADD COLUMN provider TEXT');
    if (!columns.some((c) => c.name === 'priority_root'))
      await q.rows('ALTER TABLE jobs ADD COLUMN priority_root TEXT');
    await q.rows(
      'CREATE INDEX IF NOT EXISTS jobs_priority_owner ON jobs(run,priority_root) WHERE priority_root IS NOT NULL',
    );
    if (archive)
      await q.rows(`CREATE INDEX IF NOT EXISTS jobs_priority ON jobs(run,turn,depth,id) WHERE priority_root IS NOT NULL AND state IN ${openStates}`);
    if (!columns.some((c) => c.name === 'chain')) {
      // Old writers and existing jobs automatically receive the correct dispatch key.
      const signal = (field: string) =>
        pgMode
          ? "(initial::jsonb->'signal'->>'" + field + "')"
          : "json_extract(initial,'$.signal." + field + "')";
      const local = pgMode ? "split_part(node,':',1)" : "substr(node,1,instr(node,':')-1)";
      const routing =
        "CASE WHEN task='bridge' THEN CASE WHEN " +
        signal('side') +
        "='send' THEN " +
        signal('destination') +
        ' ELSE ' +
        signal('source') +
        ' END ELSE ' +
        local +
        ' END';
      await q.rows(
        'ALTER TABLE jobs ADD COLUMN chain TEXT GENERATED ALWAYS AS (' +
          routing +
          ') ' +
          (pgMode ? 'STORED' : 'VIRTUAL'),
      );
    }
    if (!archive) {
      // Partition the two dispatch lanes. Only the small history/transaction
      // index participates in monetary ranking, never the receipt backlog.
      for (const [name, predicate] of [['ordinary', 'IS NULL'], ['preferred', 'IS NOT NULL']])
        await q.rows(`CREATE INDEX IF NOT EXISTS jobs_${name} ON jobs(run,turn,depth,id)
          WHERE priority_root ${predicate} AND state IN ${openStates}`);
      await q.rows(`CREATE INDEX IF NOT EXISTS jobs_channels ON jobs(run,chain,turn,depth,id) WHERE state IN ${openStates}`);
      await q.rows(`CREATE INDEX IF NOT EXISTS jobs_rankable ON jobs(run,node,task) WHERE task IN ('history','transaction') AND state IN ${openStates}`);
      await q.rows(`CREATE INDEX IF NOT EXISTS jobs_technical ON jobs(run,state,task) WHERE task IN ${technicalTasks} AND state IN ${openStates}`);
      for (const index of ['jobs_turn', 'jobs_priority', 'jobs_dispatch'])
        await q.rows('DROP INDEX IF EXISTS ' + index);
      await installStorage(q, db.dialect);
      await q.rows('CREATE INDEX IF NOT EXISTS storage_purges_run ON storage_purges(run,sim)');
      await q.rows(`CREATE TABLE IF NOT EXISTS case_deletions (
        run TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'prepare', removed BIGINT NOT NULL DEFAULT 0,
        turn BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, wake BIGINT NOT NULL DEFAULT 0,
        cursor TEXT NOT NULL DEFAULT '[]')`);
      if (pgMode)
        await q.rows(
          "ALTER TABLE case_deletions ADD COLUMN IF NOT EXISTS cursor TEXT NOT NULL DEFAULT '[]'",
        );
      else if (
        !(await q.rows('PRAGMA table_info(case_deletions)')).some((c) => c.name === 'cursor')
      )
        await q.rows("ALTER TABLE case_deletions ADD COLUMN cursor TEXT NOT NULL DEFAULT '[]'");
      await q.rows(
        'CREATE INDEX IF NOT EXISTS sim_enrichments_derived ON sim_enrichments(derived) WHERE derived IS NOT NULL',
      );
    }
    await installProjectStorage(q, db.dialect, archive);
    await installAtlas(q, db.dialect);
  });
  if (url || file !== ':memory:') db.source = { url: url || '', file };
  if (!archive) {
    const atomic = db.atomic,
      rows = db.rows;
    async function guarded<T>(work: Promise<T>) {
      try {
        return await work;
      } catch (e) {
        const match = /storage\/(capacity|inventory|scenario)\/([^\s]+)/.exec((e as Error).message);
        if (!match) throw e;
        if (match[1] === 'scenario') throw storageError(scenarioCapacityMessage);
        if (match[1] === 'inventory') throw storageError(inventoryMessage, 503);
        throw await atomic((q) => recordRefusal(q, match[2]));
      }
    }
    db.atomic = (fn) => guarded(atomic(fn));
    db.rows = (sql, args) => guarded(rows(sql, args));
  }
  return db;
}

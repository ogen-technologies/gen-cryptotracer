import {
  jsonText,
  creditSQL,
  receivedTransaction,
  sumUnits,
  type Conn,
  type Store,
} from './sql.ts';
type Dialect = Store['dialect'];
const schema = [
  'CREATE TABLE IF NOT EXISTS atlas_dirty(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,a TEXT NOT NULL,b TEXT NOT NULL,PRIMARY KEY(run,a,b))',
  'CREATE TABLE IF NOT EXISTS atlas_buckets(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,meta TEXT NOT NULL,n BIGINT NOT NULL,evidence TEXT NOT NULL,gross TEXT NOT NULL,net TEXT NOT NULL,gross_net TEXT NOT NULL,known BIGINT NOT NULL,netknown BIGINT NOT NULL,net_gross TEXT NOT NULL,first_seen BIGINT,last_seen BIGINT,PRIMARY KEY(run,a,b,kind,meta))',
  'CREATE TABLE IF NOT EXISTS atlas_refs(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,txkey TEXT NOT NULL,PRIMARY KEY(run,a,b,kind,txkey))',
  'CREATE TABLE IF NOT EXISTS atlas_migrations(version INTEGER PRIMARY KEY)',
];
export async function installFacts(q: Conn, dialect: Dialect) {
  for (const sql of schema) await q.rows(sql);
  await q.rows('CREATE INDEX IF NOT EXISTS atlas_dirty_dst ON atlas_dirty(run,b,a)');
  await q.rows('CREATE INDEX IF NOT EXISTS atlas_buckets_dst ON atlas_buckets(run,b,a)');
  await q.rows('CREATE INDEX IF NOT EXISTS atlas_refs_tx ON atlas_refs(run,txkey,a,b,kind)');
  await q.rows(
    'CREATE TABLE IF NOT EXISTS atlas_counts(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,n BIGINT NOT NULL,PRIMARY KEY(run,a,b,kind))',
  );
  await q.rows(
    'CREATE TABLE IF NOT EXISTS atlas_shared(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,txkey TEXT NOT NULL,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(run,txkey,a,b,kind))',
  );
  const bucketCols = await q.rows(
    dialect === 'pg'
      ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='atlas_buckets'"
      : 'PRAGMA table_info(atlas_buckets)',
  );
  if (!bucketCols.some((c) => c.name === 'first_seen')) {
    await q.rows('ALTER TABLE atlas_buckets ADD COLUMN first_seen BIGINT');
    await q.rows('ALTER TABLE atlas_buckets ADD COLUMN last_seen BIGINT');
    await q.rows(
      'INSERT INTO atlas_dirty SELECT DISTINCT run,a,b FROM atlas_buckets WHERE TRUE ON CONFLICT DO NOTHING',
    );
  }
  if (!bucketCols.some((c) => c.name === 'net_gross')) {
    await q.rows("ALTER TABLE atlas_buckets ADD COLUMN net_gross TEXT NOT NULL DEFAULT '0'");
    await q.rows(
      'INSERT INTO atlas_dirty SELECT DISTINCT run,a,b FROM atlas_buckets WHERE TRUE ON CONFLICT DO NOTHING',
    );
  }
  const firstInstall = (await q.rows(
    'INSERT INTO atlas_migrations(version) VALUES(1) ON CONFLICT DO NOTHING RETURNING version',
  )).length > 0;
  if (!firstInstall) {
    if (
      (
        await q.rows(
          'INSERT INTO atlas_migrations(version) VALUES(2) ON CONFLICT DO NOTHING RETURNING version',
        )
      ).length
    ) {
      await q.rows(
        'INSERT INTO atlas_counts SELECT run,a,b,kind,COUNT(*) FROM atlas_refs GROUP BY run,a,b,kind',
      );
      await q.rows(
        'INSERT INTO atlas_shared SELECT r.run,r.txkey,r.a,r.b,r.kind FROM atlas_refs r JOIN (SELECT run,txkey FROM atlas_refs GROUP BY run,txkey HAVING COUNT(*)>1) s ON s.run=r.run AND s.txkey=r.txkey',
      );
    }
  } else await q.rows('INSERT INTO atlas_migrations VALUES(2)');
  if (!(await q.rows('INSERT INTO atlas_migrations(version) VALUES(3) ON CONFLICT DO NOTHING RETURNING version')).length) return;
  // A concurrent writer acquiring the same pair must re-mark it after the compactor commits.
  const mark = (side: string) =>
    'INSERT INTO atlas_dirty(run,a,b) SELECT ' +
    side +
    '.run,' +
    side +
    '.a,' +
    side +
    '.b WHERE EXISTS (SELECT 1 FROM runs WHERE id=' +
    side +
    ".run AND status<>'deleting') ON CONFLICT(run,a,b) DO UPDATE SET b=excluded.b;";
  if (dialect === 'sqlite') {
    for (const [op, code] of [
      ['INSERT', mark('NEW')],
      ['UPDATE', mark('OLD') + mark('NEW')],
      ['DELETE', mark('OLD')],
    ]) {
      await q.rows('DROP TRIGGER IF EXISTS atlas_event_' + op);
      await q.rows(
        'CREATE TRIGGER atlas_event_' + op + ' AFTER ' + op + ' ON events BEGIN ' + code + ' END',
      );
    }
  } else {
    await q.rows(
      "CREATE OR REPLACE FUNCTION atlas_dirty_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP<>'INSERT' THEN " +
        mark('OLD') +
        " END IF; IF TG_OP<>'DELETE' THEN " +
        mark('NEW') +
        ' END IF; RETURN NULL; END $$',
    );
    if (firstInstall) await q.rows(
      'CREATE TRIGGER atlas_changed AFTER INSERT OR UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION atlas_dirty_event()',
    );
  }
  if (firstInstall) await q.rows(
    'INSERT INTO atlas_dirty SELECT DISTINCT run,a,b FROM events WHERE TRUE ON CONFLICT DO NOTHING',
  );
}
function columns(d: Dialect) {
  const asset =
    d === 'pg' ? "(e.payload::jsonb->'asset')::text" : "json_extract(e.payload,'$.asset')";
  const chain = d === 'pg' ? "split_part(e.a,':',1)" : "substr(e.a,1,instr(e.a,':')-1)";
  return {
    meta: "COALESCE(CASE WHEN e.kind='transfer' THEN " + asset + " END,'')",
    credit: creditSQL(d, 'e.'),
    tx: chain + "||':tx:'||e.tx",
    receive: receivedTransaction(d),
    landing:
      "CASE WHEN e.kind='bridge' THEN CAST(" +
      jsonText(d, 'e.payload', 'counterpart', 'time') +
      ' AS BIGINT) END',
  };
}
export function periodBounds(d: Dialect, from: string, to: string) {
  const landing = columns(d).landing;
  const inside = (field: string) => `(${field} > 0 AND ${field} BETWEEN ${from} AND ${to})`;
  const sent = inside('e.ts'), received = inside(landing);
  return { sent, received, landing, gate: `(${sent} OR (e.kind='bridge' AND ${received}))` };
}

// Each bridge is one relation, with independently dated transaction references on its two chains.
export function periodMoneyFacts(d: Dialect, from: string | undefined, to: string | undefined, scope: string) {
  const c = columns(d), p = from && to ? periodBounds(d, from, to) :
    { sent: 'TRUE', received: "e.kind='bridge'", landing: c.landing, gate: 'TRUE' };
  return [
    `raw AS MATERIALIZED (SELECT e.run,e.a,e.b,e.kind,e.amount,${c.credit} AS credit,${c.meta} AS meta,
      CASE WHEN ${p.sent} THEN e.ts END AS departure,CASE WHEN ${p.received} THEN ${p.landing} END AS arrival,
      CASE WHEN ${p.sent} THEN ${c.tx} END AS txkey,CASE WHEN ${p.received} THEN ${c.receive} END AS receiving
      FROM events e WHERE ${scope} AND ${p.gate})`,
    `buckets AS (SELECT run,a,b,kind,meta,1 AS n,COALESCE(amount,'0') AS gross,COALESCE(credit,'0') AS net,
      CASE WHEN credit IS NOT NULL THEN amount END AS gross_net,CASE WHEN amount IS NOT NULL THEN credit END AS net_gross,
      CASE WHEN amount IS NULL THEN 0 ELSE 1 END AS known,CASE WHEN credit IS NULL THEN 0 ELSE 1 END AS netknown,
      CASE WHEN kind<>'bridge' OR departure IS NOT NULL THEN 1 ELSE 0 END AS source_seen,
      CASE WHEN kind<>'bridge' OR arrival IS NOT NULL THEN 1 ELSE 0 END AS target_seen,
      CASE WHEN arrival<departure THEN arrival ELSE COALESCE(departure,arrival) END AS first_seen,
      CASE WHEN arrival>departure THEN arrival ELSE COALESCE(departure,arrival) END AS last_seen FROM raw)`,
    'sharedrefs AS (SELECT run,a,b,kind,txkey FROM raw WHERE txkey IS NOT NULL UNION SELECT run,a,b,kind,receiving FROM raw WHERE receiving IS NOT NULL)',
    'refcounts AS (SELECT run,a,b,kind,COUNT(*) AS n FROM sharedrefs GROUP BY run,a,b,kind)',
  ];
}
export async function compactPairs(q: Conn, d: Dialect, run: string, limit = 96) {
  if (d === 'pg') await q.rows('SELECT pg_advisory_xact_lock(19450378,hashtext($1))', [run]);
  const pairs = await q.rows(
    'SELECT a,b FROM atlas_dirty WHERE run=$1 ORDER BY a,b LIMIT $2' +
      (d === 'pg' ? ' FOR UPDATE SKIP LOCKED' : ''),
    [run, limit],
  );
  if (!pairs.length) return 0;
  const arg = [run, JSON.stringify(pairs)],
    keys =
      d === 'pg'
        ? 'SELECT a,b FROM jsonb_to_recordset($2::jsonb) AS k(a text,b text)'
        : "SELECT json_extract(value,'$.a') AS a,json_extract(value,'$.b') AS b FROM json_each($2)";
  const gate = 'run=$1 AND (a,b) IN (' + keys + ')',
    c = columns(d);
  // Only references of the replaced pairs can gain or lose a sharing partner.
  // A temporary key set keeps the memory and bind counts independent of the number of transfers.
  await q.rows('CREATE TEMP TABLE IF NOT EXISTS atlas_touched(txkey TEXT PRIMARY KEY)');
  await q.rows('DELETE FROM atlas_touched');
  await q.rows(
    'INSERT INTO atlas_touched SELECT DISTINCT txkey FROM atlas_refs WHERE ' + gate,
    arg,
  );
  for (const table of ['atlas_buckets', 'atlas_refs', 'atlas_counts'])
    await q.rows('DELETE FROM ' + table + ' WHERE ' + gate, arg);
  const raw =
    ' WITH raw AS (SELECT e.*,' +
    c.meta +
    ' AS meta,' +
    c.credit +
    ' AS credit,' +
    c.landing +
    ' AS landing FROM events e WHERE ' +
    gate +
    ') ';
  const sum = (field: string) => 'CAST(COALESCE(' + sumUnits(d, field) + ',0) AS TEXT)';
  await q.rows(
    'INSERT INTO atlas_buckets(run,a,b,kind,meta,n,evidence,gross,net,gross_net,net_gross,known,netknown,first_seen,last_seen)' +
      raw +
      'SELECT run,a,b,kind,meta,COUNT(*),MIN(id),' +
      sum('amount') +
      ',' +
      sum('credit') +
      ',' +
      sum('CASE WHEN credit IS NOT NULL THEN amount END') +
      ',' +
      sum('CASE WHEN amount IS NOT NULL THEN credit END') +
      ',COUNT(amount),COUNT(credit),MIN(CASE WHEN landing<ts THEN landing ELSE ts END),MAX(CASE WHEN landing>ts THEN landing ELSE ts END) FROM raw GROUP BY run,a,b,kind,meta',
    arg,
  );
  await q.rows(
    'INSERT INTO atlas_refs(run,a,b,kind,txkey) SELECT run,a,b,kind,' +
      c.tx +
      ' FROM events e WHERE ' +
      gate +
      ' UNION SELECT run,a,b,kind,' +
      c.receive +
      ' FROM events e WHERE ' +
      gate +
      " AND kind='bridge' AND " +
      c.receive +
      ' IS NOT NULL',
    arg,
  );
  await q.rows(
    'INSERT INTO atlas_counts SELECT run,a,b,kind,COUNT(*) FROM atlas_refs WHERE ' +
      gate +
      ' GROUP BY run,a,b,kind',
    arg,
  );
  await q.rows(
    'INSERT INTO atlas_touched SELECT txkey FROM atlas_refs WHERE ' +
      gate +
      ' ON CONFLICT DO NOTHING',
    arg,
  );
  await q.rows(
    'DELETE FROM atlas_shared WHERE run=$1 AND txkey IN (SELECT txkey FROM atlas_touched)',
    [run],
  );
  await q.rows(
    'INSERT INTO atlas_shared SELECT r.run,r.txkey,r.a,r.b,r.kind FROM atlas_refs r JOIN (SELECT txkey FROM atlas_refs WHERE run=$1 AND txkey IN (SELECT txkey FROM atlas_touched) GROUP BY txkey HAVING COUNT(*)>1) s ON s.txkey=r.txkey WHERE r.run=$1',
    [run],
  );
  await q.rows('DELETE FROM atlas_touched');
  await q.rows('DELETE FROM atlas_dirty WHERE ' + gate, arg);
  return pairs.length;
}
// Clean pairs read summaries. Dirty pairs read the authoritative rows in the same snapshot.
const clean =
  ' AND NOT EXISTS (SELECT 1 FROM atlas_dirty d WHERE d.run=f.run AND d.a=f.a AND d.b=f.b)';
const dirty =
  ' FROM atlas_dirty d JOIN events e ON e.run=d.run AND e.a=d.a AND e.b=d.b WHERE d.run=$1';
export function edgeFacts(q: Conn) {
  // Point summaries overlap. The project connection already produces one row per evidence ID.
  if (q.scopeRun)
    return 'edges AS (SELECT a,b,kind,1 AS n,id AS evidence FROM events WHERE run=$1)';
  return (
    'edges AS (SELECT f.a,f.b,f.kind,f.n,f.evidence FROM atlas_buckets f WHERE f.run=$1' +
    clean +
    ' UNION ALL SELECT e.a,e.b,e.kind,1,e.id' +
    dirty +
    ')'
  );
}
export function moneyFacts(d: Dialect, pending = true, wallet = false) {
  if (!pending)
    return [
      'buckets AS (SELECT * FROM atlas_buckets WHERE run=$1)',
      'refcounts AS (SELECT * FROM atlas_counts WHERE run=$1)',
      'sharedrefs AS (SELECT * FROM atlas_shared WHERE run=$1)',
    ];
  const c = columns(d);
  return [
    'raw AS (SELECT e.run,e.a,e.b,e.kind,e.amount,e.ts,' +
      c.landing +
      ' AS landing,' +
      c.meta +
      ' AS meta,' +
      c.credit +
      ' AS credit,' +
      c.tx +
      " AS txkey,CASE WHEN e.kind='bridge' THEN " +
      c.receive +
      ' END AS receiving' +
      dirty + (wallet ? ' AND (d.a=$2 OR d.b=$2)' : '') +
      ')',
    'buckets AS (SELECT f.run,f.a,f.b,f.kind,f.meta,f.n,f.gross,f.net,f.gross_net,f.net_gross,f.known,f.netknown,f.first_seen,f.last_seen FROM atlas_buckets f WHERE f.run=$1' +
      clean +
      " UNION ALL SELECT run,a,b,kind,meta,1,COALESCE(amount,'0'),COALESCE(credit,'0'),CASE WHEN credit IS NOT NULL THEN COALESCE(amount,'0') ELSE '0' END,CASE WHEN amount IS NOT NULL THEN COALESCE(credit,'0') ELSE '0' END,CASE WHEN amount IS NULL THEN 0 ELSE 1 END,CASE WHEN credit IS NULL THEN 0 ELSE 1 END,CASE WHEN landing<ts THEN landing ELSE ts END,CASE WHEN landing>ts THEN landing ELSE ts END FROM raw)",
    'newrefs AS (SELECT run,a,b,kind,txkey FROM raw UNION SELECT run,a,b,kind,receiving FROM raw WHERE receiving IS NOT NULL)',
    'refcounts AS (SELECT f.run,f.a,f.b,f.kind,f.n FROM atlas_counts f WHERE f.run=$1' +
      clean +
      ' UNION ALL SELECT run,a,b,kind,COUNT(*) FROM newrefs GROUP BY run,a,b,kind)',
    'sharedrefs AS (SELECT f.run,f.a,f.b,f.kind,f.txkey FROM atlas_shared f WHERE f.run=$1' +
      clean +
      ' UNION SELECT f.run,f.a,f.b,f.kind,f.txkey FROM atlas_refs f WHERE f.run=$1 AND f.txkey IN (SELECT txkey FROM newrefs)' +
      clean +
      ' UNION SELECT run,a,b,kind,txkey FROM newrefs)',
  ];
}

export function maintainFacts(db: Store) {
  let timer: NodeJS.Timeout,
    stopped = false,
    pending = Promise.resolve(),
    after = '';
  async function run() {
    let delay = 800;
    try {
      const [item] = await db.rows(
        "SELECT run FROM atlas_dirty WHERE run>$1 AND EXISTS(SELECT 1 FROM runs WHERE id=atlas_dirty.run AND status<>'deleting') ORDER BY run LIMIT 1",
        [after],
      );
      if (item) {
        after = item.run;
        await db.atomic((q) => compactPairs(q, db.dialect, item.run));
        delay = 120;
      } else if (after) {
        after = '';
        delay = 120;
      }
    } catch (e) {
      console.error('Indexation de l’Atlas', e instanceof Error ? e.message : e);
    }
    if (!stopped) {
      timer = setTimeout(() => {
        pending = run();
      }, delay);
      timer.unref();
    }
  }
  pending = run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}

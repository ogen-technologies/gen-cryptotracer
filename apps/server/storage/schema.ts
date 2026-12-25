import { probeLifetime } from './status.ts';
import { jsonText, type Conn, type Store } from '../sql.ts';

export const MiB = 1024 ** 2;
export const GiB = 1024 ** 3;
export type Meter = {
  name: string;
  owner: 'run' | 'sim' | 'version';
  keys: string[];
  fields: string[];
};
function meter(name: string, keys: string, fields: string, owner: Meter['owner'] = 'run'): Meter {
  return { name, owner, keys: keys.split(' '), fields: fields.split(' ') };
}
// Logical size counts UTF-8 data and a fixed allowance for row metadata. SQL indexes and WAL
// are measured separately on the database volume. Lease renewals do not change logical usage.
export const meters = [
  meter('nodes', 'id', 'id value label parent via'),
  meter('events', 'id', 'id a b tx asset amount payload'),
  meter('event_discoveries', 'id', 'id atlas'),
  meter('receipt_discoveries', 'chain tx', 'chain tx atlas'),
  meter('superseded_proofs', 'kind entity hash', 'entity hash data'),
  meter('receipts', 'chain tx', 'chain tx data'),
  meter('jobs', 'id', 'id node initial cursor'),
  meter('case_exports', 'id', 'id data'),
  meter('notes', 'node', 'node body'),
  meter('highlights', 'node', 'node'),
  meter('node_tags', 'node', 'node title foreground background lookup'),
  meter('profile_snapshots', 'node part', 'node part data'),
  meter('profile_assets', 'node id', 'node id lookup data'),
  meter('profile_requests', 'node part', 'node part issues'),
  meter('gaps', 'job reason', 'job node reason'),
  meter('pending_gap_checks', 'job reason', 'job reason'),
  meter('exploration_seeds', 'node', 'node vertex'),
  meter('exploration_frontier', 'node', 'node'),
  meter('exploration_requests', 'node', 'node'),
  meter('branch_updates', 'node', 'node'),
  meter('branch_coverage', 'node stream', 'node stream scope head staged repair'),
  meter('branch_pending_choices', 'node', 'node chain value type color'),
  meter('exploration_ranks', 'node asset', 'node asset amount'),
  meter('exploration_assets', 'asset', 'asset'),
  meter('exploration_checks', 'node asset', 'node asset stamp proof'),
  meter('exploration_signatures', 'node asset direction', 'node asset direction fingerprint'),
  meter('exploration_watch', 'node origin asset', 'node origin asset'),
  meter('sim_versions', 'id', 'id coverage'),
  meter('sim_events', 'id', 'id payload', 'version'),
  meter('sim_receipts', 'chain tx', 'chain tx data', 'version'),
  meter('sim_gaps', 'node reason', 'node reason', 'version'),
  meter('simulations', 'id', 'id identity seed title settings prefix target', 'version'),
  meter('sim_work', 'id', 'id payload', 'sim'),
  meter('sim_results', 'id', 'id payload', 'sim'),
  meter('sim_examples', 'reading family', 'reading family result summary', 'sim'),
  meter('sim_ranges', 'reading node', 'reading node payload minimum maximum', 'sim'),
  meter('sim_enrichments', 'event', 'event node cursor', 'sim'),
  meter('sim_lookup_receipts', 'chain tx', 'chain tx data anchor'),
  meter('sim_tracks', 'investigation branch', 'investigation branch latest'),
  meter(
    'sim_leads',
    'investigation branch event',
    'investigation branch event sim result amount explained',
  ),
  meter('sim_investigations', 'id', 'id'),
  meter('branch_saved', 'batch kind rowkey', 'batch kind rowkey payload'),
  meter('branch_nodes', 'node', 'node batch'),
  meter('branch_actions', 'id', 'id selection'),
];
export const branchSchema = [
  'CREATE TABLE IF NOT EXISTS branch_actions(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,id TEXT NOT NULL,kind TEXT NOT NULL,selection TEXT NOT NULL,created BIGINT NOT NULL,PRIMARY KEY(run,id))',
  'CREATE TABLE IF NOT EXISTS branch_nodes(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,batch TEXT NOT NULL,PRIMARY KEY(run,node))',
  'CREATE INDEX IF NOT EXISTS branch_members ON branch_nodes(run,batch,node)',
  'CREATE TABLE IF NOT EXISTS branch_saved(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,batch TEXT NOT NULL,kind TEXT NOT NULL,rowkey TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(run,batch,kind,rowkey))',
];
export function weight(m: Meter, prefix = '') {
  return (
    '(64+' + m.fields.map((c) => 'COALESCE(octet_length(' + prefix + c + '),0)').join('+') + ')'
  );
}
export function runOwner(m: Meter, ref: string) {
  if (m.owner === 'run') return ref;
  if (m.owner === 'version') return '(SELECT run FROM sim_versions WHERE id=' + ref + ')';
  return (
    '(SELECT v.run FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE s.id=' + ref + ')'
  );
}
function setting(key: string, fallback: number) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0 || !Number.isSafeInteger(value * MiB))
    throw Error('Invalid storage setting ' + key);
  return value;
}
function settings() {
  return [
    setting('TRACER_CASE_MIB', 2048),
    setting('TRACER_INSTANCE_MIB', 32768),
    setting('TRACER_RESERVE_MIB', 5120),
  ].map((n) => n * MiB);
}
export async function configureStorage(q: Conn) {
  const values = settings();
  await q.rows(
    'UPDATE storage_policy SET case_cap=$1,cap=$2,reserve=$3,probe_required=$4 WHERE id=1',
    [...values, Number(!!(process.env.TRACER_DB_PROBE || process.env.TRACER_DB_VOLUME))],
  );
}
export async function installStorage(q: Conn, dialect: Store['dialect']) {
  const pg = dialect === 'pg';
  await q.rows(
    'CREATE TABLE IF NOT EXISTS storage_policy(id INTEGER PRIMARY KEY,case_cap BIGINT NOT NULL,cap BIGINT NOT NULL,reserve BIGINT NOT NULL,used BIGINT NOT NULL DEFAULT 0,files BIGINT NOT NULL DEFAULT 0,db_free BIGINT,probe_required INTEGER NOT NULL DEFAULT 0,measured BIGINT NOT NULL DEFAULT 0,baseline BIGINT NOT NULL DEFAULT 0)',
  );
  const installed = (await q.rows('SELECT id FROM storage_policy WHERE id=1')).length > 0;
  let scenarioInstalled = false;
  if (installed) {
    const columns = await q.rows(
      pg
        ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='storage_cases'"
        : 'PRAGMA table_info(storage_cases)',
    );
    scenarioInstalled = columns.some((c) => c.name === 'scenario_used');
    if (scenarioInstalled) {
      const meter = await q.rows(pg
        ? "SELECT 1 FROM pg_trigger WHERE tgrelid='node_tags'::regclass AND tgname='meter_node_tags_insert'"
        : "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='meter_node_tags_insert'");
      if (meter.length) return;
    }
  }
  if (!installed) {
    await q.rows(
      'INSERT INTO storage_policy(id,case_cap,cap,reserve,probe_required) VALUES(1,$1,$2,$3,$4)',
      [...settings(), Number(!!(process.env.TRACER_DB_PROBE || process.env.TRACER_DB_VOLUME))],
    );
    for (const sql of [
      "CREATE TABLE storage_cases(run TEXT PRIMARY KEY,used BIGINT NOT NULL DEFAULT 0,cap BIGINT,blocked TEXT NOT NULL DEFAULT '')",
      'CREATE TABLE storage_units(kind TEXT NOT NULL,owner TEXT NOT NULL,run TEXT NOT NULL,bytes BIGINT NOT NULL,PRIMARY KEY(kind,owner))',
      'CREATE INDEX storage_units_run ON storage_units(run,kind)',
      "CREATE TABLE storage_scan(run TEXT NOT NULL,kind TEXT NOT NULL,owner TEXT NOT NULL,cursor TEXT NOT NULL DEFAULT '[]',bytes BIGINT NOT NULL DEFAULT 0,PRIMARY KEY(kind,owner))",
      'CREATE INDEX storage_scan_run ON storage_scan(run)',
      'CREATE TABLE storage_files(id TEXT PRIMARY KEY,run TEXT,bytes BIGINT NOT NULL,updated BIGINT NOT NULL)',
      'CREATE TABLE storage_purges(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,sim TEXT PRIMARY KEY,version TEXT NOT NULL,created BIGINT NOT NULL,investigation TEXT)',
      "CREATE TABLE storage_branch_cleanup(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,batch TEXT NOT NULL,cursor TEXT NOT NULL DEFAULT '[]',PRIMARY KEY(run,batch))",
    ])
      await q.rows(sql);
  }
  if (!scenarioInstalled) await q.rows('ALTER TABLE storage_cases ADD COLUMN scenario_used BIGINT NOT NULL DEFAULT 0');
  async function trigger(name: string, table: string, op: string, body: string, when = '') {
    if (pg) {
      await q.rows(
        'CREATE OR REPLACE FUNCTION ' +
          name +
          '() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ' +
          body +
          ' RETURN NULL; END $$',
      );
      await q.rows(
        'CREATE TRIGGER ' +
          name +
          ' AFTER ' +
          op +
          ' ON ' +
          table +
          ' FOR EACH ROW ' +
          (when ? 'WHEN (' + when + ') ' : '') +
          'EXECUTE FUNCTION ' +
          name +
          '()',
      );
    } else
      await q.rows(
        'CREATE TRIGGER ' +
          name +
          ' AFTER ' +
          op +
          ' ON ' +
          table +
          (when ? ' WHEN ' + when : '') +
          ' BEGIN ' +
          body +
          ' END',
      );
  }
  if (!installed) {
    await q.rows('INSERT INTO storage_cases(run) SELECT id FROM runs');
    await trigger(
      'meter_run_new',
      'runs',
      'INSERT',
      'INSERT INTO storage_cases(run) VALUES(NEW.id);',
    );
    await trigger(
      'meter_run_drop',
      'runs',
      'DELETE',
      `
    DELETE FROM storage_scan WHERE run=OLD.id;
    DELETE FROM storage_units WHERE run=OLD.id;
    DELETE FROM storage_cases WHERE run=OLD.id;`,
    );
    for (const [op, delta, run] of [
      ['INSERT', 'NEW.bytes', 'NEW.run'],
      ['UPDATE', 'NEW.bytes-OLD.bytes', 'NEW.run'],
      ['DELETE', '-OLD.bytes', 'OLD.run'],
    ]) {
      await trigger(
        'meter_total_' + op.toLowerCase(),
        'storage_units',
        op,
        `
      UPDATE storage_policy SET used=used+(${delta}) WHERE id=1;
      UPDATE storage_cases SET used=used+(${delta}) WHERE run=${run};`,
      );
    }
  }
  if (!scenarioInstalled) {
    const scenarioKinds = meters
      .filter((m) => m.name.startsWith('sim'))
      .map((m) => "'" + m.name + "'")
      .join(',');
    await q.rows(
      'UPDATE storage_cases SET scenario_used=COALESCE((SELECT SUM(bytes) FROM storage_units WHERE run=storage_cases.run AND kind IN (' +
        scenarioKinds +
        ')),0)',
    );
    for (const [op, delta, ref] of [
      ['INSERT', 'NEW.bytes', 'NEW'],
      ['UPDATE', 'NEW.bytes-OLD.bytes', 'NEW'],
      ['DELETE', '-OLD.bytes', 'OLD'],
    ]) {
      await trigger(
        'scenario_total_' + op.toLowerCase(),
        'storage_units',
        op,
        'UPDATE storage_cases SET scenario_used=scenario_used+(' +
          delta +
          ') WHERE run=' +
          ref +
          '.run;',
        ref + '.kind IN (' + scenarioKinds + ')',
      );
    }
    const legacy =
      "SELECT s.id FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE s.status IN ('queued','running') AND s.prefix IS NULL AND s.target IS NULL AND s.settings IS NULL AND " +
      jsonText(dialect, 'v.coverage', 'automatic', 'reason') +
      ' IS NOT NULL';
    await q.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE sim IN (' + legacy + ')');
    await q.rows(
      "UPDATE simulations SET status='paused',error='Ancienne reconstitution automatique. Reprise à votre demande.' WHERE id IN (" +
        legacy +
        ')',
    );
  }
  const lock = pg ? ' FOR UPDATE' : '';
  for (const m of meters) {
    const scenario = m.name.startsWith('sim');
    if (installed && (scenarioInstalled || !scenario)) {
      if (!['branch_updates','branch_coverage','branch_pending_choices','node_tags','event_discoveries','receipt_discoveries','superseded_proofs'].includes(m.name)) continue;
      const installedMeter = await q.rows(pg
        ? "SELECT 1 FROM pg_trigger WHERE tgname=$1 AND tgrelid=to_regclass($2)"
        : "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=$1 AND tbl_name=$2",
        ['meter_' + m.name + '_insert', m.name]);
      if (installedMeter.length) continue;
    }
    const cols =
      m.owner === 'run'
        ? 'id AS run,id AS owner FROM runs'
        : m.owner === 'version'
          ? 'run,id AS owner FROM sim_versions'
          : 'v.run,s.id AS owner FROM simulations s JOIN sim_versions v ON v.id=s.version';
    if (!installed || m.name.startsWith('branch_') || m.name === 'node_tags')
      await q.rows(
        'INSERT INTO storage_scan(kind,run,owner) SELECT $1,r.run,r.owner FROM (SELECT ' +
          cols +
          ') r WHERE EXISTS(SELECT 1 FROM ' +
          m.name +
          ' t WHERE t.' +
          m.owner +
          '=r.owner)',
        [m.name],
      );
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = op === 'DELETE' ? 'OLD' : 'NEW';
      const owner = row + '.' + m.owner,
        kind = "'" + m.name + "'",
        unit = 'kind=' + kind + ' AND owner=' + owner;
      const run = runOwner(m, owner);
      const delta =
        op === 'DELETE'
          ? '-' + weight(m, 'OLD.')
          : op === 'INSERT'
            ? weight(m, 'NEW.')
            : '(' + weight(m, 'NEW.') + '-' + weight(m, 'OLD.') + ')';
      const raise = (condition: string, reason: string) =>
        pg
          ? `IF ${condition} THEN RAISE EXCEPTION 'storage/${reason}/%', ${run}; END IF;`
          : `SELECT CASE WHEN ${condition} THEN RAISE(ABORT,'storage/${reason}/'||${run}) END;`;
      let body = '';
      if (op !== 'DELETE') {
        // The global row serializes reservations across cases and connections. An exception rolls back the entire batch.
        if (pg) body += 'PERFORM id FROM storage_policy WHERE id=1' + lock + ';';
        const clock = pg
          ? 'EXTRACT(EPOCH FROM clock_timestamp())*1000'
          : "CAST(strftime('%s','now') AS BIGINT)*1000";
        let positive = delta + '>0 AND ';
        // Purging needs a small suppression record even when the case is already full.
        if (m.name === 'branch_nodes')
          positive +=
            "NOT EXISTS (SELECT 1 FROM branch_actions WHERE run=NEW.run AND id=NEW.batch AND kind='purge') AND ";
        if (m.name === 'branch_actions') positive += "NEW.kind<>'purge' AND ";
        body += raise(positive + 'EXISTS(SELECT 1 FROM storage_scan LIMIT 1)', 'inventory');
        if (scenario) {
          // A scenario page that cannot fit must leave the remaining capacity for collection.
          const caseLimit = 'COALESCE(c.cap,p.case_cap)';
          const scenarioFull = `EXISTS (
            SELECT 1 FROM storage_cases c JOIN storage_policy p ON p.id=1
            WHERE c.run=${run} AND c.blocked='' AND c.used<${caseLimit}
            AND p.used+p.files<p.cap AND (p.db_free IS NULL OR p.db_free>p.reserve)
            AND (c.scenario_used+${delta}>${caseLimit}/2 OR c.used+${delta}>${caseLimit})
          )`;
          body += raise(positive + scenarioFull, 'scenario');
        }
        const caseTest =
          m.name === 'case_exports'
            ? ''
            : "c.blocked<>'' OR c.used+" + delta + '>COALESCE(c.cap,p.case_cap) OR ';
        // Terminal export metadata can be recorded when a reservation exhausts the instance budget.
        // The large output itself is restricted by its independent on-disk reservation.
        const gate = m.name === 'case_exports' && op === 'UPDATE' ? 'FALSE AND ' : positive;
        const overBudget = `EXISTS (
          SELECT 1 FROM storage_cases c JOIN storage_policy p ON p.id=1 WHERE c.run=${run}
          AND (${caseTest}
            (p.probe_required=1 AND (p.db_free IS NULL OR p.measured+${probeLifetime}<${clock}))
            OR p.used+p.files+${delta}>p.cap
            OR (p.db_free IS NOT NULL AND p.db_free-p.reserve
                -COALESCE((SELECT SUM(bytes) FROM storage_files WHERE updated>0),0)
                <CASE WHEN p.used+${delta}>p.baseline THEN p.used+${delta}-p.baseline ELSE 0 END)
          )
        )`;
        body += raise(gate + overBudget, 'capacity');
      }
      body += "UPDATE storage_scan SET cursor='[]',bytes=0 WHERE " + unit + ';';
      if (op === 'DELETE')
        body += 'UPDATE storage_units SET bytes=bytes+(' + delta + ') WHERE ' + unit + ';';
      else
        body += `INSERT INTO storage_units(kind,owner,run,bytes) SELECT ${kind},${owner},${run},${delta} WHERE ${run} IS NOT NULL AND NOT EXISTS(SELECT 1 FROM storage_scan WHERE ${unit}) ON CONFLICT(kind,owner) DO UPDATE SET bytes=storage_units.bytes+excluded.bytes;`;
      if (installed)
        await q.rows(
          'DROP TRIGGER IF EXISTS meter_' +
            m.name +
            '_' +
            op.toLowerCase() +
            (pg ? ' ON ' + m.name : ''),
        );
      await trigger(
        'meter_' + m.name + '_' + op.toLowerCase(),
        m.name,
        op === 'UPDATE' ? 'UPDATE OF ' + m.fields.join(',') : op,
        body,
        op === 'UPDATE' ? delta + '<>0' : '',
      );
    }
  }
}

import { atlasId } from '../../packages/core/projects.ts';
import { preserveProof } from './project-forks.ts';
import { createHash } from 'node:crypto';
import type { Relation } from '../../packages/core/model.ts';
import type { Conn, Store } from './sql.ts';

/** Keep the indexed point membership small. The source document is immutable and shared. */
export async function internEvidence(q: Conn, project: string, data: string) {
  const id = project + '/' + createHash('sha256').update(data).digest('hex');
  // Hold the existing row until this transaction attaches its membership.
  await q.rows(
    'INSERT INTO project_documents(id,project,data) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET refs=project_documents.refs',
    [id, project, data],
  );
  return id;
}
export function eventIndex(e: Relation) {
  const proof = (p: Relation['proof']) => {
    const raw = p.raw as { programId?: string; parsed?: { type?: string } } | null;
    return {
      ...p,
      raw:
        raw?.programId || raw?.parsed?.type
          ? { programId: raw.programId, parsed: { type: raw.parsed?.type } }
          : undefined,
    };
  };
  return JSON.stringify({
    ...e,
    proof: proof(e.proof),
    counterpart: e.counterpart && proof(e.counterpart),
  });
}
export async function evidenceFields(q: Conn, run: string, e: Relation, project?: string | null) {
  if (project === undefined)
    project = (await q.rows('SELECT project FROM runs WHERE id=$1', [run]))[0]?.project;
  const data = JSON.stringify(e);
  return project
    ? { payload: eventIndex(e), fact: await internEvidence(q, project, data) }
    : { payload: data, fact: null };
}
export async function storeReceipt(
  q: Conn,
  run: string,
  chain: string,
  tx: string,
  data: string,
  project?: string,
) {
  const [owner] = await q.rows('SELECT role,project FROM runs WHERE id=$1', [run]);
  const primary = owner?.role === 'primary';
  if (primary || owner?.role === 'atlas') project = owner.project;
  const target = primary ? atlasId(project!) : run;
  const canonical = primary || owner?.role === 'atlas';
  const fact = project ? await internEvidence(q, project, data) : null;
  const values = [target, chain, tx, fact ? '' : data, fact];
  const insert = 'INSERT INTO receipts(run,chain,tx,data,fact) VALUES($1,$2,$3,$4,$5) ';
  if (canonical) {
    const inserted = await q.rows(insert + 'ON CONFLICT DO NOTHING RETURNING tx', values);
    let changed = inserted.length > 0;
    if (!changed) {
      const [old] = await q.rows(
        'SELECT r.fact,d.data FROM receipts r JOIN project_documents d ON d.id=r.fact WHERE r.run=$1 AND r.chain=$2 AND r.tx=$3',
        [target, chain, tx],
      );
      if (old && old.fact !== fact) {
        const previous = JSON.parse(old.data).proof?.blockHash, next = JSON.parse(data).proof?.blockHash;
        const key = chain + ':tx:' + tx;
        if (previous && next && previous !== next) {
          await preserveProof(q, target, 'receipt', key, data);
          await q.rows('DELETE FROM project_documents WHERE id=$1 AND refs=0', [fact]);
          return false;
        }
        const updated = await q.rows(
          'UPDATE receipts SET fact=$4 WHERE run=$1 AND chain=$2 AND tx=$3 AND fact=$5 RETURNING tx',
          [target, chain, tx, fact, old.fact],
        );
        changed = updated.length > 0;
        if (changed) await preserveProof(q, target, 'receipt', key, old.data);
        else await q.rows('DELETE FROM project_documents WHERE id=$1 AND refs=0', [fact]);
      }
    }
    if (changed) await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [target]);
  } else {
    await q.rows(insert + `ON CONFLICT(run,chain,tx) DO UPDATE SET data=excluded.data,fact=excluded.fact
      WHERE receipts.fact IS DISTINCT FROM excluded.fact OR receipts.data<>excluded.data`, values);
  }
  if (primary) await q.rows(
    'INSERT INTO receipt_discoveries(run,atlas,chain,tx) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [run, target, chain, tx],
  );
  return true;
}
export const eventCols = 'run,id,a,b,kind,asset,amount,ts,height,tx,position';
export async function installProjectStorage(q: Conn, dialect: Store['dialect'], archive: boolean) {
  const pg = dialect === 'pg';
  await q.rows(
    'CREATE TABLE IF NOT EXISTS project_documents(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),data TEXT NOT NULL,refs INTEGER NOT NULL DEFAULT 0)',
  );
  await q.rows(
    'CREATE TABLE IF NOT EXISTS project_history(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, project TEXT NOT NULL REFERENCES projects(id), key TEXT NOT NULL, data TEXT NOT NULL, fact TEXT REFERENCES project_documents(id), PRIMARY KEY(project,key))',
  );
  await q.rows('CREATE INDEX IF NOT EXISTS project_history_run ON project_history(run)');
  await q.rows(
    'CREATE TABLE IF NOT EXISTS project_fetches(project TEXT NOT NULL REFERENCES projects(id),key TEXT NOT NULL,token TEXT NOT NULL,expires BIGINT NOT NULL,PRIMARY KEY(project,key))',
  );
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
        'CREATE OR REPLACE TRIGGER ' +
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
        'CREATE TRIGGER IF NOT EXISTS ' +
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
  await q.rows(
    'CREATE TABLE IF NOT EXISTS project_entities(project TEXT NOT NULL REFERENCES projects(id),id TEXT NOT NULL,chain TEXT NOT NULL,value TEXT NOT NULL,type TEXT NOT NULL,label TEXT,refs BIGINT NOT NULL,PRIMARY KEY(project,id))',
  );
  const projectColumns = await q.rows(pg
    ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='projects'"
    : 'PRAGMA table_info(projects)');
  if (!projectColumns.some(c => c.name === 'membership_revision'))
    await q.rows('ALTER TABLE projects ADD COLUMN membership_revision BIGINT NOT NULL DEFAULT 0');
  if (!projectColumns.some(c => c.name === 'layout_revision'))
    await q.rows('ALTER TABLE projects ADD COLUMN layout_revision BIGINT NOT NULL DEFAULT 0');
  await q.rows(`CREATE TABLE IF NOT EXISTS project_positions(project TEXT NOT NULL,node TEXT NOT NULL,mode TEXT NOT NULL,
    x DOUBLE PRECISION NOT NULL,y DOUBLE PRECISION NOT NULL,z DOUBLE PRECISION NOT NULL,
    PRIMARY KEY(project,node,mode),FOREIGN KEY(project,node) REFERENCES project_entities(project,id) ON DELETE CASCADE)`);
  const nodeCols = await q.rows(
    pg
      ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='nodes'"
      : 'PRAGMA table_info(nodes)',
  );
  if (!nodeCols.some((c) => c.name === 'project'))
    await q.rows('ALTER TABLE nodes ADD COLUMN project TEXT REFERENCES projects(id)');
  await q.rows(
    'CREATE INDEX IF NOT EXISTS nodes_project_entity ON nodes(project,id) WHERE project IS NOT NULL',
  );
  await trigger(
    'node_entity_added',
    'nodes',
    'INSERT',
    `INSERT INTO project_entities(project,id,chain,value,type,label,refs)
    VALUES(NEW.project,NEW.id,NEW.chain,NEW.value,NEW.type,NEW.label,1) ON CONFLICT(project,id) DO UPDATE SET
    refs=project_entities.refs+1,type=CASE WHEN excluded.type='contract' THEN excluded.type ELSE project_entities.type END,
    label=COALESCE(project_entities.label,excluded.label);`,
    'NEW.project IS NOT NULL',
  );
  await trigger(
    'node_entity_classified',
    'nodes',
    'UPDATE OF type,label',
    `UPDATE project_entities SET
    type=CASE WHEN NEW.type='contract' THEN NEW.type ELSE type END,label=COALESCE(NEW.label,label)
    WHERE project=NEW.project AND id=NEW.id;`,
    'NEW.project IS NOT NULL',
  );
  await trigger(
    'node_entity_removed',
    'nodes',
    'DELETE',
    `UPDATE project_entities SET refs=refs-1 WHERE project=OLD.project AND id=OLD.id;
    DELETE FROM project_entities WHERE project=OLD.project AND id=OLD.id AND refs=0;`,
    'OLD.project IS NOT NULL',
  );
  for (const table of ['events', 'receipts', 'project_history']) {
    const cols = await q.rows(
      pg
        ? 'SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=$1'
        : 'PRAGMA table_info(' + table + ')',
      pg ? [table] : [],
    );
    if (!cols.some((c) => c.name === 'fact'))
      await q.rows(
        'ALTER TABLE ' + table + ' ADD COLUMN fact TEXT REFERENCES project_documents(id)',
      );
    await q.rows(
      'CREATE INDEX IF NOT EXISTS ' + table + '_fact ON ' + table + '(fact) WHERE fact IS NOT NULL',
    );
    const plus = 'UPDATE project_documents SET refs=refs+1 WHERE id=NEW.fact;';
    const minus =
      'UPDATE project_documents SET refs=refs-1 WHERE id=OLD.fact; DELETE FROM project_documents WHERE id=OLD.fact AND refs=0;';
    await trigger(table + '_fact_add', table, 'INSERT', plus, 'NEW.fact IS NOT NULL');
    await trigger(table + '_fact_drop', table, 'DELETE', minus, 'OLD.fact IS NOT NULL');
    await trigger(
      table + '_fact_change',
      table,
      'UPDATE OF fact',
      plus + minus,
      'OLD.fact IS DISTINCT FROM NEW.fact',
    );
  }
  const view = pg ? 'CREATE OR REPLACE VIEW ' : 'CREATE VIEW IF NOT EXISTS ';
  // Keep the investigator's choice through a fork. Only an observed membership makes it visible.
  await q.rows(view + 'node_tag_records AS SELECT t.run,t.run AS point,t.node,t.title,t.foreground,t.background,t.lookup FROM node_tags t JOIN nodes n ON n.run=t.run AND n.id=t.node');
  await q.rows(
    view +
      'node_records AS SELECT n.run,n.id,n.chain,n.value,COALESCE(p.type,n.type) AS type,COALESCE(p.label,n.label) AS label,n.depth,n.parent,n.via,n.map_order FROM nodes n LEFT JOIN project_entities p ON p.project=n.project AND p.id=n.id',
  );
  await q.rows(
    view +
      'event_records AS SELECT ' +
      eventCols
        .split(',')
        .map((c) => 'e.' + c)
        .join(',') +
      ',COALESCE(d.data,e.payload) AS payload FROM events e LEFT JOIN project_documents d ON d.id=e.fact',
  );
  await q.rows(
    view +
      'receipt_records AS SELECT r.run,r.chain,r.tx,COALESCE(d.data,r.data) AS data FROM receipts r LEFT JOIN project_documents d ON d.id=r.fact',
  );
  if (archive) return;
  await trigger('standalone_mark_removed','nodes','DELETE','DELETE FROM highlights WHERE run=OLD.run AND node=OLD.id;','OLD.project IS NULL');
  for (const [name, op, row, condition] of [
    ['added', 'INSERT', 'NEW', "NEW.status<>'deleting'"],
    ['removed', 'DELETE', 'OLD', "OLD.status<>'deleting'"],
    ['visibility', 'UPDATE OF status', 'NEW', "(NEW.status='deleting')<>(OLD.status='deleting')"],
  ]) {
    await trigger('project_member_' + name, 'runs', op,
      'UPDATE projects SET membership_revision=membership_revision+1 WHERE id=' + row + '.project;',
      row + '.project IS NOT NULL AND ' + condition);
  }
  await trigger(
    'project_meter_new',
    'projects',
    'INSERT',
    'INSERT INTO storage_cases(run) VALUES(NEW.id);',
  );
  await trigger(
    'project_meter_drop',
    'projects',
    'DELETE',
    'DELETE FROM storage_units WHERE run=OLD.id; DELETE FROM storage_cases WHERE run=OLD.id;',
  );
  for (const [t, col] of [
    ['project_documents', 'id'],
    ['project_history', 'key'],
    ['project_entities', 'id'],
    ['project_positions', 'node'],
  ]) {
    const size = (r: string) =>
      t === 'project_positions' ? '88+octet_length(' + r + '.node)' : t === 'project_entities'
        ? '64+octet_length(' + r + '.value)+octet_length(' + r + '.id)'
        : '64+octet_length(' + r + '.data)+octet_length(' + r + '.' + col + ')';
    await trigger(
      t + '_meter_add',
      t,
      'INSERT',
      `INSERT INTO storage_units(kind,owner,run,bytes) VALUES('${t}',NEW.project,NEW.project,${size('NEW')})
      ON CONFLICT(kind,owner) DO UPDATE SET bytes=storage_units.bytes+excluded.bytes;`,
    );
    await trigger(
      t + '_meter_drop',
      t,
      'DELETE',
      `UPDATE storage_units SET bytes=bytes-(${size('OLD')}) WHERE kind='${t}' AND owner=OLD.project;`,
    );
  }
  await trigger(
    'project_point_charge',
    'storage_cases',
    'UPDATE OF used',
    'UPDATE storage_cases SET used=used+(NEW.used-OLD.used) WHERE run=(SELECT project FROM runs WHERE id=NEW.run);',
    "NEW.used<>OLD.used AND OLD.blocked<>'deleting'",
  );
  const above =
    'EXISTS(SELECT 1 FROM projects pr JOIN storage_policy p ON p.id=1 WHERE pr.id=NEW.run AND (NEW.used>COALESCE(NEW.cap,p.case_cap) OR p.used+p.files>p.cap))';
  await trigger(
    'project_meter_limit',
    'storage_cases',
    'UPDATE OF used',
    pg
      ? 'IF ' + above + " THEN RAISE EXCEPTION 'storage/capacity/%', NEW.run; END IF;"
      : 'SELECT CASE WHEN ' + above + " THEN RAISE(ABORT,'storage/capacity/'||NEW.run) END;",
    'NEW.used>OLD.used',
  );
}

import { defaults, type Vertex, type Anchor, type Chain } from '../../packages/core/model.ts';
import { atlasId } from '../../packages/core/projects.ts';
import type { Conn, Store } from './sql.ts';

export const discoverySchema = [
  `CREATE TABLE IF NOT EXISTS event_discoveries(
    run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,atlas TEXT NOT NULL,id TEXT NOT NULL,
    PRIMARY KEY(run,id),FOREIGN KEY(atlas,id) REFERENCES events(run,id) ON DELETE CASCADE)`,
  'CREATE INDEX IF NOT EXISTS event_discovery_sources ON event_discoveries(atlas,id,run)',
  `CREATE TABLE IF NOT EXISTS receipt_discoveries(
    run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,atlas TEXT NOT NULL,chain TEXT NOT NULL,tx TEXT NOT NULL,
    PRIMARY KEY(run,chain,tx),FOREIGN KEY(atlas,chain,tx) REFERENCES receipts(run,chain,tx) ON DELETE CASCADE)`,
  'CREATE INDEX IF NOT EXISTS receipt_discovery_sources ON receipt_discoveries(atlas,chain,tx,run)',
  `CREATE TABLE IF NOT EXISTS superseded_proofs(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,entity TEXT NOT NULL,hash TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(run,kind,entity,hash))`,
];

/** The atlas owns an indexed storage partition. Jobs only belong to primary-node partitions. */
export async function createAtlas(q: Conn, project: string) {
  const id = atlasId(project);
  await q.rows(
    `INSERT INTO runs(id,project,name,root,settings,status,created,role)
    SELECT $2,id,name,$3,$4,'waiting',created,'atlas' FROM projects WHERE id=$1
    ON CONFLICT(id) DO NOTHING`,
    [project, id, JSON.stringify(emptyRoot), JSON.stringify(defaults)],
  );
  return id;
}

// Compatibility with the Run wire type. This value is never inserted as an entity or a seed.
export const emptyRoot: Vertex = { id: '', value: '', chain: 'btc', type: 'address' };
export async function installAtlas(q: Conn, dialect: Store['dialect']) {
  const pg = dialect === 'pg';
  const columns = await q.rows(
    pg
      ? "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='runs'"
      : 'PRAGMA table_info(runs)',
  );
  if (!columns.some((c) => c.name === 'role'))
    await q.rows("ALTER TABLE runs ADD COLUMN role TEXT NOT NULL DEFAULT 'legacy'");
  await q.rows('CREATE INDEX IF NOT EXISTS project_run_roles ON runs(project,role,status,id)');
  await q.rows('CREATE INDEX IF NOT EXISTS project_node_sources ON nodes(project,id,run)');
  await q.rows('CREATE INDEX IF NOT EXISTS project_path_proof ON nodes(project,via) WHERE via IS NOT NULL');
  await q.rows(`CREATE TABLE IF NOT EXISTS primary_nodes(
    project TEXT NOT NULL REFERENCES projects(id),node TEXT NOT NULL,run TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(project,node))`);
  await q.rows(`CREATE TABLE IF NOT EXISTS folders(
    id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,project TEXT NOT NULL REFERENCES projects(id),
    visible INTEGER NOT NULL DEFAULT 1,UNIQUE(project,id))`);
  await q.rows(`CREATE TABLE IF NOT EXISTS folder_nodes(
    project TEXT NOT NULL,folder TEXT NOT NULL,node TEXT NOT NULL,PRIMARY KEY(folder,node),
    FOREIGN KEY(project,folder) REFERENCES folders(project,id) ON DELETE CASCADE,
    FOREIGN KEY(project,node) REFERENCES primary_nodes(project,node) ON DELETE CASCADE)`);
  await q.rows(
    'CREATE INDEX IF NOT EXISTS folder_nodes_source ON folder_nodes(project,node,folder)',
  );
  // Every entry point (including watchdogs and replay releases) honours retirement inside its transaction.
  const retired =
    "NEW.status='running' AND EXISTS(SELECT 1 FROM primary_nodes WHERE run=NEW.id AND enabled=0)";
  if (pg) {
    await q.rows(`CREATE OR REPLACE FUNCTION prevent_retired_start() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${retired} THEN RAISE EXCEPTION 'Le statut principal a été retiré.'; END IF; RETURN NEW; END $$`);
    await q.rows(
      'CREATE OR REPLACE TRIGGER retired_start BEFORE UPDATE OF status ON runs FOR EACH ROW EXECUTE FUNCTION prevent_retired_start()',
    );
  } else
    await q.rows(`CREATE TRIGGER IF NOT EXISTS retired_start BEFORE UPDATE OF status ON runs WHEN ${retired}
    BEGIN SELECT RAISE(ABORT,'Le statut principal a été retiré.'); END`);
  const view = pg ? 'CREATE OR REPLACE VIEW ' : 'CREATE VIEW IF NOT EXISTS ';
  for (const [table, source, cols, join] of [
    [
      'events',
      'event_discoveries',
      'id a b kind asset amount ts height tx position payload fact',
      's.id=d.id',
    ],
    [
      'event_records',
      'event_discoveries',
      'id a b kind asset amount ts height tx position payload',
      's.id=d.id',
    ],
    ['receipts', 'receipt_discoveries', 'chain tx data fact', 's.chain=d.chain AND s.tx=d.tx'],
    ['receipt_records', 'receipt_discoveries', 'chain tx data', 's.chain=d.chain AND s.tx=d.tx'],
  ]) {
    const fields = cols
      .split(' ')
      .map((c) => 's.' + c)
      .join(',');
    await q.rows(
      view +
        'collection_' +
        table +
        ' AS SELECT s.run,' +
        fields +
        ' FROM ' +
        table +
        ' s UNION ALL SELECT d.run,' +
        fields +
        ' FROM ' +
        source +
        ' d JOIN ' +
        table +
        ' s ON s.run=d.atlas AND ' +
        join,
    );
  }
  const sources = (field: string) =>
    pg
      ? `string_agg(${field},',' ORDER BY ${field})`
      : `group_concat(${field},',' ORDER BY ${field})`;
  await q.rows(
    view +
      `atlas_node_records AS SELECT n.*,(SELECT ${sources('p.run')} FROM nodes m JOIN primary_nodes p ON p.run=m.run
    WHERE m.project=r.project AND m.id=n.id) AS point_ids FROM node_records n JOIN runs r ON r.id=n.run`,
  );
  await q.rows(
    view +
      `atlas_event_records AS SELECT e.*,(SELECT ${sources('s.run')} FROM event_discoveries s
    WHERE s.atlas=e.run AND s.id=e.id) AS point_ids FROM event_records e`,
  );
  for (const [table, cols] of [
    ['jobs', 'id node task depth state reason'],
    ['gaps', 'job node reason'],
  ]) {
    const fields = cols
      .split(' ')
      .map((c) => (c === 'id' || c === 'job' ? "p.run||'/'||m." + c + ' AS ' + c : 'm.' + c))
      .join(',');
    await q.rows(
      view +
        `atlas_${table} AS SELECT a.id AS run,p.run AS point,${fields} FROM primary_nodes p
      JOIN ${table} m ON m.run=p.run JOIN runs a ON a.project=p.project AND a.role='atlas' WHERE p.enabled=1`,
    );
  }
  for (const [alias, table, cols] of [
    ['atlas_highlights', 'highlights', 'color'],
    ['atlas_tags', 'node_tags', 'title,foreground,background,lookup'],
  ]) {
    const fields = cols
      .split(',')
      .map((c) => 'm.' + c)
      .join(',');
    await q.rows(
      view +
        `${alias} AS SELECT a.id AS run,f.id AS point,m.node,${fields} FROM folders f JOIN runs owner ON owner.id=f.id
      JOIN runs a ON a.project=f.project AND a.role='atlas' JOIN ${table} m ON m.run=f.id
      WHERE f.visible=1 AND owner.status<>'deleting'`,
    );
  }
}

export async function collectionAtlas(q: Conn, run: string) {
  const [p] = await q.rows('SELECT project FROM primary_nodes WHERE run=$1', [run]);
  return p ? atlasId(p.project) : undefined;
}

export async function updateAtlasAnchor(q: Conn, atlas: string, chain: Chain, anchor?: Anchor) {
  // A row lock also serialises collectors publishing anchors for different networks.
  const [current] = await q.rows(
    "UPDATE runs SET revision=revision WHERE id=$1 AND role='atlas' RETURNING anchors",
    [atlas],
  );
  if (!current) return;
  const anchors: Partial<Record<Chain, Anchor>> = JSON.parse(current.anchors);
  const old = anchors[chain];
  if (
    anchor &&
    old &&
    (old.height > anchor.height || (old.height === anchor.height && old.hash === anchor.hash))
  )
    return;
  if (anchor) anchors[chain] = anchor;
  else delete anchors[chain];
  await q.rows('UPDATE runs SET anchors=$2,revision=revision+1 WHERE id=$1', [
    atlas,
    JSON.stringify(anchors),
  ]);
}

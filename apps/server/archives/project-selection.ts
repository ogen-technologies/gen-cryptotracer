import { folderList } from '../project-folders.ts';
import { atlasId, type InvestigationFolder } from '../../../packages/core/projects.ts';
import { http } from '../case-reads.ts';
import { jsonText, receivedTransaction, type Conn, type Store } from '../sql.ts';

export interface ExportScope {
  folders?: string[];
  wholeMap?: boolean;
}
export interface SelectedProject {
  project: string;
  atlas: string;
  whole: boolean;
  folders: InvestigationFolder[];
  sources: { run: string; node: string; enabled: number }[];
}
export function selectedCoverage(raw: string, sources: { has(id: string): boolean }) {
  const coverage = JSON.parse(raw);
  if (!coverage.points) return raw;
  coverage.points = coverage.points.filter((point: { id: string }) => sources.has(point.id));
  return JSON.stringify(coverage);
}
export async function selectProject(
  q: Conn,
  project: string,
  input: ExportScope,
): Promise<SelectedProject> {
  const atlas = atlasId(project);
  if (!(await q.rows("SELECT 1 FROM runs WHERE id=$1 AND role='atlas'", [atlas])).length)
    throw http(404, 'Atlas introuvable.');
  if (input.wholeMap !== undefined && typeof input.wholeMap !== 'boolean')
    throw http(400, 'Sélection invalide.');
  const available = await folderList(q, project);
  if (
    input.folders !== undefined &&
    (!Array.isArray(input.folders) || input.folders.some((id) => typeof id !== 'string'))
  )
    throw http(400, 'Sélection de dossiers invalide.');
  const ids = new Set(input.folders ?? (input.wholeMap ? available.map((f) => f.id) : []));
  const folders = available.filter((f) => ids.has(f.id));
  if (folders.length !== ids.size) throw http(404, 'Dossier absent du projet.');
  if (!input.wholeMap && !folders.length)
    throw http(400, 'Choisissez les dossiers ou la carte entière.');
  const args = [project];
  const selectedRoots = input.wholeMap ? '' : ' AND node IN (SELECT node FROM folder_nodes WHERE project=$1 AND folder IN (' +
    folders.map((f) => '$' + args.push(f.id)).join(',') + '))';
  const sources = await q.rows<SelectedProject['sources'][number]>(
    'SELECT run,node,enabled FROM primary_nodes WHERE project=$1' + selectedRoots + ' ORDER BY node', args,
  );
  return { project, atlas, whole: !!input.wholeMap, folders, sources };
}

export function evidenceFilter(
  scope: SelectedProject,
  table: string,
  args: unknown[],
  dialect: Store['dialect'],
) {
  if (scope.whole) return '';
  const column: Record<string, string> = {
    nodes: 'id',
    node_records: 'id',
    project_positions: 'node',
    profile_snapshots: 'node',
    profile_assets: 'node',
    events: 'id',
    event_records: 'id',
    receipts: '(chain,tx)',
    receipt_records: '(chain,tx)',
  };
  if (table === 'superseded_proofs') {
    const ids = scope.folders.map((f) => '$' + args.push(f.id)).join(',') || 'NULL';
    const versions = 'SELECT id FROM sim_versions WHERE run IN (' + ids + ')';
    return ` AND ((kind='event' AND (entity,data) IN (SELECT id,payload FROM sim_events WHERE version IN (${versions})))
      OR (kind='receipt' AND (entity,data) IN (SELECT chain||':tx:'||tx,data FROM sim_receipts WHERE version IN (${versions}))))`;
  }
  const field = column[table];
  if (!field) return '';
  const bind = (v: unknown) => '$' + args.push(v);
  const folders = scope.folders.map((f) => bind(f.id)).join(',') || 'NULL';
  const primaries = scope.sources.map((p) => bind(p.run)).join(',') || 'NULL';
  const versions = 'SELECT id FROM sim_versions WHERE run IN (' + folders + ')';
  const atlas = bind(scope.atlas);
  const chain = jsonText(dialect, 'payload', 'proof', 'chain'),
    otherChain = jsonText(dialect, 'payload', 'counterpart', 'chain'),
    otherTx = jsonText(dialect, 'payload', 'counterpart', 'tx');
  // An annotated address selects that entity. An annotated transaction also selects its own
  // receipt and both legs of a bridge, without selecting the history of the participants.
  const selection = `WITH annotated(node) AS (
    SELECT node FROM notes WHERE run IN (${folders}) AND body<>''
    UNION SELECT node FROM highlights WHERE run IN (${folders})
    UNION SELECT node FROM node_tags WHERE run IN (${folders})
  ), annotated_tx AS (
    SELECT id,chain,value AS tx FROM nodes WHERE run=${atlas} AND type='transaction' AND id IN (SELECT node FROM annotated)
  ), event_ids(id) AS (
    SELECT id FROM event_discoveries WHERE run IN (${primaries})
    UNION SELECT id FROM sim_events WHERE version IN (${versions})
    UNION SELECT e.id FROM annotated_tx t JOIN events e ON e.run=${atlas} AND e.tx=t.tx AND ${chain}=t.chain
    UNION SELECT id FROM events WHERE run=${atlas} AND kind='bridge' AND ${receivedTransaction(dialect)} IN (SELECT id FROM annotated_tx)
  )`;
  if (table === 'events' || table === 'event_records')
    return ' AND id IN (' + selection + ' SELECT id FROM event_ids)';
  const selected = selection + `, chosen AS (
    SELECT a,b,asset,tx,payload FROM events WHERE run=${atlas} AND id IN (SELECT id FROM event_ids)
  ) `;
  const receipts = `SELECT chain,tx FROM receipt_discoveries WHERE run IN (${primaries}) UNION SELECT chain,tx FROM sim_receipts WHERE version IN (${versions})
    UNION SELECT chain,tx FROM annotated_tx UNION SELECT ${chain},tx FROM chosen
    UNION SELECT ${otherChain},${otherTx} FROM chosen WHERE ${otherTx} IS NOT NULL`;
  if (field === '(chain,tx)') return ' AND ' + field + ' IN (' + selected + receipts + ')';
  return (
    ' AND ' +
    field +
    ' IN (' +
    selected +
    `SELECT id FROM nodes WHERE run IN (${primaries}) UNION SELECT node FROM annotated
    UNION SELECT a FROM chosen UNION SELECT b FROM chosen UNION SELECT replace(asset,':',':account:') FROM chosen
    UNION SELECT ${chain}||':tx:'||tx FROM chosen
    UNION SELECT ${otherChain}||':tx:'||${otherTx} FROM chosen)`
  );
}
export async function projectPreview(q: Conn, dialect: Store['dialect'], s: SelectedProject) {
  const counts: Record<string, number> = {
    folders: s.folders.length,
    primaryNodes: s.sources.length,
  };
  for (const name of ['nodes', 'events', 'receipts']) {
    const args: unknown[] = [s.atlas];
    const [row] = await q.rows(
      'SELECT COUNT(*) AS n FROM ' +
        name +
        ' WHERE run=$1' +
        evidenceFilter(s, name, args, dialect),
      args,
    );
    counts[name] = Number(row.n);
  }
  const ids = s.folders.map((f) => f.id);
  counts.scenarios = ids.length
    ? Number(
        (
          await q.rows(
            'SELECT COUNT(*) AS n FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run IN (' +
              ids.map((_, i) => '$' + (i + 1)).join(',') +
              ')',
            ids,
          )
        )[0].n,
      )
    : 0;
  return counts;
}

/** Reserve space for the actual selection, including private calculation checkpoints. */
export async function projectExportBytes(q: Conn, dialect: Store['dialect'], s: SelectedProject) {
  if (s.whole) {
    const [row] = await q.rows('SELECT used FROM storage_cases WHERE run=$1', [s.project]);
    return Number(row.used);
  }
  const owners = [...s.sources.map((p) => p.run), ...s.folders.map((f) => f.id)];
  const slots = owners.map((_, i) => '$' + (i + 1)).join(',') || 'NULL';
  const [privateSize] = await q.rows(
    'SELECT COALESCE(SUM(used),0) AS bytes FROM storage_cases WHERE run IN (' + slots + ')',
    owners,
  );
  let bytes = Number(privateSize.bytes);
  const sizes: Record<string, string> = {
    node_records: '128+octet_length(id)+octet_length(value)+COALESCE(octet_length(label),0)',
    event_records: '256+2*octet_length(payload)',
    receipt_records: '128+octet_length(data)',
    profile_snapshots: '128+octet_length(data)',
    profile_assets: '128+octet_length(data)',
    superseded_proofs: '128+octet_length(data)',
    project_positions: '88+octet_length(node)',
  };
  for (const [table, size] of Object.entries(sizes)) {
    const positions = table === 'project_positions';
    const args: unknown[] = [positions ? s.project : s.atlas];
    const filter = evidenceFilter(s, table, args, dialect);
    const [r] = await q.rows(
      'SELECT COALESCE(SUM(' +
        size +
        '),0) AS bytes FROM ' +
        table +
        ' WHERE ' +
        (positions ? 'project' : 'run') +
        '=$1' +
        filter,
      args,
    );
    bytes += Number(r.bytes);
  }
  return bytes;
}

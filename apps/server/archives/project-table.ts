import { evidenceFilter, selectedCoverage, type SelectedProject } from './project-selection.ts';
import { csvEvent, csvHeader } from './event-csv.ts';
import { tables } from './tables.ts';
import type { Conn, Store, Row } from '../sql.ts';

export async function writeProjectTable(
  q: Conn,
  dialect: Store['dialect'],
  scope: SelectedProject,
  format: string,
  notes: boolean,
  push: (s: string) => Promise<void>,
) {
  async function* rows(
    table: string,
    columns: string | ((args: unknown[]) => string),
    where: string,
    values: unknown[],
    keys: string[],
    filter = false,
  ) {
    let last: unknown[] = [];
    for (;;) {
      const args = [...values];
      const fields = typeof columns === 'string' ? columns : columns(args);
      const subset = filter ? evidenceFilter(scope, table, args, dialect) : '';
      const after = last.length
        ? ' AND (' + keys.join(',') + ')>(' + last.map((v) => '$' + args.push(v)).join(',') + ')'
        : '';
      const page = await q.rows(
        'SELECT ' +
          fields +
          ' FROM ' +
          table +
          ' WHERE ' +
          where +
          subset +
          after +
          ' ORDER BY ' +
          keys.join(',') +
          ' LIMIT 512',
        args,
      );
      if (!page.length) return;
      yield* page;
      last = keys.map((k) => page.at(-1)![k]);
    }
  }
  const sourceIds = scope.sources.map((p) => p.run);
  const sourceSet = new Set(sourceIds);
  const eventArgs = [scope.atlas, ...sourceIds];
  const sourceSlots = sourceIds.map((_, i) => '$' + (i + 2)).join(',') || 'NULL';
  const aggregate =
    dialect === 'pg'
      ? "string_agg(d.run,',' ORDER BY d.run)"
      : "group_concat(d.run,',' ORDER BY d.run)";
  const discovered =
    '(SELECT ' +
    aggregate +
    ' FROM event_discoveries d WHERE d.atlas=event_records.run AND d.id=event_records.id AND d.run IN (' +
    sourceSlots +
    ')) AS sources';
  const events = () =>
    rows('event_records', 'id,payload,' + discovered, 'run=$1', eventArgs, ['id'], true);
  if (format === 'csv') {
    await push(csvHeader(true));
    for await (const row of events())
      await push(csvEvent(JSON.parse(row.payload), row.sources ?? ''));
    return;
  }
  const [project] = await q.rows('SELECT id,name,created FROM projects WHERE id=$1', [
    scope.project,
  ]);
  await push(
    '{"schema":3,"project":' +
      JSON.stringify(project) +
      ',"primaryNodes":' +
      JSON.stringify(scope.sources) +
      ',"folders":' +
      JSON.stringify(scope.folders),
  );
  async function section(
    name: string,
    data: AsyncIterable<Row>,
    decode: (r: Row) => unknown = (r) => r,
  ) {
    await push(',"' + name + '":[');
    let first = true;
    for await (const row of data) {
      await push((first ? '' : ',') + JSON.stringify(decode(row)));
      first = false;
    }
    await push(']');
  }
  await section('events', events(), (r) => ({
    ...JSON.parse(r.payload),
    pointIds: r.sources?.split(',') ?? [],
  }));
  await section(
    'nodes',
    rows(
      'node_records',
      (args) => {
        const fields = 'id,chain,value,type,label,depth,';
        if (scope.whole) return fields + 'parent,via';
        const contains = (table: string) => 'SELECT id FROM ' + table + ' WHERE run=$1' + evidenceFilter(scope, table, args, dialect);
        return fields + 'CASE WHEN parent IN (' + contains('nodes') + ') THEN parent END AS parent,' +
          'CASE WHEN via IN (' + contains('events') + ') THEN via END AS via';
      },
      'run=$1',
      [scope.atlas],
      ['id'],
      true,
    ), (r) => r.parent ? r : { ...r, via: null },
  );
  await section(
    'receipts',
    rows('receipt_records', 'chain,tx,data', 'run=$1', [scope.atlas], ['chain', 'tx'], true),
    (r) => ({ ...r, data: JSON.parse(r.data) }),
  );
  const sourceWhere = sourceIds.map((_, i) => '$' + (i + 1)).join(',') || 'NULL';
  await section(
    'discoveryPaths',
    rows('nodes', 'run,id,parent,via,depth', 'run IN (' + sourceWhere + ')', sourceIds, [
      'run',
      'id',
    ]),
  );
  await section(
    'receiptDiscoveries',
    rows('receipt_discoveries', 'run,chain,tx', 'run IN (' + sourceWhere + ')', sourceIds, [
      'run',
      'chain',
      'tx',
    ]),
  );
  await section(
    'supersededProofs',
    rows(
      'superseded_proofs',
      'kind,entity,hash,data',
      'run=$1',
      [scope.atlas],
      ['kind', 'entity', 'hash'],
      true,
    ),
    (r) => ({ ...r, data: JSON.parse(r.data) }),
  );
  await section(
    'positions',
    rows(
      'project_positions',
      'node,mode,x,y,z',
      'project=$1',
      [scope.project],
      ['node', 'mode'],
      true,
    ),
  );
  for (const name of ['profile_snapshots', 'profile_assets']) {
    const keys = name === 'profile_assets' ? ['node', 'id'] : ['node', 'part'];
    await section(
      name,
      rows(name, keys.join(',') + ',data', 'run=$1', [scope.atlas], keys, true),
      (r) => ({ ...r, data: JSON.parse(r.data) }),
    );
  }
  const folders = scope.folders.map((f) => f.id),
    slots = folders.map((_, i) => '$' + (i + 1)).join(',') || 'NULL';
  const versions = 'SELECT id FROM sim_versions WHERE run IN (' + slots + ')';
  for (const t of tables.filter(
    (t) =>
      t.name === 'simulations' ||
      ['sim_versions', 'sim_events', 'sim_receipts', 'sim_gaps', 'sim_results', 'sim_ranges', 'sim_examples'].includes(t.name) ||
      (notes && ['notes', 'node_tags', 'highlights'].includes(t.name)),
  )) {
    const where =
      t.owner === 'version'
        ? 'version IN (' + versions + ')'
        : t.owner === 'sim'
          ? 'sim IN (SELECT id FROM simulations WHERE version IN (' + versions + '))'
          : 'run IN (' + slots + ')';
    await section(
      t.name,
      rows(t.name, t.columns.join(','), where, folders, [...new Set([t.owner, ...t.keys])]),
      !scope.whole && t.name === 'sim_versions'
        ? (r) => ({ ...r, coverage: selectedCoverage(r.coverage, sourceSet) })
        : undefined,
    );
  }
  await push('}');
}

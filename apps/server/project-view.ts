import { ProjectScope, atlasId } from '../../packages/core/projects.ts';
import { involvement } from './inspection.ts';
import { getRun } from './case-store.ts';
import type { Run } from '../../packages/core/model.ts';
import type { Conn, RecordKey, Row, Store } from './sql.ts';

const scopedTables: Record<string, [string, string, string?]> = {
  nodes: ['id', 'id chain value type label depth parent via map_order', 'depth,'],
  node_records: ['id', 'id chain value type label depth parent via map_order', 'depth,'],
  events: ['id', 'id a b kind asset amount ts height tx position payload'],
  event_records: ['id', 'id a b kind asset amount ts height tx position payload'],
  receipts: ['chain tx', 'chain tx data'],
  receipt_records: ['chain tx', 'chain tx data'],
  highlights: ['node', 'node color'],
  node_tag_records: ['node', 'point node title foreground background lookup'],
  notes: ['node', 'node body'],
  exploration_seeds: ['node', 'node vertex active'],
  profile_snapshots: ['node part', 'node part observed data', 'observed DESC,'],
  profile_assets: ['node id', 'node id priority lookup data'],
  profile_requests: [
    'node part',
    'node part state requested finished retry_at issues token wake',
    "CASE WHEN state IN ('queued','running') THEN 0 ELSE 1 END,requested DESC,",
  ],
  gaps: ['node reason', 'job node reason'],
  jobs: ['id', 'id node task depth state reason'],
};

/** Present authorized point memberships as one read-only case to the existing query engines. */
export function projectConnection(
  q: Conn,
  dialect: Store['dialect'],
  scope: ProjectScope,
  key?: RecordKey,
): Conn {
  if (scope.whole && scope.active === atlasId(scope.project)) {
    const aliases: Record<string,string> = {node_records:'atlas_node_records',event_records:'atlas_event_records',
      highlights:'atlas_highlights',node_tag_records:'atlas_tags',jobs:'atlas_jobs',gaps:'atlas_gaps'};
    return {durableAtlas:true,rows: (sql,args)=>q.rows(sql.replace(/\b(FROM|JOIN)\s+(\w+)\b/gi,
      (match,op,name)=>aliases[name] ? op+' '+aliases[name] : match),args)};
  }
  if (scope.ids.length === 1)
    return scope.whole ? { atlasPoint: scope.active, rows: (sql, args) => q.rows(sql, args) } : q;
  const subject = key && 'node' in key ? key.node : undefined;
  let cachedRun: Promise<Run | undefined> | undefined;
  const conn: Conn = {
    projectMap: scope.whole,
    forRecord: scope.whole ? (record) => projectConnection(q, dialect, scope, record) : undefined,
    recordRevision: async () => {
      const slots = scope.ids.map((_, i) => '$' + (i + 1)).join(',');
      return Number(
        (
          await q.rows(
            'SELECT SUM(revision) AS rev FROM runs WHERE id IN (' + slots + ')',
            scope.ids,
          )
        )[0].rev,
      );
    },
    scopeRun: () =>
      (cachedRun ??= (async () => {
        const active = await getRun(q, scope.active, false);
        if (!active) return;
        const bind = scope.ids.map((_, i) => '$' + (i + 1)).join(',');
        const [row] = await q.rows(
          `SELECT SUM(revision) AS revision,SUM(graph_revision) AS graph_revision,
        SUM(structure_revision) AS structure_revision,SUM(marks_revision) AS marks_revision,
        (SELECT COUNT(DISTINCT id) FROM nodes WHERE run IN (${bind})) AS nodes,
        (SELECT COUNT(DISTINCT id) FROM events WHERE run IN (${bind})) AS events FROM runs WHERE id IN (${bind})`,
          scope.ids,
        );
        return {
          ...active,
          atlasMulti: scope.whole,
          revision: Number(row.revision),
          graphRevision: Number(row.graph_revision),
          structureRevision: Number(row.structure_revision),
          marksRevision: Number(row.marks_revision),
          nodes: Number(row.nodes),
          events: Number(row.events),
        };
      })()),
    rows<T extends Row>(sql: string, values: any[] = []) {
      if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw Error('Lecture seule.');
      const args = [...values];
      const bindings = scope.ids.map((id) => '$' + args.push(id));
      const active = 'CAST(' + bindings[0] + ' AS TEXT)';
      const defs = new Map<string, string>();
      const bind = (value: string | number) => '$' + args.push(value);
      // Start each role at its (run, endpoint/transaction/asset) index. Deduplicate only matching events.
      function subjectEvents() {
        if (!defs.has('subject_events')) {
          const role = involvement(subject!, bind, dialect);
          defs.set(
            'subject_events',
            'subject_events AS MATERIALIZED (' +
              role.matches
                .map(
                  (predicate) =>
                    'SELECT run,id FROM events WHERE run IN (' + bindings + ') AND ' + predicate,
                )
                .join(' UNION ALL ') +
              ')',
          );
        }
        return ' AND (run,id) IN (SELECT run,id FROM subject_events)';
      }
      function subjectFilter(table: string) {
        if (table === 'event_records' && key && 'event' in key) return ' AND id=' + bind(key.event);
        if (table === 'receipt_records' && key && 'tx' in key)
          return ' AND chain=' + bind(key.chain) + ' AND tx=' + bind(key.tx);
        if (!subject) return '';
        if (table === 'events' || table === 'event_records') return subjectEvents();
        if (table === 'receipt_records') {
          const [chain, , ...tx] = subject.split(':');
          return ' AND chain=' + bind(chain) + ' AND tx=' + bind(tx.join(':'));
        }
        if (table === 'nodes' || table === 'node_records') {
          if (sql.includes('FROM peers p')) {
            const events = include('events');
            return ' AND id IN (SELECT a FROM ' + events + ' UNION SELECT b FROM ' + events + ')';
          }
          return ' AND id=' + bind(subject);
        }
        if (table === 'profile_snapshots' && sql.includes(' AS names ') && values.length > 1)
          return (
            ' AND node IN (' +
            values
              .slice(1)
              .map((_, i) => '$' + (i + 2))
              .join(',') +
            ')'
          );
        return ' AND node=' + bind(subject);
      }
      function include(table: string) {
        const alias = 'layer_' + table;
        if (defs.has(table)) return alias;
        if (table === 'highlights') {
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,run AS point,node,color FROM highlights WHERE run IN (${bindings.join(',')}))`,
          );
        } else if (table === 'node_tag_records') {
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,point,node,title,foreground,background,lookup
            FROM (SELECT t.run,t.run AS point,t.node,t.title,t.foreground,t.background,t.lookup FROM node_tags t
              WHERE t.run IN (${bindings}) AND EXISTS (SELECT 1 FROM nodes n WHERE n.run IN (${bindings}) AND n.id=t.node)) ranked)`,
          );
        } else if (table === 'jobs' || table === 'gaps') {
          // Queue identifiers are local to a point. Preserve both frontiers and the gap-to-job link.
          const columns =
            table === 'jobs'
              ? "run||'/'||id AS id,node,task,depth,state,reason"
              : "run||'/'||job AS job,node,reason";
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,run AS point,${columns} FROM ${table} WHERE run IN (${bindings.join(',')}))`,
          );
        } else if (table === 'notes') {
          defs.set(
            table,
            `${alias} AS (SELECT run,node,body FROM notes WHERE run IN (${bindings.join(',')}) AND run=${active})`,
          );
        } else if (table === 'branch_nodes') {
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,node,MIN(batch) AS batch FROM branch_nodes
            WHERE run IN (${bindings.join(',')}) GROUP BY node HAVING COUNT(*)=${bindings.length})`,
          );
        } else if (table === 'profile_assets') {
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,a.node,a.id,a.priority,a.lookup,a.data FROM profile_assets a JOIN
            (SELECT s.run,s.node,ROW_NUMBER() OVER (PARTITION BY s.node ORDER BY s.observed DESC,CASE WHEN s.run=${active} THEN 0 ELSE 1 END,s.run) AS rank
            FROM profile_snapshots s WHERE s.part='assets' AND s.run IN (${bindings.join(',')})${subjectFilter('profile_assets')}) latest
            ON latest.rank=1 AND latest.run=a.run AND latest.node=a.node)`,
          );
        } else if (table === 'event_records' || table === 'receipt_records') {
          // Rank only indexed memberships. Hydrate the winning document after the page/filter.
          const event = table === 'event_records',
            source = event ? 'events' : 'receipts';
          const columns = scopedTables[table][1].split(' '),
            field = event ? 'payload' : 'data';
          const key = event ? 'id' : 'chain,tx';
          const subjects = event
            ? (dialect === 'pg' ? "string_agg(run,',')" : "group_concat(run,',')") +
              ' OVER (PARTITION BY id) AS point_ids,'
            : '';
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,${columns
              .filter((c) => c !== field)
              .map((c) => 'm.' + c)
              .join(',')},
            COALESCE(d.data,m.${field}) AS ${field}${event ? ',winner.point_ids' : ''}
            FROM (SELECT run,${key},${subjects}ROW_NUMBER() OVER (PARTITION BY ${key}
              ORDER BY CASE WHEN run=${active} THEN 0 ELSE 1 END,run) AS rank FROM ${source}
              WHERE run IN (${bindings.join(',')})${subjectFilter(table)}) winner JOIN ${source} m ON m.run=winner.run
              AND ${key
                .split(',')
                .map((col) => 'm.' + col + '=winner.' + col)
                .join(' AND ')}
              LEFT JOIN project_documents d ON d.id=m.fact WHERE winner.rank=1)`,
          );
        } else if (table === 'atlas_dirty') {
          const events = include('events');
          defs.set(table, `${alias} AS (SELECT DISTINCT run,a,b FROM ${events})`);
        } else if (table.startsWith('atlas_')) {
          defs.set(
            table,
            `${alias} AS (SELECT * FROM ${table} WHERE run IN (${bindings.join(',')}) AND 1=0)`,
          );
        } else {
          const [key, cols, order = ''] = scopedTables[table];
          const keys = key.split(' ').join(','),
            columns = cols.split(' ').join(',');
          const home = scope.whole && (table === 'nodes' || table === 'node_records');
          const provenance = ['nodes', 'node_records', 'events'].includes(table);
          const members = ' FROM ' + table + ' m WHERE m.run IN (' + bindings.join(',') + ')' + subjectFilter(table);
          const priority = order + 'CASE WHEN m.run=' + active + ' THEN 0 ELSE 1 END,m.run';
          // DISTINCT ON lets PostgreSQL estimate the actual number of unique vertices and receipts.
          // Filtering ROW_NUMBER()=1 across nested projections made it plan joins for only one or two rows.
          if (dialect === 'pg') {
            const sources = provenance ? ",string_agg(m.run,',') OVER (PARTITION BY id) AS point_ids" : '';
            defs.set(table, `${alias} AS (SELECT DISTINCT ON (${keys}) ${active} AS run,${columns}${sources}${home ? ',m.run AS home_point' : ''}
              ${members} ORDER BY ${keys},${priority})`);
            return alias;
          }
          const sources = provenance ? "group_concat(m.run,',') OVER (PARTITION BY id) AS point_ids," : '';
          defs.set(
            table,
            `${alias} AS (SELECT ${active} AS run,${columns}${sources ? ',point_ids' : ''}${home ? ',home_point' : ''}
            FROM (SELECT ${columns},${home ? 'm.run AS home_point,' : ''}${sources}ROW_NUMBER() OVER (PARTITION BY ${keys}
            ORDER BY ${priority}) AS layer_rank ${members}) ranked WHERE layer_rank=1)`,
          );
        }
        return alias;
      }
      const rewritten = sql.replace(/\b(FROM|JOIN)\s+(\w+)\b/gi, (whole, op, table) =>
        Object.hasOwn(scopedTables, table) ||
        table === 'branch_nodes' ||
        /^(atlas_dirty|atlas_buckets|atlas_refs|atlas_counts|atlas_shared)$/.test(table)
          ? op + ' ' + include(table)
          : whole,
      );
      if (!defs.size) return q.rows<T>(sql, values);
      const prefix = [...defs.values()].join(', ');
      return q.rows<T>(
        /^\s*WITH\s/i.test(rewritten)
          ? rewritten.replace(/^(\s*WITH(?:\s+RECURSIVE)?\s+)/i, (start) => start + prefix + ', ')
          : 'WITH ' + prefix + ' ' + rewritten,
        args,
      );
    },
  };
  return conn;
}
export function projectView(db: Store, scope: ProjectScope): Store {
  const single = scope.ids.length === 1;
  if (single && !scope.whole) return db;
  const wrap = (q: Conn) => projectConnection(q, db.dialect, scope);
  return {
    dialect: db.dialect,
    durableAtlas: scope.whole && scope.active === atlasId(scope.project),
    atlasPoint: single && scope.active !== atlasId(scope.project) ? scope.active : undefined,
    forRecord: scope.whole && !single ? (key) => projectConnection(db, db.dialect, scope, key) : undefined,
    rows: (sql, args) => wrap(db).rows(sql, args),
    scopeRun: single ? undefined : () => db.snapshot((q) => wrap(q).scopeRun!()),
    atomic: () => Promise.reject(Error('Lecture seule.')),
    snapshot: (fn) => db.snapshot((q) => fn(wrap(q))),
    isolatedSnapshot: (fn) => (db.isolatedSnapshot ?? db.snapshot)((q) => fn(wrap(q))),
    close: async () => {},
  };
}

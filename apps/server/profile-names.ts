import { rankedNames, type ProfileSnapshot } from '../../packages/core/account-profile.ts';
import { accountIdentity, publicLabel, type PublicLabel } from '../../packages/core/labels.ts';
import { jsonText, type Conn, type Store } from './sql.ts';

type Dialect = Store['dialect'];
type NamedNode = { id: string; label?: string | null };

/** Project only inspected identities onto the returned nodes. No network I/O or per-node query. */
export async function applyAccountNames<T extends NamedNode>(
  q: Conn,
  dialect: Dialect,
  run: string,
  nodes: T[],
  profiles = true,
  { pageBounds, attributions }: {
    pageBounds?: readonly [string, string];
    attributions?: Map<string, PublicLabel>;
  } = {},
) {
  const wanted = new Set<string>();
  for (const n of nodes) {
    const documented = publicLabel(n);
    if (documented) attributions?.set(n.id, documented);
    if (n.label && n.label !== documented?.name) continue;
    if (documented) n.label = documented.name;
    if (profiles && n.id.includes(':account:') && (!documented || documented.kind))
      wanted.add(n.id);
  }
  if (!wanted.size) return nodes;
  const ids = [...wanted];
  const args = [run];
  let filter = '';
  if (ids.length <= 200) {
    filter = ' AND node IN (' + ids.map((id) => '$' + args.push(id)).join(',') + ')';
  } else if (pageBounds) {
    // The streamed page boundaries come from the database in its own collation order.
    args.push(...pageBounds);
    filter = ' AND node BETWEEN $2 AND $3';
  }
  const rows = await q.rows(
    'SELECT node,observed,' +
      jsonText(dialect, 'data', 'names') +
      " AS names FROM profile_snapshots WHERE run=$1 AND part='identity'" +
      filter,
    args,
  );
  const observed = new Map<string, string>();
  for (const row of rows) {
    if (!wanted.has(row.node) || !row.names) continue;
    const top = rankedNames(JSON.parse(row.names))[0];
    const { name, attribution } = accountIdentity(row.node, top, Number(row.observed));
    if (attribution) attributions?.set(row.node, attribution);
    if (name) observed.set(row.node, name);
  }
  for (const n of nodes) {
    const name = observed.get(n.id);
    if (name && (!n.label || n.label === publicLabel(n)?.name))
      n.label = name;
  }
  return nodes;
}

/** Search aliases in the sparse identity index once, including secondary names in old archives. */
export function matchingAccountNames(dialect: Dialect) {
  const names =
    dialect === 'pg'
      ? "jsonb_array_elements(s.data::jsonb->'names') f"
      : "json_each(s.data,'$.names') f";
  const value = dialect === 'pg' ? "f.value->>'value'" : "json_extract(f.value,'$.value')";
  return `SELECT s.node FROM profile_snapshots s CROSS JOIN ${names}
    WHERE s.run=$1 AND s.part='identity' AND LOWER(${value}) LIKE $2 ESCAPE '!'`;
}

/** Keep a dated observation only while its source could not be refreshed. */
export function retainUnverifiedFacts(current: ProfileSnapshot, previous: ProfileSnapshot) {
  for (const field of ['names', 'facts'] as const) {
    for (const old of previous[field]) {
      const sections = current.coverage.filter(
        (c) =>
          c.source === old.source &&
          (old.section ? c.label === old.section : field === 'facts' || c.names),
      );
      if (sections.length && sections.every((c) => c.state === 'covered')) continue;
      if (
        !current[field].some(
          (f) => f.source === old.source && f.label === old.label && f.value === old.value,
        )
      )
        current[field].push({ ...old, observedAt: old.observedAt ?? previous.observedAt });
    }
  }
}

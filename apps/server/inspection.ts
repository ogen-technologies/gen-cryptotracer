import { moneyFacts, periodMoneyFacts } from './atlas-facts.ts';
import { decodeCursor } from './chronology.ts';
import { assetPrecision } from '../../packages/core/money.ts';
import { sumUnits } from './sql.ts';
import { publicLabel } from '../../packages/core/labels.ts';
import { type Asset, type Evidence, type Kind, type Relation } from '../../packages/core/model.ts';
import {
  peerPageSize,
  type NodeProfile,
  type Page,
  type Peer,
  type Side,
} from '../../packages/core/inspection.ts';
import { asNode } from './map.ts';
import { pathTo } from './case-store.ts';
import { receivedTransaction, type Conn, type Store } from './sql.ts';

type Dialect = Store['dialect'];
type Bind = (value: string | number) => string;
function parameters(run: string) {
  const values: (string | number)[] = [run];
  const bind: Bind = (value) => '$' + values.push(value);
  return { values, bind };
}
// Every match is one stored event, even when the node plays several roles.
export function involvement(id: string, bind: Bind, dialect: Dialect) {
  const first = id.indexOf(':'),
    second = id.indexOf(':', first + 1);
  const chain = id.slice(0, first),
    category = id.slice(first + 1, second),
    value = id.slice(second + 1);
  const node = bind(id);
  const matches = ['a=' + node, 'b=' + node];
  if (category === 'tx') {
    matches.push('(tx=' + bind(value) + ' AND a LIKE ' + bind(chain + ':%') + ')');
    matches.push("(kind='bridge' AND " + receivedTransaction(dialect) + '=' + node + ')');
  } else if (category === 'account' && value !== 'native') {
    matches.push("(kind IN ('transfer','approval') AND asset=" + bind(chain + ':' + value) + ')');
  }
  return {
    node, matches,
    where: '(' + matches.join(' OR ') + ')',
    side: `CASE WHEN a=${node} AND b=${node} THEN 'self' WHEN b=${node} THEN 'in' WHEN a=${node} THEN 'out' ELSE 'context' END`,
  };
}
function observedTime(node: string, dialect: Dialect) {
  const field = (key: string) =>
    dialect === 'pg'
      ? "(payload::jsonb->'counterpart'->>'" + key + "')"
      : "json_extract(payload,'$.counterpart." + key + "')";
  return `CASE WHEN kind='bridge' AND ${node} LIKE (${field('chain')} || ':%')
    THEN COALESCE(CAST(${field('time')} AS BIGINT),ts) ELSE ts END`;
}

async function directWalletFacts(q: Conn, run: string, id: string) {
  if (q.projectMap) return false;
  const [chain, category, ...value] = id.split(':');
  if (
    category === 'tx' ||
    (await q.rows('SELECT 1 FROM atlas_dirty WHERE run=$1 LIMIT 1', [run])).length
  )
    return false;
  const asset = chain + ':' + value.join(':');
  if (
    category === 'account' &&
    value.join(':') !== 'native' &&
    (
      await q.rows(
        "SELECT 1 FROM events WHERE run=$1 AND asset=$2 AND kind IN ('transfer','approval') AND a<>$3 AND b<>$3 LIMIT 1",
        [run, asset, id],
      )
    ).length
  )
    return false;
  return !(
    await q.rows(
      "SELECT 1 FROM atlas_buckets WHERE run=$1 AND kind='bridge' AND (a=$2 OR b=$2) LIMIT 1",
      [run, id],
    )
  ).length;
}
export async function peerPage(
  q: Conn,
  dialect: Dialect,
  run: string,
  id: string,
  offset = 0,
  limit = peerPageSize,
  useFacts?: boolean,
): Promise<Page<Peer>> {
  const { values, bind } = parameters(run),
    scope = involvement(id, bind, dialect);
  const simple = useFacts ?? (await directWalletFacts(q, run, id));
  if (simple) {
    values.length = 2;
  }
  const sql = simple
    ? 'WITH peers AS (SELECT CASE WHEN a=$2 THEN b ELSE a END AS peer,SUM(n) AS hits FROM atlas_buckets WHERE run=$1 AND (a=$2 OR b=$2) AND a<>b GROUP BY CASE WHEN a=$2 THEN b ELSE a END) '
    : `WITH involved AS MATERIALIZED (SELECT a,b FROM events WHERE run=$1 AND ${scope.where}),
    endpoints AS (SELECT a AS peer FROM involved WHERE a<>${scope.node}
      UNION ALL SELECT b FROM involved WHERE b<>${scope.node} AND b<>a),
    peers AS (SELECT peer,COUNT(*) AS hits FROM endpoints GROUP BY peer) `;
  const joined = ' FROM peers p JOIN node_records n ON n.run=$1 AND n.id=p.peer';
  const rows = await q.rows(
    `${sql} SELECT n.*,p.hits,COUNT(*) OVER() AS total ${joined}
      ORDER BY p.hits DESC,n.id LIMIT ${bind(limit)} OFFSET ${bind(offset)}`,
    values,
  );
  let total = Number(rows[0]?.total || 0);
  if (!rows.length && (offset || !limit)) {
    const [count] = await q.rows(sql + 'SELECT COUNT(*) AS n' + joined, values.slice(0, -2));
    total = Number(count.n);
  }
  return { items: rows.map((r) => ({ node: asNode(r, q.atlasPoint), count: Number(r.hits) })), total };
}

async function volumes(q: Conn, dialect: Dialect, run: string, id: string) {
  const totals = new Map<
    string,
    {
      asset: Asset;
      in: bigint;
      out: bigint;
      gross: bigint;
      fees: bigint;
      unknown: number;
      known: number;
      sentUnknown: number;
      sentKnown: number;
    }
  >();
  const conflicts = new Set<string>();
  const pending = !q.projectMap && (await q.rows(
    'SELECT 1 FROM atlas_dirty WHERE run=$1 AND (a=$2 OR b=$2) LIMIT 1',[run,id])).length > 0;
  const facts = q.projectMap
    ? periodMoneyFacts(dialect,undefined,undefined,"e.run=$1 AND (e.a=$2 OR e.b=$2) AND e.kind='transfer'")
    : moneyFacts(dialect,pending,true);
  const sum = (field: string, cond: string) =>
    `COALESCE(CAST(${sumUnits(dialect, field)} FILTER (WHERE ${cond}) AS TEXT),'0')`;
  const rows = await q.rows(
    'WITH ' +
      facts.join(',') +
      ` SELECT meta AS metadata,${sum('net', 'b=$2')} AS received,${sum('gross', 'a=$2')} AS sent,${sum('gross', 'b=$2')} AS gross_in,
      ${sum('gross_net', 'b=$2')} AS known_gross,${sum('net_gross', 'b=$2')} AS fee_credit,COALESCE(SUM(n-netknown) FILTER(WHERE b=$2),0) AS unknown,
      COALESCE(SUM(netknown) FILTER(WHERE b=$2),0) AS in_known,COALESCE(SUM(n-known) FILTER(WHERE a=$2),0) AS out_unknown,
      COALESCE(SUM(known) FILTER(WHERE a=$2),0) AS out_known
      FROM buckets WHERE run=$1 AND (a=$2 OR b=$2) AND kind='transfer' AND meta<>'' GROUP BY meta ORDER BY meta`,
    [run, id],
  );
  for (const r of rows) {
    if (!r.metadata) continue;
    const asset: Asset | null = JSON.parse(r.metadata);
    if (!asset) continue;
    const key = JSON.stringify([asset.id, asset.tokenId]);
    const v = totals.get(key) || {
      asset,
      in: 0n,
      out: 0n,
      fees: 0n,
      gross: 0n,
      unknown: 0,
      known: 0,
      sentUnknown: 0,
      sentKnown: 0,
    };
    v.asset = assetPrecision(v.asset, asset, conflicts);
    v.fees += BigInt(r.known_gross) - BigInt(r.fee_credit);
    v.unknown += Number(r.unknown);
    v.known += Number(r.in_known);
    v.gross += BigInt(r.gross_in);
    v.sentUnknown += Number(r.out_unknown);
    v.sentKnown += Number(r.out_known);
    v.in += BigInt(r.received);
    v.out += BigInt(r.sent);
    totals.set(key, v);
  }
  return [...totals.values()]
    .sort(
      (a, b) =>
        a.asset.symbol.localeCompare(b.asset.symbol) ||
        a.asset.id.localeCompare(b.asset.id) ||
        (a.asset.tokenId ?? '').localeCompare(b.asset.tokenId ?? ''),
    )
    .map((v) => ({
      asset: v.asset,
      in: String(v.in),
      out: String(v.out),
      fees: String(v.fees),
      unknown: v.unknown,
      known: v.known,
      grossIn: String(v.gross),
      sentUnknown: v.sentUnknown,
      sentKnown: v.sentKnown,
    }));
}

async function transactionReference(
  q: Conn,
  dialect: Dialect,
  run: string,
  node: NodeProfile['node'],
): Promise<NodeProfile['transaction']> {
  const json = dialect === 'pg' ? "(data::jsonb->'proof')::text" : "json_extract(data,'$.proof')";
  const [receipt] = await q.rows(
    'SELECT ' + json + ' AS proof FROM receipt_records WHERE run=$1 AND chain=$2 AND tx=$3',
    [run, node.chain, node.value],
  );
  let proof: Evidence | undefined;
  if (receipt?.proof) proof = JSON.parse(receipt.proof);
  else {
    const [row] = await q.rows(
      "SELECT payload FROM event_records WHERE run=$1 AND ((tx=$2 AND a LIKE $3) OR (kind='bridge' AND " +
        receivedTransaction(dialect) +
        '=$4)) ORDER BY id LIMIT 1',
      [run, node.value, node.chain + ':%', node.id],
    );
    if (row) {
      const e: Relation = JSON.parse(row.payload);
      proof = [e.proof, e.counterpart].find((p) => p?.chain === node.chain && p.tx === node.value);
    }
  }
  if (proof)
    return {
      height: proof.height,
      blockHash: proof.blockHash,
      time: proof.time,
      source: proof.source,
      index: proof.index,
    };
}

export async function nodeInfo(
  q: Conn,
  dialect: Dialect,
  run: string,
  id: string,
  sharedProfile = !!q.projectMap,
): Promise<NodeProfile | undefined> {
  const [row] = await q.rows('SELECT * FROM node_records WHERE run=$1 AND id=$2', [run, id]);
  if (!row) return;
  const node = asNode(row, q.atlasPoint),
    { values, bind } = parameters(run),
    scope = involvement(id, bind, dialect);
  const time = observedTime(scope.node, dialect);
  const simple = await directWalletFacts(q, run, id);
  const counts = simple
    ? await q.rows(
        `SELECT kind,${scope.side} AS side,SUM(n) AS n,MIN(first_seen) AS first,MAX(last_seen) AS last FROM atlas_buckets WHERE run=$1 AND (a=$2 OR b=$2) GROUP BY kind,${scope.side}`,
        [run, id],
      )
    : await q.rows(
        `SELECT kind,${scope.side} AS side,COUNT(*) AS n,MIN(${time}) AS first,MAX(${time}) AS last
     FROM events WHERE run=$1 AND ${scope.where} GROUP BY kind,${scope.side}`,
        values,
      );
  const directions = { in: 0, out: 0, self: 0, context: 0 },
    kinds: NodeProfile['kinds'] = {};
  let count = 0,
    first: number | null = null,
    last: number | null = null;
  for (const r of counts) {
    const n = Number(r.n),
      kind = r.kind as Kind;
    directions[r.side as Side] += n;
    kinds[kind] = (kinds[kind] || 0) + n;
    count += n;
    first = first === null ? r.first : Math.min(first, r.first);
    last = last === null ? r.last : Math.max(last, r.last);
  }
  const peers = await peerPage(q, dialect, run, id, 0, peerPageSize, simple);
  const [note] = sharedProfile ? [] : await q.rows('SELECT body FROM notes WHERE run=$1 AND node=$2', [run, id]);
  const jobs = await q.rows(
    "SELECT state,COUNT(*) AS n FROM jobs WHERE run=$1 AND node=$2 AND task<>'verify' GROUP BY state",
    [run, id],
  );
  const [issues] = await q.rows(
    "SELECT COUNT(*) AS n,MIN(reason) AS reason FROM (SELECT reason FROM gaps WHERE run=$1 AND node=$2 UNION SELECT reason FROM jobs WHERE run=$1 AND node=$2 AND state IN ('gap','limited') AND reason<>'') g",
    [run, id],
  );
  const work = Object.fromEntries(jobs.map((j) => [j.state, Number(j.n)]));
  return {
    node,
    publicLabel: publicLabel(node),
    directions,
    kinds,
    count,
    first,
    last,
    peerCount: peers.total,
    counterparties: peers.items,
    note: note?.body || '',
    collection: {
      pending: (work.ready || 0) + (work.leased || 0),
      completed: work.done || 0,
      issues: Number(issues.n),
      reason: issues.reason ?? undefined,
    },
    volumes: await volumes(q, dialect, run, id),
    path: sharedProfile ? {nodes:[],events:[]} : await pathTo(q, run, id),
    transaction:
      node.type === 'transaction' ? await transactionReference(q, dialect, run, node) : undefined,
  };
}

export interface EventFilters {
  cursor?: string;
  node?: string;
  side?: Side;
  kind?: Kind;
  chain?: string;
  asset?: string;
  search?: string;
  after?: number;
  before?: number;
  offset?: number;
  limit?: number;
}
export async function eventPage(
  q: Conn,
  dialect: Dialect,
  run: string,
  filter: EventFilters = {},
): Promise<Page<Relation>> {
  const { values, bind } = parameters(run),
    where = ['run=$1'];
  let time = 'ts';
  if (filter.node) {
    const scope = involvement(filter.node, bind, dialect);
    time = observedTime(scope.node, dialect);
    where.push(scope.where);
    if (filter.side) where.push(scope.side + '=' + bind(filter.side));
  }
  if (filter.chain) where.push('a LIKE ' + bind(filter.chain + ':%'));
  if (filter.asset) where.push('asset=' + bind(filter.asset));
  if (filter.kind) where.push('kind=' + bind(filter.kind));
  if (filter.search) {
    const p = bind('%' + filter.search.toLowerCase() + '%');
    where.push('(LOWER(a) LIKE ' + p + ' OR LOWER(b) LIKE ' + p + ' OR LOWER(tx) LIKE ' + p + ')');
  }
  if (filter.after) where.push(time + '>=' + bind(filter.after));
  if (filter.before) where.push(time + '<=' + bind(filter.before));
  const spec = ' FROM event_records WHERE ' + where.join(' AND ');
  const [count] =
    where.length === 1 && !q.scopeRun
      ? await q.rows('SELECT COALESCE((SELECT event_count FROM runs WHERE id=$1),0) AS n', [run])
      : await q.rows('SELECT COUNT(*) AS n' + spec, values);
  const position = decodeCursor(filter.cursor, 3);
  let after = '';
  if (position) {
    const t = bind(position[0]),
      h = bind(position[1]),
      i = bind(position[2]);
    after = ` AND (${time}<${t} OR (${time}=${t} AND (height<${h} OR (height=${h} AND id>${i}))))`;
  }
  const items = await q.rows(
    'SELECT payload,' +
      time +
      ' AS observed,height,id' +
      spec +
      after +
      ' ORDER BY ' +
      time +
      ' DESC,height DESC,id LIMIT ' +
      bind(filter.limit ?? 50) +
      ' OFFSET ' +
      bind(position ? 0 : (filter.offset ?? 0)),
    values,
  );
  const last = items.at(-1);
  return {
    total: Number(count.n),
    items: items.map((r) => JSON.parse(r.payload) as Relation),
    nextCursor: last ? JSON.stringify([last.observed, last.height, last.id]) : undefined,
  };
}

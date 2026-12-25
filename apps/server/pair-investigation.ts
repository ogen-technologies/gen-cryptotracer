import type { ActivityFilter, PairActivity, PairCommon, PairExportPart, CommonPattern } from '../../packages/core/flows.ts';
import { kinds, type Kind, type Relation, type Run } from '../../packages/core/model.ts';
import { periodBounds } from './atlas-facts.ts';
import { getRun } from './case-store.ts';
import { readFlowRequest, readReplayAsset } from './flow-timeline.ts';
import { flowScope, pairDetail, type FlowRequest, type FlowScope } from './flows.ts';
import { readMapSnapshot } from './map.ts';
import { jsonText, type Conn, type Row, type Store } from './sql.ts';

type Dialect = Store['dialect'];
const invalid = (message: string) => Object.assign(Error(message), { statusCode: 400 });
const bins = 32;

export function readPoints(v: Row): [string, string] {
  if ([v.a, v.b].some(id => typeof id !== 'string' || !id || id.length > 8192))
    throw invalid('Choisissez les deux points.');
  return [v.a, v.b];
}

export function readActivity(v: Row): ActivityFilter {
  const { direction, eventKind, tx, bin } = v;
  if ((direction !== undefined && !['ab','ba'].includes(direction)) ||
      (eventKind !== undefined && !kinds.includes(eventKind as Kind)) ||
      (tx !== undefined && (typeof tx !== 'string' || tx.length > 256)) ||
      (bin !== undefined && (!/^\d+$/.test(bin) || Number(bin) >= bins)))
    throw invalid('Critères d’activité invalides.');
  return { direction, eventKind, tx: tx?.trim(), bin: bin === undefined ? undefined : Number(bin), asset: readReplayAsset(v) };
}

// One row per evidence record, including a bridge whose only in-range reference is its arrival.
function windowed(scope: FlowScope, dialect: Dialect) {
  const bounds = scope.period && periodBounds(dialect, scope.period.from, scope.period.to);
  return {
    at: bounds ? `CASE WHEN ${bounds.received} AND (NOT ${bounds.sent} OR ${bounds.landing}>e.ts) THEN ${bounds.landing} ELSE e.ts END` : 'e.ts',
    gate: scope.proofGate + (bounds ? ' AND ' + bounds.gate : ''),
  };
}

export async function pairActivity(q: Conn, dialect: Dialect, run: Run, request: FlowRequest,
  points: [string, string], filter: ActivityFilter, offset: number, limit: number): Promise<PairActivity> {
  const s = await flowScope(q, dialect, run, request, points);
  const { at, gate } = windowed(s, dialect);
  const args = [...s.args], bind = (value: unknown) => '$' + args.push(value);
  const direction = `CASE WHEN ${s.src}=${bind(points[0])} THEN 'ab' ELSE 'ba' END`;
  const clauses = [gate];
  if (filter.direction) clauses.push(direction + '=' + bind(filter.direction));
  if (filter.eventKind) clauses.push('e.kind=' + bind(filter.eventKind));
  if (filter.asset) {
    clauses.push('e.asset=' + bind(filter.asset.id));
    const token = jsonText(dialect, 'e.payload', 'asset', 'tokenId');
    clauses.push(token + (filter.asset.tokenId === undefined ? ' IS NULL' : '=' + bind(filter.asset.tokenId)));
  }
  if (filter.tx) {
    const pattern = bind('%' + filter.tx.toLowerCase().replace(/[!_%]/g, c => '!' + c) + '%');
    const matches = (ref: string) => `LOWER(${ref}) LIKE ${pattern} ESCAPE '!'`;
    clauses.push(`(${matches('e.tx')} OR (e.kind='bridge' AND ${matches(jsonText(dialect,'e.payload','counterpart','tx'))}))`);
  }
  // Aggregate only scalar columns. Raw receipt payloads are read for the requested page.
  const source = `SELECT e.id,e.tx,e.height,${direction} AS side,${at} AS stamp
      FROM event_records e${s.joins} WHERE ${clauses.join(' AND ')}`;
  const rows = await q.rows('WITH ' + [...s.ctes,
    'activity AS MATERIALIZED (' + source + ')',
    'span AS (SELECT MIN(CASE WHEN stamp>0 THEN stamp END) AS lo,MAX(stamp) AS hi FROM activity)',
  ].join(',') + ` SELECT lo,hi,CASE WHEN stamp>0 THEN CAST((stamp-lo)*${bins}/(hi-lo+1) AS INTEGER) ELSE -1 END AS band,
       COUNT(*) AS n FROM activity CROSS JOIN span GROUP BY lo,hi,band`, args);
  const histogram = { from: rows[0]?.lo ?? null, to: rows[0]?.hi || null, bins: Array<number>(bins).fill(0) };
  let total = 0;
  for (const r of rows) {
    if (r.band >= 0) histogram.bins[r.band] = Number(r.n);
    total += Number(r.n);
  }
  let inBin = '';
  if (filter.bin !== undefined) {
    total = histogram.bins[filter.bin];
    const start = histogram.from ?? 0, span = (histogram.to ?? 0) - start + 1;
    const edge = (i: number) => start + Math.ceil(i * span / bins);
    inBin = ' WHERE stamp BETWEEN ' + bind(edge(filter.bin)) + ' AND ' + bind(edge(filter.bin + 1) - 1);
  }
  const order = ' ORDER BY stamp DESC,height DESC,tx,id';
  const page = offset >= total ? [] : await q.rows('WITH ' + [...s.ctes,
    'activity AS (' + source + ')',
    'page AS (SELECT * FROM activity' + inBin + order + ' LIMIT ' + bind(limit) + ' OFFSET ' + bind(offset) + ')',
  ].join(',') + ' SELECT p.side,p.stamp,(SELECT e.payload FROM event_records e WHERE e.run=$1 AND e.id=p.id) AS payload FROM page p' + order, args);
  return { revision: run.graphRevision, histogram, total, items: page.map(r => ({
    event: JSON.parse(r.payload), at: Number(r.stamp), direction: r.side,
  })) };
}

// Match the true neighboring address X even when two unrelated Xs have the same displayed group.
// Reduce each side to witnesses before joining so a busy exchange never produces A-count × B-count rows.
export async function pairCommon(q: Conn, dialect: Dialect, run: Run, request: FlowRequest,
  points: [string,string], offset: number, limit: number): Promise<PairCommon> {
  const s = await flowScope(q, dialect, run, request, points, true);
  const result: PairCommon = { revision: run.graphRevision, total: 0, items: [] };
  if (points[0] === points[1]) return result;
  const { gate, at } = windowed(s, dialect);
  const args = [...s.args], bind = (value: unknown) => '$' + args.push(value);
  const a = bind(points[0]), b = bind(points[1]);
  const incoming = `src IN (${a},${b})`, outgoing = `dst IN (${a},${b})`;
  const ctes = [
    ...s.ctes,
    `adjacent AS (SELECT e.id,e.a,e.b,e.kind,e.asset,e.amount,${at} AS stamp,
      ${s.src} AS src,${s.dst} AS dst
      FROM event_records e${s.joins} WHERE ${gate})`,
    `legs AS MATERIALIZED (SELECT id,stamp,kind,asset,amount,
      CASE WHEN ${incoming} THEN b ELSE a END AS x,
      CASE WHEN src=${a} OR dst=${a} THEN 'a' ELSE 'b' END AS side,
      CASE WHEN ${incoming} THEN 1 ELSE 0 END AS into_x
      FROM adjacent WHERE (${incoming} AND NOT (${outgoing})) OR (${outgoing} AND NOT (${incoming})))`,
    `peers AS (SELECT x,SUM(CASE WHEN side='a' THEN 1 ELSE 0 END) AS na,
      SUM(CASE WHEN side='b' THEN 1 ELSE 0 END) AS nb,MAX(stamp) AS recent
      FROM legs WHERE x NOT LIKE '%:tx:%' GROUP BY x HAVING MIN(side)<>MAX(side))`,
    `page AS MATERIALIZED (SELECT *,COUNT(*) OVER() AS total FROM peers ORDER BY recent DESC,x
      LIMIT ${bind(limit)} OFFSET ${bind(offset)})`,
    `sample AS MATERIALIZED (SELECT l.* FROM legs l JOIN page p ON p.x=l.x)`,
    `leg_examples AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY x,side,into_x ORDER BY stamp DESC,id) AS pos FROM sample)`,
    // The shortest observed interval is always an adjacent deposit/withdrawal in its own
    // direction and asset. Order withdrawals first on ties to exclude simultaneous legs.
    `transfers AS (SELECT s.x,s.id,s.stamp,s.into_x,s.asset,
      CASE WHEN (s.side='a' AND s.into_x=1) OR (s.side='b' AND s.into_x=0) THEN 'a' ELSE 'b' END AS origin,
      ${jsonText(dialect,'e.payload','proof','chain')} AS network,
      ${jsonText(dialect,'e.payload','asset','tokenId')} AS token
      FROM sample s JOIN event_records e ON e.run=$1 AND e.id=s.id
      WHERE s.kind='transfer' AND s.stamp>0 AND s.asset IS NOT NULL AND (s.amount IS NULL OR s.amount<>'0'))`,
    `ordered_moves AS (SELECT *,LAG(into_x) OVER timeline AS prior_in,
      LAG(id) OVER timeline AS prior_id,LAG(stamp) OVER timeline AS prior_time
      FROM transfers WINDOW timeline AS (PARTITION BY x,origin,network,asset,token ORDER BY stamp,into_x,id))`,
    `sequences AS (SELECT x,origin AS side,prior_id AS first_id,id AS second_id,
      ROW_NUMBER() OVER(PARTITION BY x,origin ORDER BY stamp-prior_time,stamp DESC,id) AS pos
      FROM ordered_moves WHERE into_x=0 AND prior_in=1 AND prior_time<stamp)`,
    `witnesses AS (SELECT x,side,into_x,id AS first_id,CAST(NULL AS TEXT) AS second_id FROM leg_examples WHERE pos=1
      UNION ALL SELECT x,side,2,first_id,second_id FROM sequences WHERE pos=1)`,
  ];
  const payload = (id: string) => `(SELECT e.payload FROM event_records e WHERE e.run=$1 AND e.id=w.${id})`;
  const rows = await q.rows('WITH ' + ctes.join(',') + ` SELECT p.*,w.side,w.into_x,${payload('first_id')} AS leg,
    ${payload('second_id')} AS next_leg FROM page p JOIN witnesses w ON w.x=p.x
    ORDER BY p.recent DESC,p.x,w.into_x DESC,w.side`, args);
  result.total = Number(rows[0]?.total ?? 0);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const list = groups.get(r.x) ?? [];
    list.push(r);
    groups.set(r.x, list);
  }
  for (const [x, entries] of groups) {
    const r = entries[0], patterns: CommonPattern[] = [];
    const legs = new Map<string, Relation>();
    for (const row of entries) {
      const first: Relation = JSON.parse(row.leg);
      if (row.next_leg) patterns.push({ kind: row.side === 'a' ? 'ab' : 'ba', first, second: JSON.parse(row.next_leg) });
      else legs.set(row.side + row.into_x, first);
    }
    const add = (kind: CommonPattern['kind'], first?: Relation, second?: Relation) => {
      if (first && second) patterns.push({ kind, first, second });
    };
    add('source', legs.get('a0'), legs.get('b0'));
    add('target', legs.get('a1'), legs.get('b1'));
    if (!patterns.length) add('adjacent', legs.get('a0') ?? legs.get('a1'), legs.get('b0') ?? legs.get('b1'));
    const proof = patterns[0].first;
    result.items.push({ node: proof.from.id === x ? proof.from : proof.to, eventsA: Number(r.na), eventsB: Number(r.nb), patterns });
  }
  return result;
}

export async function capturePairExport(db: Store, id: string, v: Row, send: (part: PairExportPart) => Promise<void>) {
  const request = readFlowRequest(v), points = readPoints(v);
  await readMapSnapshot(db, async q => {
    const run = await getRun(q, id, false);
    if (!run) throw Object.assign(Error('Dossier introuvable.'), { statusCode: 404 });
    const detail = await pairDetail(q, db.dialect, run, request, ...points, 0, 0, 0, bitcoin => send({ bitcoin }));
    await send({ summary: detail });
    const s = await flowScope(q, db.dialect, run, request, points);
    const { gate } = windowed(s, db.dialect);
    let cursor = '', count = 0;
    while (count < detail.pair.events) {
      const args = [...s.args, cursor];
      const rows = await q.rows((s.ctes.length ? 'WITH ' + s.ctes.join(',') : '') +
        ` SELECT e.id,e.payload FROM event_records e WHERE ${gate} AND e.id>$${args.length} ORDER BY e.id LIMIT 100`, args);
      if (!rows.length) throw Error('Export incomplet.');
      await send({ proofs: rows.map(row => JSON.parse(row.payload)) });
      count += rows.length;
      cursor = rows.at(-1)!.id;
    }
    await send({ done: true });
  }, true);
}

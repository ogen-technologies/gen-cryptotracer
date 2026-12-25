import { assetPrecision } from '../../packages/core/money.ts';
import { flowAmountGate } from './flow-amounts.ts';
import { moneyFacts, periodBounds, periodMoneyFacts } from './atlas-facts.ts';
import type { Asset, GraphNode, Kind, Run } from '../../packages/core/model.ts';
import {
  assetKey,
  emptyPair,
  pairKey,
  type BitcoinPair,
  type FlowMap,
  type FlowAmountFilter,
  type FlowAsset,
  type FlowPeriod,
  type FlowPair,
  type PairVolume,
  type PairDetail,
} from '../../packages/core/flows.ts';
import type { MapDetail } from '../../packages/core/map-view.ts';
import { initialMapNodes, overviewLinkBudget, validMapGroup } from '../../packages/core/map-view.ts';
import { jsonText, sumUnits, type Conn, type Store, type Row } from './sql.ts';
import { largestTransferPairs, mapProjection } from './map.ts';
import { pathTo } from './case-store.ts';
import type { Decoded } from './adapters/base.ts';

type Dialect = Store['dialect'];
export interface FlowRequest {
  detail: MapDetail;
  kind?: Kind | 'context';
  focus?: string;
  period?: FlowPeriod;
  amountFilter?: FlowAmountFilter;
  assets?: FlowAsset[];
  walletPeriod?: FlowPeriod | null;
}
const fail = (code: number, message: string) => Object.assign(Error(message), { statusCode: code });
// Every source event has exactly one projected sender and recipient, including internal group flows.
export async function flowScope(
  q: Conn,
  dialect: Dialect,
  run: Run,
  request: FlowRequest,
  endpoints?: [string, string],
  neighbors = false,
) {
  const { detail, kind, focus } = request;
  const grouped =
    !focus &&
    (detail.mode === 'compact' ||
      Object.keys(detail.groups).length > 0 ||
      (detail.mode === 'auto' && run.nodes > initialMapNodes));
  const hasGroup = endpoints?.some(validMapGroup);
  const projected = grouped && (!endpoints || hasGroup);
  const mapping = projected
    ? mapProjection(q, run, detail)
    : { ctes: [] as string[], args: [run.id] as unknown[] };
  const { ctes, args } = mapping;
  const bind = (v: unknown) => '$' + args.push(v);
  const individual = endpoints?.filter((id) => !validMapGroup(id)) ?? [];

  if (endpoints) {
    const checked = await q.rows('SELECT id FROM nodes WHERE run=$1 AND id IN ($2,$3)', [
      run.id,
      ...endpoints,
    ]);
    const known = new Set(checked.map((r) => r.id));
    if (individual.some((id) => !known.has(id)))
      throw fail(404, 'Point introuvable dans ce dossier.');
    if (hasGroup) {
      if (!grouped) throw fail(404, 'Groupe absent de cette vue.');
      const checkArgs = [...args];
      const groups = [...new Set(endpoints.filter(validMapGroup))];
      const marks = groups.map((id) => '$' + checkArgs.push(id));
      const rows = await q.rows(
        'WITH ' +
          ctes.join(',') +
          ' SELECT DISTINCT shown FROM mapped WHERE shown IN (' +
          marks.join(',') +
          ')',
        checkArgs,
      );
      if (rows.length !== groups.length) throw fail(404, 'Ce groupe est entièrement déplié.');
    }
  }
  const clauses: string[] = [];
  if (focus) {
    const path = await pathTo(q, run.id, focus);
    // Keep bind counts independent of the trail length.
    const ids = bind(JSON.stringify(path.nodes.map((n: GraphNode) => n.id)));
    const values =
      dialect === 'pg'
        ? 'SELECT jsonb_array_elements_text(' + ids + '::jsonb)'
        : 'SELECT value FROM json_each(' + ids + ')';
    ctes.push('trail(id) AS (' + values + ')');
    clauses.push('e.a IN (SELECT id FROM trail) AND e.b IN (SELECT id FROM trail)');
  }
  const amountGate = request.amountFilter ? flowAmountGate(dialect, request.amountFilter, ctes, bind,
    request.walletPeriod === undefined ? request.period : request.walletPeriod ?? undefined) : undefined;
  const walletScope = focus ? ' WHERE w.node IN (SELECT id FROM trail)' : '';
  const walletQuery = !endpoints && amountGate && request.amountFilter?.basis !== 'transfer' ? {
    sql: 'WITH ' + ctes.join(',') + (projected
      ? ' SELECT m.shown AS id,COUNT(*) AS n FROM matching_wallets w JOIN mapped m ON m.id=w.node' + walletScope + ' GROUP BY m.shown'
      : ' SELECT w.node AS id,1 AS n FROM matching_wallets w' + walletScope), args: [...args],
  } : undefined;
  const individualParams = new Map([...new Set(individual)].map((id) => [id, bind(id)]));
  // Restrict individual comparisons at the event index even when both nodes are folded.
  const shown = (col: 'a' | 'b') => {
    if (!projected) return 'e.' + col;
    const representative = col + '.shown';
    if (!individualParams.size) return representative;
    return `CASE WHEN e.${col} IN (${[...individualParams.values()].join(',')}) THEN e.${col} ELSE ${representative} END`;
  };
  if (kind) clauses.push(kind === 'context' ? '1=0' : 'e.kind=' + bind(kind));
  if (endpoints && !hasGroup) {
    const [a, b] = endpoints.map((id) => individualParams.get(id)!);
    clauses.push(neighbors
      ? `(e.a IN (${a},${b}) OR e.b IN (${a},${b}))`
      : `((e.a=${a} AND e.b=${b}) OR (e.a=${b} AND e.b=${a}))`);
  }
  const joins = projected ? ' JOIN mapped a ON a.id=e.a JOIN mapped b ON b.id=e.b' : '';
  let selected = '',
    proofGate = ['e.run=$1', ...clauses].join(' AND ');
  if (endpoints && hasGroup) {
    const [x, y] = endpoints.map((id) => individualParams.get(id) ?? bind(id));
    selected = ' WHERE ((src=' + x + ' AND dst=' + y + ') OR (src=' + y + ' AND dst=' + x + '))';
    const individuals = [...individualParams.values()];
    const condition = (col: string, id: string, value: string) =>
      validMapGroup(id)
        ? 'e.' +
          col +
          ' IN (SELECT id FROM mapped WHERE shown=' +
          value +
          (individuals.length ? ' AND id NOT IN (' + individuals.join(',') + ')' : '') +
          ')'
        : 'e.' + col + '=' + value;
    const between = (a: string, b: string) =>
      '(' + condition(a, endpoints[0], x) + ' AND ' + condition(b, endpoints[1], y) + ')';
    const adjacent = (col: string) => condition(col, endpoints[0], x) + ' OR ' + condition(col, endpoints[1], y);
    proofGate += ' AND (' + (neighbors
      ? adjacent('a') + ' OR ' + adjacent('b')
      : between('a', 'b') + ' OR ' + between('b', 'a')) + ')';
  }
  const period = request.period && { from: bind(request.period.from), to: bind(request.period.to) };
  if (amountGate) proofGate += ' AND ' + amountGate;
  if (request.assets?.length) {
    const ref = bind(JSON.stringify(request.assets));
    const keys = dialect === 'pg'
      ? `SELECT item->>'id',COALESCE(item->>'tokenId','') FROM jsonb_array_elements(${ref}::jsonb) AS catalog(item)`
      : `SELECT json_extract(value,'$.id'),COALESCE(json_extract(value,'$.tokenId'),'') FROM json_each(${ref})`;
    const token = jsonText(dialect, 'e.payload', 'asset', 'tokenId');
    proofGate += ` AND (e.asset,COALESCE(${token},'')) IN (${keys})`;
  }
  return {
    walletQuery, amountGate, assetScoped: !!request.assets?.length,
    period,
    args,
    ctes,
    gate: clauses.join(' AND '),
    joins,
    src: shown('a'),
    dst: shown('b'),
    selected,
    proofGate,
  };
}
export type FlowScope = Awaited<ReturnType<typeof flowScope>>;
type Scope = FlowScope;
function formatFlow(run: Run, counts: Row[], volumes: Row[]): FlowMap {
  const pairs = new Map<string, FlowPair>();
  for (const r of counts)
    pairs.set(pairKey(r.lo, r.hi), {
      ...emptyPair(r.lo, r.hi),
      ...(Number(r.last_seen) > 0 ? {} : { undated: true }),
      ...(r.lo !== r.hi && r.seen_a === 0 ? { observedSide: 'b' as const } :
        r.lo !== r.hi && r.seen_b === 0 ? { observedSide: 'a' as const } : {}),
      transactions: Number(r.n),
      transactionsAB: Number(r.tx_ab),
      transactionsBA: Number(r.tx_ba),
      events: Number(r.events),
      ab: Number(r.ab),
      ba: Number(r.ba),
      missing: Number(r.missing),
    });
  const assets: Asset[] = [],
    catalog = new Map<string, number>();
  const volumesByPair = new Map<FlowPair, Map<number, PairVolume>>();
  const conflictingDecimals = new Set<string>();
  for (const r of volumes) {
    const asset = JSON.parse(r.meta) as Asset | null;
    if (!asset) continue;
    const key = assetKey(asset);
    let id = catalog.get(key);
    if (id === undefined) {
      id = assets.length;
      catalog.set(key, id);
      assets.push(assetPrecision(asset, asset, conflictingDecimals));
    } else assets[id] = assetPrecision(assets[id], asset, conflictingDecimals);
    const pair = pairs.get(pairKey(r.lo, r.hi))!;
    const byAsset = volumesByPair.get(pair) ?? new Map<number, PairVolume>();
    volumesByPair.set(pair, byAsset);
    const existing = byAsset.get(id);
    const financial: Partial<PairVolume> = existing ?? {};
    financial.receivedAB = String(BigInt(financial.receivedAB ?? 0) + BigInt(r.credit_ab ?? 0));
    financial.receivedBA = String(BigInt(financial.receivedBA ?? 0) + BigInt(r.credit_ba ?? 0));
    financial.feesAB = String(
      BigInt(financial.feesAB ?? 0) + BigInt(r.gross_ab ?? 0) - BigInt(r.fee_credit_ab ?? 0),
    );
    financial.feesBA = String(
      BigInt(financial.feesBA ?? 0) + BigInt(r.gross_ba ?? 0) - BigInt(r.fee_credit_ba ?? 0),
    );
    financial.unknownCreditAB = (financial.unknownCreditAB ?? 0) + Number(r.uc_ab);
    financial.unknownCreditBA = (financial.unknownCreditBA ?? 0) + Number(r.uc_ba);
    if (existing) {
      if (Number(r.last_seen) > 0) delete existing.undated;
      existing.ab = String(BigInt(existing.ab) + BigInt(r.ab || 0));
      existing.ba = String(BigInt(existing.ba) + BigInt(r.ba || 0));
      existing.missing += Number(r.missing);
      existing.abKnown += Number(r.ab_known);
      existing.baKnown += Number(r.ba_known);
      existing.abUnknown += Number(r.ab_unknown);
      existing.baUnknown += Number(r.ba_unknown);
    } else {
      const entry: PairVolume = {
        ...financial,
        ...(Number(r.last_seen) > 0 ? {} : { undated: true }),
        asset: id,
        ab: r.ab || '0',
        ba: r.ba || '0',
        abKnown: Number(r.ab_known),
        baKnown: Number(r.ba_known),
        abUnknown: Number(r.ab_unknown),
        baUnknown: Number(r.ba_unknown),
        missing: Number(r.missing),
      };
      pair.volumes.push(entry);
      byAsset.set(id, entry);
    }
  }
  return { revision: run.graphRevision, assets, pairs: [...pairs.values()] };
}
export async function flowMap(q: Conn, dialect: Dialect, run: Run, request: FlowRequest) {
  const s = await flowScope(q, dialect, run, request);
  const { map } = await aggregate(q, dialect, run, s);
  const periodGate = s.period ? ' AND e.ts>0 AND e.ts BETWEEN ' + s.period.from + ' AND ' + s.period.to : '';
  if (map.pairs.length > overviewLinkBudget) {
    const rows = await largestTransferPairs(q, s.args, s.ctes, s.proofGate + periodGate, !!s.joins);
    const major = new Set(rows.map(({ src, dst }) => pairKey(src, dst)));
    for (const pair of map.pairs) if (major.has(pairKey(pair.a, pair.b))) pair.majorTransfer = true;
  }
  if (request.amountFilter) map.amountFilter = request.amountFilter;
  if (s.assetScoped) map.selectedAssets = request.assets;
  if (s.walletQuery) {
    const wallets = await q.rows(s.walletQuery.sql, s.walletQuery.args);
    map.matchedWallets = wallets.map(w => w.id);
    map.walletCount = wallets.reduce((total,w) => total + Number(w.n), 0);
  }
  if (!s.period && !s.amountGate && !s.assetScoped) return map;
  // A transaction used as a seed can connect two account nodes without being an endpoint itself.
  const seeds = await q.rows(
    (s.ctes.length ? 'WITH ' + s.ctes.join(',') + ' ' : '') +
      `SELECT DISTINCT t.id,${s.src} AS src,${s.dst} AS dst FROM nodes t JOIN events e
     ON e.run=t.run AND e.tx=t.value AND e.a LIKE t.chain||':%'${s.joins}
     WHERE t.run=$1 AND t.type='transaction' AND t.chain<>'btc' AND t.depth=0 AND t.parent IS NULL
       AND ${s.proofGate}${periodGate}`,
    s.args,
  );
  const transactionNodes = seeds.map((r): [string, string, string] => [r.id, r.src, r.dst]);
  return { ...map, period: request.period, ...(transactionNodes.length ? { transactionNodes } : {}) };
}
async function aggregate(q: Conn, dialect: Dialect, run: Run, p: Scope, withStats = false) {
  const { args } = p;
  const facts = q.scopeRun || p.period || p.amountGate || p.assetScoped
    ? periodMoneyFacts(dialect, p.period?.from, p.period?.to, p.proofGate)
    : moneyFacts(dialect, !!(await q.rows('SELECT 1 FROM atlas_dirty WHERE run=$1 LIMIT 1', [run.id])).length);
  const ctes = [...p.ctes, ...facts];
  // The fact CTEs already select the run. Repeating that predicate here can make
  // SQLite underestimate the number of pending events by several orders of magnitude.
  const where = p.gate ? ' WHERE ' + p.gate : '';
  const lookupEndpoints = dialect === 'sqlite' && !!p.joins;
  if (lookupEndpoints) {
    // Resolve each endpoint once against the folded map. A flattened join on the asset
    // filter can otherwise rescan every mapped node for every transfer before compaction.
    ctes.push('projected_buckets AS MATERIALIZED (SELECT e.*,' +
      '(SELECT ' + p.src + ' FROM mapped a WHERE a.id=e.a) AS src,' +
      '(SELECT ' + p.dst + ' FROM mapped b WHERE b.id=e.b) AS dst FROM buckets e' + where + ')');
  }
  const projected = (table: string) => {
    if (lookupEndpoints && table === 'buckets')
      return 'SELECT * FROM projected_buckets WHERE src IS NOT NULL AND dst IS NOT NULL';
    return 'SELECT e.*,' + p.src + ' AS src,' + p.dst + ' AS dst FROM ' + table + ' e' + p.joins + where;
  };
  const canonical = (table: string) =>
    'SELECT x.*,CASE WHEN src<=dst THEN src ELSE dst END AS lo, CASE WHEN src<=dst THEN dst ELSE src END AS hi FROM (' +
    projected(table) +
    ') x' +
    p.selected;
  const base = 'WITH ' + ctes.join(',') + ', s AS (' + canonical('buckets') + ') ';
  const observed = p.period ? `,MAX(CASE WHEN src=lo THEN source_seen ELSE target_seen END) AS seen_a,
    MAX(CASE WHEN src=lo THEN target_seen ELSE source_seen END) AS seen_b` : '';
  const counts = await q.rows(
    base +
      ', refs AS (' +
      canonical('refcounts') +
      '), shared AS (' +
      canonical('sharedrefs') +
      `
    ), hits AS (SELECT lo,hi,MAX(last_seen) AS last_seen,SUM(n) AS events,SUM(CASE WHEN src=lo THEN n ELSE 0 END) AS ab,
      SUM(CASE WHEN src<>lo THEN n ELSE 0 END) AS ba,SUM(CASE WHEN kind='transfer' AND meta='' THEN n WHEN kind='transfer' THEN n-known ELSE 0 END) AS missing${observed} FROM s GROUP BY lo,hi),
    counts AS (SELECT lo,hi,SUM(n) AS n,SUM(CASE WHEN src=lo THEN n ELSE 0 END) AS ab,SUM(CASE WHEN src<>lo THEN n ELSE 0 END) AS ba FROM refs GROUP BY lo,hi),
    overlap AS (SELECT lo,hi,txkey,COUNT(*)-1 AS n,COUNT(*) FILTER(WHERE src=lo) AS ab,COUNT(*) FILTER(WHERE src<>lo) AS ba FROM shared GROUP BY lo,hi,txkey HAVING COUNT(*)>1),
    duplicates AS (SELECT lo,hi,SUM(n) AS n,SUM(CASE WHEN ab>0 THEN ab-1 ELSE 0 END) AS ab,SUM(CASE WHEN ba>0 THEN ba-1 ELSE 0 END) AS ba FROM overlap GROUP BY lo,hi)
    SELECT hits.*,counts.n-COALESCE(d.n,0) AS n,counts.ab-COALESCE(d.ab,0) AS tx_ab,counts.ba-COALESCE(d.ba,0) AS tx_ba FROM hits JOIN counts ON counts.lo=hits.lo AND counts.hi=hits.hi LEFT JOIN duplicates d ON d.lo=hits.lo AND d.hi=hits.hi`,
    args,
  );

  const fields = (['ab', 'ba'] as const).flatMap((side) => {
    const forward = side === 'ab' ? 'src=lo' : 'src<>lo',
      gate = ' FILTER(WHERE ' + forward + ')';
    const amount = (col: string) => 'CAST(' + sumUnits(dialect, col) + gate + ' AS TEXT)';
    return [
      amount('net') + ' AS credit_' + side,
      amount('gross_net') + ' AS gross_' + side,
      amount('net_gross') + ' AS fee_credit_' + side,
      amount('gross') + ' AS ' + side,
      'COALESCE(SUM(n-netknown)' + gate + ',0) AS uc_' + side,
      'COALESCE(SUM(known)' + gate + ',0) AS ' + side + '_known',
      'COALESCE(SUM(n-known)' + gate + ',0) AS ' + side + '_unknown',
    ];
  });
  const volumes = await q.rows(
    base +
      'SELECT lo,hi,meta,MAX(last_seen) AS last_seen,' +
      fields.join(',') +
      ",SUM(n-known) AS missing FROM s WHERE kind='transfer' AND meta<>'' GROUP BY lo,hi,meta ORDER BY lo,hi,meta",
    args,
  );
  const stats = withStats
    ? await q.rows(
        base +
          'SELECT kind,SUM(n) AS n,MIN(first_seen) AS first,MAX(last_seen) AS last FROM s GROUP BY kind',
        args,
      )
    : [];
  return { map: formatFlow(run, counts, volumes), stats };
}
export async function pairDetail(
  q: Conn,
  dialect: Dialect,
  run: Run,
  request: FlowRequest,
  a: string,
  b: string,
  offset: number,
  limit: number,
  btcOffset: number,
  bitcoinBatch?: (batch: BitcoinPair['proofs']) => Promise<void>,
): Promise<PairDetail> {
  const s = await flowScope(q, dialect, run, request, [a, b]);
  const {
    map: { pairs, assets, revision },
    stats: rows,
  } = await aggregate(q, dialect, run, s, true);
  const pair = pairs[0] ?? emptyPair(a, b);
  if (pair.a !== a) {
    [pair.a, pair.b] = [a, b];
    if (pair.observedSide) pair.observedSide = pair.observedSide === 'a' ? 'b' : 'a';
    [pair.ab, pair.ba] = [pair.ba, pair.ab];
    [pair.transactionsAB, pair.transactionsBA] = [pair.transactionsBA, pair.transactionsAB];
    for (const v of pair.volumes) {
      [v.receivedAB, v.receivedBA] = [v.receivedBA, v.receivedAB];
      [v.feesAB, v.feesBA] = [v.feesBA, v.feesAB];
      [v.unknownCreditAB, v.unknownCreditBA] = [v.unknownCreditBA, v.unknownCreditAB];
      [v.ab, v.ba] = [v.ba, v.ab];
      [v.abKnown, v.baKnown] = [v.baKnown, v.abKnown];
      [v.abUnknown, v.baUnknown] = [v.baUnknown, v.abUnknown];
    }
  }
  const proofs = await pairProofs(q, s, dialect, pair.events, run.events, offset, limit);
  const [gaps] = await q.rows('SELECT COUNT(*) AS n FROM gaps WHERE run=$1', [run.id]);
  const bitcoin =
    a !== b &&
    a.startsWith('btc:account:') &&
    b.startsWith('btc:account:') &&
    !request.amountFilter && (!s.assetScoped || request.assets!.some(a => a.id === 'btc:native' && a.tokenId === undefined)) && (!request.kind || request.kind === 'transfer')
      ? await bitcoinPair(q, run.id, a, b, btcOffset, limit, request.period, bitcoinBatch)
      : undefined;
  return {
    revision,
    assets,
    pair,
    kinds: Object.fromEntries(rows.map((r) => [r.kind, Number(r.n)])),
    first: rows.length ? Math.min(...rows.map((r) => r.first)) : null,
    last: rows.length ? Math.max(...rows.map((r) => r.last)) : null,
    coverage: {
      status: run.status,
      anchors: run.anchors,
      after: run.options.after,
      before: run.options.before,
      gaps: Number(gaps.n),
    },
    proofs: proofs.map((r) => JSON.parse(r.payload)),
    bitcoin,
  };
}

async function pairProofs(
  q: Conn,
  s: Scope,
  dialect: Dialect,
  matches: number,
  total: number,
  offset: number,
  limit: number,
) {
  const count = Math.min(limit, Math.max(0, matches - offset));
  if (!count) return [];
  const args = [...s.args, limit, offset];
  const bounds = s.period && periodBounds(dialect, s.period.from, s.period.to);
  const order = ' ORDER BY ' + (bounds ? `CASE WHEN ${bounds.received} AND (NOT ${bounds.sent} OR ${bounds.landing}>e.ts) THEN ${bounds.landing} ELSE e.ts END` : 'e.ts') + ' DESC,e.height DESC,e.id';
  const page = order + ' LIMIT $' + (s.args.length + 1) + ' OFFSET $' + args.length;
  // When the pair dominates the journal, its recent proofs usually fit in a short prefix.
  // A full page inside this prefix is also the authoritative full-journal page.
  if (!bounds && !s.amountGate && !s.assetScoped && matches >= 1024 && matches * 8 >= total && offset + limit <= 256) {
    const window = Math.max(128, (offset + limit) * 4);
    const recent = `recent_proofs AS MATERIALIZED (SELECT e.run,e.id,e.a,e.b,e.kind,e.ts,e.height
      FROM events e WHERE e.run=$1${order} LIMIT $${args.length + 1})`;
    const rows = await q.rows(
      'WITH ' +
        [...s.ctes, recent].join(',') +
        ' SELECT (SELECT p.payload FROM event_records p WHERE p.run=e.run AND p.id=e.id) AS payload FROM recent_proofs e WHERE ' +
        s.proofGate +
        page,
      [...args, window],
    );
    if (rows.length === count) return rows;
  }
  return q.rows(
    (s.ctes.length ? 'WITH ' + s.ctes.join(',') + ' ' : '') +
      'SELECT e.payload FROM event_records e WHERE ' +
      s.proofGate +
      (bounds ? ' AND ' + bounds.gate : '') +
      page,
    args,
  );
}

// Match UTXO legs through their transaction. A decoded receipt establishes who funded all inputs;
// only outputs actually recorded in this dossier contribute to an attributable amount.
async function bitcoinPair(
  q: Conn,
  run: string,
  a: string,
  b: string,
  offset: number,
  limit: number,
  period?: FlowPeriod,
  send?: (batch: BitcoinPair['proofs']) => Promise<void>,
): Promise<BitcoinPair> {
  const totals: BitcoinPair = { shared: 0, ambiguous: 0, ab: '0', ba: '0', proofs: [] };
  let after = '';
  for (;;) {
    const participant = (id: string) =>
      "SELECT tx FROM events WHERE run=$1 AND kind='transfer' AND tx>$4" +
      (period ? ' AND ts>0 AND ts BETWEEN $5 AND $6' : '') + ' AND ((a=' +
      id +
      " AND b=('btc:tx:'||tx)) OR (b=" +
      id +
      " AND a=('btc:tx:'||tx)))";
    const batch = await q.rows(
      'WITH common AS (' +
        participant('$2') +
        ' INTERSECT ' +
        participant('$3') +
        " ORDER BY tx LIMIT 80) SELECT c.tx,r.data FROM common c LEFT JOIN receipt_records r ON r.run=$1 AND r.chain='btc' AND r.tx=c.tx ORDER BY c.tx",
      [run, a, b, after, ...(period ? [period.from, period.to] : [])],
    );
    if (!batch.length) break;
    const args: unknown[] = [run, a, b],
      marks = batch.map((r) => '$' + args.push(r.tx));
    const datedLegs = period
      ? ` AND ts>0 AND ts BETWEEN $${args.push(period.from)} AND $${args.push(period.to)}`
      : '';
    const rows = await q.rows(
      "SELECT tx,id,a,b,amount FROM events WHERE run=$1 AND kind='transfer' AND tx IN (" +
        marks.join(',') + ')' + datedLegs +
        " AND ((a IN ($2,$3) AND b=('btc:tx:'||tx)) OR (b IN ($2,$3) AND a=('btc:tx:'||tx))) ORDER BY tx,id",
      args,
    );
    const byTx = new Map<string, typeof rows>();
    for (const row of rows) {
      const list = byTx.get(row.tx) ?? [];
      list.push(row);
      byTx.set(row.tx, list);
    }
    for (const receipt of batch) {
      const tx = receipt.tx,
        legs = byTx.get(tx)!;
      const decoded: Decoded | undefined = receipt.data ? JSON.parse(receipt.data) : undefined;
      const inputs = decoded?.events.filter((e) => e.proof.position.startsWith('vin/'));
      const sender =
        inputs?.length &&
        !decoded?.gaps?.length &&
        inputs.every((e) => e.from.id === inputs[0].from.id)
          ? inputs[0].from.id
          : undefined;
      const receiver = sender === a ? b : sender === b ? a : undefined;
      const outputs = legs.filter((l) => l.b === receiver && l.a === 'btc:tx:' + tx);
      const attributed =
        legs.some((l) => l.a === sender && l.b === 'btc:tx:' + tx) &&
        outputs.length > 0 &&
        outputs.every((l) => l.amount != null);
      if (attributed) {
        const field = sender === a ? 'ab' : 'ba';
        totals[field] = String(
          outputs.reduce((n, l) => n + BigInt(l.amount), BigInt(totals[field])),
        );
      } else totals.ambiguous++;
      if (send || (totals.shared >= offset && totals.proofs.length < limit))
        totals.proofs.push({
          tx,
          sourceInputs: decoded && !decoded.gaps?.length ? (inputs?.length ?? null) : null,
          legs: legs.map((l) => ({
            id: l.id,
            input: l.b === 'btc:tx:' + tx,
            point: l.b === 'btc:tx:' + tx ? l.a : l.b,
            amount: l.amount,
            included: attributed && l.b === receiver,
          })),
          attributed,
        });
      totals.shared++;
      after = tx;
    }
    if (send) await send(totals.proofs.splice(0));
    if (batch.length < 80) break;
  }
  return totals;
}

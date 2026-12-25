import { assetKey, type AmountBounds, type FlowAmountFilter, type FlowPeriod } from '../../packages/core/flows.ts';
import { assetPrecision } from '../../packages/core/money.ts';
import type { Asset } from '../../packages/core/model.ts';
import { creditSQL, jsonText, sumUnits, type Conn, type Store } from './sql.ts';

type Dialect = Store['dialect'];
type Bind = (value: unknown) => string;

/** Compare canonical nonnegative integer text, including amounts beyond the database integer range. */
function bounds(field: string, filter: AmountBounds, bind: Bind) {
  const unit = `COALESCE(NULLIF(ltrim(${field},'0'),''),'0')`;
  const clauses = [field + ' IS NOT NULL'];
  for (const [value, op] of [
    [filter.min, '>='],
    [filter.max, '<='],
  ] as const) {
    if (value === undefined) continue;
    const ref = 'CAST(' + bind(value) + ' AS TEXT)';
    clauses.push(`(length(${unit}),${unit}) ${op} (length(${ref}),${ref})`);
  }
  return clauses.join(' AND ');
}

export function flowAmountGate(
  d: Dialect,
  filter: FlowAmountFilter,
  ctes: string[],
  bind: Bind,
  period?: FlowPeriod,
) {
  function transferAsset(rule: AmountBounds) {
    const token = jsonText(d, 'e.payload', 'asset', 'tokenId');
    return `e.kind='transfer' AND e.asset=${bind(rule.asset)} AND ${token} ${rule.tokenId === undefined ? 'IS NULL' : '= ' + bind(rule.tokenId)}`;
  }
  if (filter.basis === 'transfer') return transferAsset(filter) + ' AND ' + bounds('e.amount', filter, bind);
  const qualifiers: string[] = [];
  if (filter.balance) {
    const rule = filter.balance;
    const key = bind(assetKey({ id: rule.asset, tokenId: rule.tokenId }));
    const amount = jsonText(d, 'data', 'amount');
    qualifiers.push(`SELECT node FROM profile_assets WHERE run=$1 AND id=${key} AND priority<>1 AND ${bounds(amount, rule, bind)}`);
  }
  if (filter.volume) {
    const asset = transferAsset(filter.volume);
    const dates = period ? ` AND e.ts>0 AND e.ts BETWEEN ${bind(period.from)} AND ${bind(period.to)}` : '';
    ctes.push(
      `wallet_legs AS MATERIALIZED (SELECT e.a,e.b,e.amount,${creditSQL(d, 'e.')} AS credit FROM events e WHERE e.run=$1 AND ${asset}${dates})`,
      `wallet_amounts AS (SELECT node,CAST(${sumUnits(d, 'amount')} AS TEXT) AS units FROM
        (SELECT a AS node,amount FROM wallet_legs UNION ALL SELECT b AS node,credit FROM wallet_legs WHERE b<>a) legs
        GROUP BY node HAVING COUNT(*)=COUNT(amount))`,
    );
    qualifiers.push('SELECT node FROM wallet_amounts WHERE ' + bounds('units', filter.volume, bind));
  }
  ctes.push(`matching_wallets AS MATERIALIZED (SELECT n.id AS node FROM nodes n WHERE n.run=$1
    AND n.type IN ('address','contract') AND n.id IN (${qualifiers.join(' INTERSECT ')}))`);
  return `(e.a IN (SELECT node FROM matching_wallets) ${filter.peers ? 'OR' : 'AND'} e.b IN (SELECT node FROM matching_wallets))`;
}

export async function amountAssets(q: Conn, d: Dialect, run: string) {
  const meta = (field: string, prefix: string[]) =>
    ['id', 'tokenId', 'symbol', 'decimals']
      .map(
        (key, i) =>
          jsonText(d, field, ...prefix, key) + ' AS ' + ['id', 'token', 'symbol', 'decimals'][i],
      )
      .join(',');
  const rows = await q.rows(
    `SELECT DISTINCT ${meta('payload', ['asset'])} FROM events WHERE run=$1 AND asset IS NOT NULL
    UNION SELECT DISTINCT ${meta('data', [])} FROM profile_assets WHERE run=$1 AND priority<>1`,
    [run],
  );
  const catalog = new Map<string, Asset>(),
    conflicts = new Set<string>();
  for (const row of rows) {
    const item: Asset = {
      id: row.id,
      symbol: row.symbol,
      decimals: row.decimals == null ? null : Number(row.decimals),
      ...(row.token == null ? {} : { tokenId: row.token }),
    };
    const key = assetKey(item);
    catalog.set(key, assetPrecision(catalog.get(key) ?? item, item, conflicts));
  }
  return [...catalog.values()].sort(
    (a, b) => a.symbol.localeCompare(b.symbol) || assetKey(a).localeCompare(assetKey(b)),
  );
}

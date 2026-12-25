import type { Asset, Relation, Run } from '../../../packages/core/model.ts';
import { creditSQL, jsonText, type Store } from '../sql.ts';
import { admitted, excluded } from '../storage/exclusions.ts';
import { allowedMovement } from './lookup.ts';
import { fail } from './reads.ts';

export interface SeedQuery {
  direction?: string;
  node?: string;
  side?: string;
  asset?: string;
  minimum?: string;
  before?: string;
  cursor?: string;
  tier?: string;
  view?: string;
}
export async function seedChoices(db: Store, run: Run, query: SeedQuery) {
  const { direction = 'forward', node, asset, minimum, cursor = '' } = query;
  const side = query.side ?? (direction === 'backward' ? 'received' : 'sent');
  const before = query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(query.before);
  const tier = Number(query.tier ?? 0);
  if (
    !['forward', 'backward'].includes(direction) ||
    !['sent', 'received', 'all'].includes(side) ||
    (node !== undefined &&
      (!/^(btc|eth|etc|bsc|sol|tron):account:.+$/.test(node) || node.length > 450)) ||
    (minimum !== undefined && (!asset || !/^[1-9]\d{0,99}$/.test(minimum))) ||
    (asset !== undefined && asset.length > 450) ||
    !Number.isSafeInteger(before) ||
    before < 0 ||
    ![0, 1].includes(tier) ||
    cursor.length > 1024
  )
    throw fail(400, 'Critères de transfert invalides.');
  const tx = !node && run.root.type === 'transaction';
  const anchor = node ?? (tx ? run.root.value : run.root.id);
  const args: (string | number)[] = [run.id, anchor];
  const bind = (value: string | number) => '$' + args.push(value);
  const sent = anchor.startsWith('btc:')
    ? "(e.a=$2 OR (e.position LIKE 'vout/%' AND EXISTS(SELECT 1 FROM events i WHERE i.run=e.run AND i.b=e.a AND i.a=$2 AND i.position LIKE 'vin/%')))"
    : 'e.a=$2';
  const endpoint = tx
    ? 'e.tx=$2 AND ' +
      jsonText(db.dialect, 'e.payload', 'proof', 'chain') +
      '=' +
      bind(run.root.chain)
    : side === 'received'
      ? 'e.b=$2'
      : side === 'all'
        ? '(' + sent + ' OR e.b=$2)'
        : sent;
  let where =
    "e.run=$1 AND e.kind='transfer' AND e.asset IS NOT NULL AND e.amount IS NOT NULL AND " +
    endpoint;
  if (asset) where += ' AND e.asset=' + bind(asset);
  if (!run.options.kinds.includes('transfer'))
    return query.view === 'assets' ? { assets: [] } : { items: [], next: null };
  if (run.options.assets.length)
    where += ' AND e.asset IN (' + run.options.assets.map(bind).join(',') + ')';
  if (run.options.after !== null) where += ' AND e.ts>=' + bind(run.options.after);
  if (run.options.before !== null) where += ' AND e.ts<=' + bind(run.options.before);
  if (query.view === 'assets') {
    const rows = await db.rows(
      'SELECT e.payload FROM event_records e JOIN (SELECT MIN(e.id) AS id FROM events e WHERE ' +
        where +
        ' AND ' +
        jsonText(db.dialect, 'e.payload', 'asset', 'tokenId') +
        ' IS NULL GROUP BY e.asset) a ON a.id=e.id WHERE e.run=$1 ORDER BY e.asset',
      args,
    );
    return { assets: rows.map((r) => (JSON.parse(r.payload) as Relation).asset as Asset) };
  }
  const amount = minimum ? bind(minimum) : undefined;
  const units = amount ? 'ltrim(' + creditSQL(db.dialect, 'e.') + ",'0')" : undefined;
  if (units)
    where +=
      ' AND (length(' + units + '),' + units + ') >= (length(' + amount + '),' + amount + ')';
  const ranking = units ? 'CASE WHEN ' + units + '=' + amount + ' THEN 0 ELSE 1 END' : '0';
  const blocked = await excluded(db, run.id);
  const items: { event: Relation; tier: number }[] = [];
  let atTier = tier,
    atTime = before,
    atId = cursor;
  const timeParam = '$' + (args.length + 1),
    idParam = '$' + (args.length + 2);
  const recent = `(ts < ${timeParam} OR (ts = ${timeParam} AND id < ${idParam}))`;
  const tierParam = '$' + (args.length + 3);
  const sql = amount
    ? `SELECT * FROM (
         SELECT e.id, e.ts, e.payload, ${ranking} AS tier FROM event_records e WHERE ${where}
       ) ranked
       WHERE tier > ${tierParam} OR (tier = ${tierParam} AND ${recent})
       ORDER BY tier, ts DESC, id DESC LIMIT 64`
    : `SELECT e.id, e.ts, e.payload, 0 AS tier FROM event_records e
       WHERE ${where} AND ${recent} ORDER BY e.ts DESC, e.id DESC LIMIT 64`;
  while (items.length < 26) {
    const rows = await db.rows(sql, [...args, atTime, atId, ...(amount ? [atTier] : [])]);
    for (const row of rows) {
      const event: Relation = JSON.parse(row.payload);
      if (allowedMovement(event, run.options) && admitted(event, blocked))
        items.push({ event, tier: Number(row.tier) });
      if (items.length === 26) break;
    }
    if (rows.length < 64 || items.length === 26) break;
    const last = rows.at(-1)!;
    atTier = Number(last.tier);
    atTime = Number(last.ts);
    atId = last.id;
  }
  const more = items.length > 25;
  if (more) items.pop();
  const last = items.at(-1);
  return {
    items: items.map((i) => i.event),
    next:
      more && last
        ? {
            before: last.event.proof.time,
            cursor: last.event.id,
            ...(minimum ? { tier: last.tier } : {}),
          }
        : null,
  };
}

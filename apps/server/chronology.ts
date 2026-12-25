import { outpoint, createdOutput } from '../../packages/core/outpoint.ts';
import { jsonText, type Conn } from './sql.ts';
import { vertex, type Evidence, type Relation } from '../../packages/core/model.ts';
import { evidenceOrder } from '../../packages/core/evidence-order.ts';
export { evidenceOrder } from '../../packages/core/evidence-order.ts';
export function spendsOutput(tx: string, position: string, parent?: string, n?: number) {
  const input = outpoint(parent, n);
  return input !== undefined && input === createdOutput({ tx, position });
}
export function follows(before: Relation, after: Relation) {
  if (before.id === after.id) return false;
  const sameTransaction = (a: Evidence, b: Evidence) =>
    a.chain === b.chain && a.tx === b.tx && a.blockHash === b.blockHash;
  // A verified bridge joins the two transaction receipts. Events in either receipt provide
  // transaction-level context, including mints executed before the final receipt log.
  if (
    before.kind === 'bridge' &&
    before.counterpart &&
    after.kind !== 'bridge' &&
    sameTransaction(before.counterpart, after.proof)
  )
    return true;
  if (
    after.kind === 'bridge' &&
    after.counterpart &&
    before.kind !== 'bridge' &&
    sameTransaction(before.proof, after.proof)
  )
    return true;
  if (before.to.id !== after.from.id) return false;
  const a = before.counterpart || before.proof,
    b = after.proof;
  if (
    a.chain !== b.chain ||
    a.height > b.height ||
    (a.height === b.height && a.blockHash !== b.blockHash)
  )
    return false;
  if (a.chain === 'btc' && a.position.startsWith('vout/') && b.position.startsWith('vin/')) {
    const input = b.raw as { txid?: string; vout?: number } | null;
    return !!input && spendsOutput(a.tx, a.position, input.txid, input.vout);
  }
  return evidenceOrder(a, b) < 0;
}
export async function chronology(
  q: Conn,
  run: string,
  id: string,
  direction: string,
  offset: number,
  limit: number,
  dialect: 'sqlite' | 'pg' = 'sqlite',
  cursor?: string,
) {
  const [row] = await q.rows('SELECT payload FROM event_records WHERE run=$1 AND id=$2', [run, id]);
  if (!row) return;
  const origin: Relation = JSON.parse(row.payload),
    forward = direction !== 'in';
  const endpoint = forward ? 'a' : 'b',
    participant = forward ? origin.to.id : origin.from.id;
  const pivot = forward && origin.counterpart ? origin.counterpart : origin.proof;
  const cmp = forward ? '>' : '<',
    order = forward ? 'ASC' : 'DESC';
  const args: any[] = [run, participant, pivot.height];
  const bind = (v: unknown) => '$' + args.push(v);
  // Only siblings in one block and bridge receipts need a decoded ordering decision.
  const btc =
    pivot.chain === 'btc' &&
    (forward ? pivot.position.startsWith('vout/') : pivot.position.startsWith('vin/'));
  const ref = pivot.raw as { txid?: string; vout?: number } | null;
  let ordinary = `${endpoint}=$2 AND kind<>'bridge' AND height${cmp}$3`;
  let siblings = `${endpoint}=$2 AND kind<>'bridge' AND height=$3`;
  if (btc) {
    ordinary = endpoint + '=$2 AND height=$3 AND 1=0';
    const match = forward
      ? jsonText(dialect, 'payload', 'proof', 'raw', 'txid') +
        '=' +
        bind(pivot.tx) +
        ' AND ' +
        jsonText(dialect, 'payload', 'proof', 'raw', 'vout') +
        '=' +
        bind(pivot.position.slice(5)) +
        " AND position LIKE 'vin/%'"
      : 'tx=' + bind(ref?.txid ?? '') + ' AND position=' + bind('vout/' + ref?.vout);
    siblings = `${endpoint}=$2 AND ${match} AND height${cmp}=$3`;
  }
  const link =
    origin.kind === 'bridge'
      ? 'tx=' + bind(pivot.tx)
      : "kind='bridge' AND " +
        endpoint +
        '=' +
        bind(vertex(pivot.chain, pivot.tx, 'transaction').id);
  const candidates = (where: string) => 'SELECT id,payload FROM event_records WHERE run=$1 AND ' + where;
  const related = await q.rows(
    [
      candidates(siblings),
      candidates("kind='bridge' AND " + endpoint + '=$2'),
      candidates(link),
    ].join(' UNION ALL '),
    args,
  );
  const extra = new Set<string>();
  for (const entry of related) {
    const e: Relation = JSON.parse(entry.payload);
    if (forward ? follows(origin, e) : follows(e, origin)) extra.add(e.id);
  }
  const params = args.slice(0, 3);
  const ids =
    dialect === 'pg'
      ? 'SELECT jsonb_array_elements_text($4::jsonb)'
      : 'SELECT value FROM json_each($4)';
  // Independent range and primary-key seeks avoid an OR scan of a large dossier.
  const arms = [ordinary];
  if (extra.size) {
    params.push(JSON.stringify([...extra]));
    arms.push('id IN (' + ids + ') AND NOT (' + ordinary + ')');
  }
  const matching = (cols: string, after = '') =>
    arms
      .map((where) => 'SELECT ' + cols + ' FROM event_records WHERE run=$1 AND ' + where + after)
      .join(' UNION ALL ');
  const [count] = await q.rows('SELECT COUNT(*) AS n FROM (' + matching('id') + ') m', params);
  const position = decodeCursor(cursor, 2);
  let after = '';
  if (position) {
    const h = '$' + params.push(position[0]),
      k = '$' + params.push(position[1]);
    after = ' AND (height' + cmp + h + ' OR (height=' + h + ' AND id>' + k + '))';
  }
  const size = '$' + params.push(limit),
    skip = '$' + params.push(position ? 0 : offset);
  const rows = await q.rows(
    matching('payload,height,id', after) +
      ' ORDER BY height ' +
      order +
      ',id LIMIT ' +
      size +
      ' OFFSET ' +
      skip,
    params,
  );
  const last = rows.at(-1);
  return {
    origin,
    items: rows.map((r) => JSON.parse(r.payload) as Relation),
    total: Number(count.n),
    nextCursor: last && rows.length === limit ? JSON.stringify([last.height, last.id]) : undefined,
  };
}
export function decodeCursor(
  value: string | undefined,
  length: number,
): (string | number)[] | undefined {
  if (!value) return;
  try {
    const parts = JSON.parse(value);
    if (
      Array.isArray(parts) &&
      parts.length === length &&
      typeof parts.at(-1) === 'string' &&
      parts.at(-1).length <= 2048 &&
      parts.slice(0, -1).every(Number.isSafeInteger)
    )
      return parts;
  } catch {}
  throw Object.assign(Error('Curseur de lecture invalide.'), { statusCode: 400 });
}

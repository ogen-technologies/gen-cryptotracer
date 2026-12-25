import { jsonText, type Store } from './sql.ts';
// Include both receipts of a verified bridge, each anchored to its native chain.
export function receiptScope(dialect: Store['dialect']) {
  const part = (...keys: string[]) => jsonText(dialect, 'payload', ...keys);
  const chain = dialect === 'pg' ? "split_part(a,':',1)" : "substr(a,1,instr(a,':')-1)";
  return `WITH required AS (
    SELECT ${chain} AS chain,tx,MIN(id) AS event,'proof' AS side FROM events WHERE run=$1 GROUP BY ${chain},tx
    UNION ALL SELECT ${part('counterpart', 'chain')},${part('counterpart', 'tx')},MIN(id),'counterpart'
    FROM events WHERE run=$1 AND kind='bridge' AND ${part('counterpart', 'tx')} IS NOT NULL GROUP BY ${part('counterpart', 'chain')},${part('counterpart', 'tx')}
  ), absent AS (SELECT t.chain,t.tx,MIN(t.event) AS event FROM required t
    WHERE NOT EXISTS (SELECT 1 FROM receipts r WHERE r.run=$1 AND r.chain=t.chain AND r.tx=t.tx) GROUP BY t.chain,t.tx) `;
}

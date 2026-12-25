import { initialMapNodes, type MapDates, type MapDetail } from '../../packages/core/map-view.ts';
import type { Run } from '../../packages/core/model.ts';
import { mapProjection } from './map.ts';
import { jsonText, receivedTransaction, type Conn, type Store } from './sql.ts';

/** Date real vertices before folding their members. Transaction vertices use their own proof. */
export async function mapDates(
  q: Conn, dialect: Store['dialect'], run: Run, detail: MapDetail, focus?: string,
): Promise<MapDates> {
  const grouped = detail.mode === 'compact' || Object.keys(detail.groups).length > 0 ||
    (detail.mode === 'auto' && run.nodes > initialMapNodes);
  const { ctes, args } = grouped ? mapProjection(q, run, detail) : {
    ctes: ['mapped AS (SELECT id,id AS shown,parent,chain,value,type FROM node_records WHERE run=$1)'],
    args: [run.id] as unknown[],
  };
  if (focus) {
    args.push(focus);
    ctes.push(`trail(id) AS (SELECT id FROM mapped WHERE id=$${args.length}
      UNION SELECT m.parent FROM mapped m JOIN trail t ON t.id=m.id WHERE m.parent IS NOT NULL)`);
  }
  const chain = dialect === 'pg' ? "split_part(a,':',1)" : "substr(a,1,instr(a,':')-1)";
  const arrival = 'CAST(' + jsonText(dialect, 'payload', 'counterpart', 'time') + ' AS BIGINT)';
  const receipt = 'CAST(' + jsonText(dialect, 'r.data', 'proof', 'time') + ' AS BIGINT)';
  ctes.push(
    'visible AS (SELECT id,shown,chain,value,type FROM mapped' + (focus ? ' WHERE id IN (SELECT id FROM trail)' : '') + ')',
    `proofs AS MATERIALIZED (SELECT a,b,ts,${chain}||':tx:'||tx AS sent_tx,
      CASE WHEN kind IN ('transfer','approval') THEN asset END AS token,
      CASE WHEN kind='bridge' THEN ${arrival} ELSE ts END AS arrival,
      CASE WHEN kind='bridge' THEN ${receivedTransaction(dialect)} END AS received_tx
      FROM events WHERE run=$1)`,
    `observations(id,stamp,is_tx) AS (
      SELECT a,ts,FALSE FROM proofs WHERE ts>0
      UNION ALL SELECT b,arrival,FALSE FROM proofs WHERE arrival>0
      UNION ALL SELECT sent_tx,ts,TRUE FROM proofs WHERE ts>0
      UNION ALL SELECT received_tx,arrival,TRUE FROM proofs WHERE received_tx IS NOT NULL AND arrival>0
      UNION ALL SELECT n.id,t.stamp,FALSE FROM visible n
        JOIN (SELECT token,MIN(ts) AS stamp FROM proofs WHERE token IS NOT NULL AND ts>0 GROUP BY token) t
        ON t.token=n.chain||':'||n.value WHERE n.type<>'transaction' AND n.value<>'native'
      UNION ALL SELECT n.id,${receipt},TRUE FROM visible n JOIN receipt_records r
        ON r.run=$1 AND r.chain=n.chain AND r.tx=n.value WHERE n.type='transaction')`,
  );
  const rows = await q.rows('WITH RECURSIVE ' + ctes.join(',') +
    ' SELECT n.shown,MIN(o.stamp) AS stamp FROM visible n JOIN observations o ON o.id=n.id' +
    " WHERE (n.type='transaction')=o.is_tx AND o.stamp BETWEEN 1 AND 8640000000000000 GROUP BY n.shown ORDER BY n.shown", args);
  return rows.map(({ shown, stamp }) => [shown, Number(stamp)]);
}

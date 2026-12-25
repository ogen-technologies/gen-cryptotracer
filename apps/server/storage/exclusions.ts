import type { Relation } from '../../../packages/core/model.ts';
import type { Conn } from '../sql.ts';
export async function excluded(q: Conn, run: string) {
  return new Set(
    (await q.rows(`SELECT node FROM branch_nodes WHERE run=$1 OR run=(SELECT a.id FROM runs r
      JOIN runs a ON a.project=r.project AND a.role='atlas' WHERE r.id=$1)`, [run])).map((r) => String(r.node)),
  );
}
export function admitted(e: Relation, blocked: Set<string>) {
  return (
    !blocked.size ||
    !(
      blocked.has(e.from.id) ||
      blocked.has(e.to.id) ||
      blocked.has(e.proof.chain + ':tx:' + e.proof.tx) ||
      (e.counterpart && blocked.has(e.counterpart.chain + ':tx:' + e.counterpart.tx))
    )
  );
}

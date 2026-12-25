import type { Conn } from './sql.ts';

export interface ConnectionStep {
  from: string;
  to: string;
  event: string;
}
// Breadth-first over documented relations. Transaction seeds are attached through their own receipts.
export async function evidencedPath(q: Conn, run: string, a: string, b: string) {
  const parent = new Map<string, ConnectionStep | null>([[a, null]]);
  let frontier = [a],
    truncated = false;
  const limit = 12000;
  while (frontier.length && !parent.has(b) && !truncated) {
    const next: string[] = [];
    for (let i = 0; i < frontier.length && !parent.has(b); i += 100) {
      const part = frontier.slice(i, i + 100),
        ids = part.map((_, j) => '$' + (j + 2)).join(',');
      const rows = await q.rows<ConnectionStep>(
        `WITH edges AS (
        SELECT a AS src,b AS dst,id FROM events WHERE run=$1 AND a IN (${ids})
        UNION ALL SELECT b,a,id FROM events WHERE run=$1 AND b IN (${ids})
        UNION ALL SELECT t.id,e.a,e.id FROM nodes t JOIN events e ON e.run=t.run AND e.tx=t.value AND e.a LIKE t.chain||':%' WHERE t.run=$1 AND t.type='transaction' AND t.id IN (${ids})
        UNION ALL SELECT t.id,e.b,e.id FROM nodes t JOIN events e ON e.run=t.run AND e.tx=t.value AND e.a LIKE t.chain||':%' WHERE t.run=$1 AND t.type='transaction' AND t.id IN (${ids})
        UNION ALL SELECT e.a,t.id,e.id FROM events e JOIN nodes t ON t.run=e.run AND t.value=e.tx AND t.type='transaction' AND e.a LIKE t.chain||':%' WHERE e.run=$1 AND e.a IN (${ids})
        UNION ALL SELECT e.b,t.id,e.id FROM events e JOIN nodes t ON t.run=e.run AND t.value=e.tx AND t.type='transaction' AND e.a LIKE t.chain||':%' WHERE e.run=$1 AND e.b IN (${ids})
      ) SELECT src AS "from",dst AS "to",MIN(id) AS event FROM edges WHERE src<>dst GROUP BY src,dst ORDER BY src,dst LIMIT ${limit + 1}`,
        [run, ...part],
      );
      truncated ||= rows.length > limit;
      for (const step of rows) {
        if (parent.has(step.to)) continue;
        parent.set(step.to, step);
        next.push(step.to);
        if (step.to === b) break;
      }
      if (parent.size >= limit) {
        truncated = true;
        break;
      }
    }
    frontier = next;
  }
  const steps: ConnectionStep[] = [];
  let cursor = b;
  while (parent.get(cursor)) {
    const step = parent.get(cursor)!;
    steps.push(step);
    cursor = step.from;
  }
  return { found: parent.has(b), truncated: !parent.has(b) && truncated, steps: steps.reverse() };
}

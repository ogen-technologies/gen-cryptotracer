import { pendingJobs } from './job-scope.ts';
import { edgeFacts } from './atlas-facts.ts';
import { readStorageStatus, storageFields, storageJoins } from './storage/status.ts';
import type { Conn, Row } from './sql.ts';
import { asNode, projectedGraph, addReceiptLinks, mapProjection, markMajorTransfers } from './map.ts';
import { defaultDetail, initialMapNodes, type MapDetail } from '../../packages/core/map-view.ts';
import type { Run, GraphNode, Graph, GraphCounts } from '../../packages/core/model.ts';
export async function getRun(q: Conn, id: string, countPending = true): Promise<Run | undefined> {
  if (q.scopeRun) return q.scopeRun();
  const [r] = await q.rows(
    'SELECT r.*,' + (countPending ? pendingJobs(q) : '0') + " AS pending FROM runs r WHERE r.id=$1 AND r.status<>'deleting'",
    [id],
  );
  return r && runFromRow(r);
}
/** Keep the requested archive order and use one indexed query per batch on the snapshot connection. */
export async function selectedRuns(q: Conn, ids: string[], countPending = true): Promise<Run[]> {
  const found = new Map<string, Run>();
  for (let i = 0; i < ids.length; i += 512) {
    const batch = ids.slice(i, i + 512);
    const slots = batch.map((_, n) => '$' + (n + 1)).join(',');
    const rows = await q.rows(`SELECT r.*,${countPending ? pendingJobs(q) : '0'} AS pending FROM runs r
      WHERE r.id IN (${slots}) AND r.status<>'deleting'`, batch);
    for (const row of rows) found.set(row.id, runFromRow(row));
  }
  return ids.map(id => {
    const run = found.get(id);
    if (!run) throw Object.assign(Error('Dossier introuvable.'), { statusCode: 404 });
    return run;
  });
}
// Keep storage joins out of the collector hot path and the offline archive reader.
export async function runWithStorage(q: Conn, id: string, countPending = true): Promise<Run | undefined> {
  const [row] = await q.rows(
    `SELECT r.*,${countPending ? pendingJobs(q) : '0'} AS pending,${storageFields}
     FROM runs r ${storageJoins} WHERE r.id=$1 AND r.status<>'deleting'`, [id],
  );
  return row && runFromRow(row);
}
export async function listRuns(q: Conn) {
  const rows = await q.rows(`SELECT r.*,${pendingJobs(q)} AS pending,${storageFields}
    FROM runs r ${storageJoins}
    WHERE r.status<>'deleting' AND r.role IN ('primary','legacy')
      AND NOT EXISTS(SELECT 1 FROM primary_nodes n WHERE n.run=r.id AND n.enabled=0)
    ORDER BY r.example,r.created DESC,r.id`);
  return rows.map(runFromRow);
}
export function runFromRow(r: Row): Run {
  const capacity = r.case_limit != null ? readStorageStatus(r) : undefined;
  return {
    ...(capacity?.storageLevel ? { ...capacity, storageLevel: capacity.storageLevel } : {}),
    id: r.id,
    ...(r.role && r.role !== 'legacy' ? { role: r.role } : {}),
    name: r.name,
    ...(r.project ? { project: r.project } : {}),
    root: JSON.parse(r.root),
    options: JSON.parse(r.settings),
    status: r.status,
    created: r.created,
    revision: r.revision,
    graphRevision: r.graph_revision,
    structureRevision: r.structure_revision,
    marksRevision: r.marks_revision ?? 0,
    anchors: JSON.parse(r.anchors),
    example: !!r.example,
    reason: r.reason,
    nodes: r.node_count,
    events: r.event_count,
    pending: Number(r.pending),
  };
}
// Sparse views retain the same orbital slots as the full graph, using the sibling index.
const siblingSlot = (alias: 't' | 'n') => `(SELECT COUNT(*) FROM node_records sibling
  WHERE sibling.run=${alias}.run AND sibling.parent=${alias}.parent
  AND (sibling.map_order,sibling.id)<(${alias}.map_order,${alias}.id)) AS orbit_slot`;
export async function pathTo(q: Conn, id: string, node: string, orbitalSlots = false, evidenceRun = id) {
  const rows = await q.rows(
    `WITH RECURSIVE trail AS (SELECT * FROM node_records WHERE run=$1 AND id=$2 UNION SELECT p.* FROM node_records p JOIN trail child ON p.run=child.run AND p.id=child.parent) SELECT t.*,${orbitalSlots ? siblingSlot('t') + ',' : ''}e.kind AS discovery_kind,e.a AS discovery_sender FROM trail t LEFT JOIN events e ON e.run=$3 AND e.id=t.via`,
    [id, node, evidenceRun],
  );
  const parents = new Map(rows.map((row) => [row.id, row]));
  const path: GraphNode[] = [],
    events: string[] = [];
  while (node && parents.has(node)) {
    const row = parents.get(node)!;
    parents.delete(node);
    path.push(asNode(row, q.atlasPoint));
    if (row.via) events.push(row.via);
    node = row.parent;
  }
  return { nodes: path.reverse(), events: events.reverse() };
}
function projected(run: Run, detail: MapDetail) {
  return (
    detail.mode === 'compact' ||
    Object.keys(detail.groups).length > 0 ||
    (detail.mode === 'auto' && run.nodes > initialMapNodes)
  );
}
export async function graphCounts(q: Conn, run: Run, detail = defaultDetail): Promise<GraphCounts> {
  const projection = projected(run, detail) ? mapProjection(q, run, detail) : undefined;
  const sql = projection
    ? 'WITH ' +
      projection.ctes.join(',') +
      ', ' +
      edgeFacts(q) +
      ' SELECT a.shown AS src,b.shown AS dst,e.kind,SUM(e.n) AS n,MIN(e.evidence) AS proof FROM edges e JOIN mapped a ON a.id=e.a JOIN mapped b ON b.id=e.b GROUP BY a.shown,b.shown,e.kind'
    : 'WITH ' +
      edgeFacts(q) +
      ' SELECT a AS src,b AS dst,kind,SUM(n) AS n,MIN(evidence) AS proof FROM edges GROUP BY a,b,kind';
  const rows = await q.rows(sql, projection?.args ?? [run.id]);
  const edges: Graph['edges'] = rows.map(r => ({ from: r.src, to: r.dst, kind: r.kind, count: Number(r.n), id: r.proof }));
  await markMajorTransfers(q, run, edges, projection);
  return {
    graphRevision: run.graphRevision,
    totalEvents: run.events,
    counts: edges.map(e => e.majorTransfer ? [e.from,e.to,e.kind,e.count,e.id,true] : [e.from,e.to,e.kind,e.count,e.id]),
  };
}
export async function graph(
  q: Conn,
  r: Run,
  focus?: string,
  pathOnly = false,
  detail: MapDetail = defaultDetail,
): Promise<Graph> {
  let nodes: GraphNode[], edges: Graph['edges'];
  let overview: Row[] = [];
  if (!focus) {
    if (projected(r, detail)) return projectedGraph(q, r, detail);
    overview = await q.rows(
      'WITH ' +
        edgeFacts(q) +
        ' SELECT a,b,kind,SUM(n) AS n,MIN(evidence) AS evidence FROM edges GROUP BY a,b,kind',
      [r.id],
    );
  }
  if (focus) {
    const path = await pathTo(q, r.id, focus, true);
    const list: Row[] = pathOnly
      ? []
      : await q.rows(
          'SELECT id,a,b,kind FROM events WHERE run=$1 AND (a=$2 OR b=$2) ORDER BY ts DESC,id LIMIT 180',
          [r.id, focus],
        );
    const seen = new Set(list.map((e) => e.id));
    const missing = path.events.filter((id) => !seen.has(id));
    for (let i = 0; i < missing.length; i += 400) {
      const batch = missing.slice(i, i + 400);
      list.push(
        ...(await q.rows(
          'SELECT id,a,b,kind FROM events WHERE run=$1 AND id IN (' +
            batch.map((_, j) => '$' + (j + 2)).join(',') +
            ')',
          [r.id, ...batch],
        )),
      );
    }
    nodes = [...path.nodes];
    const known = new Set(nodes.map((n) => n.id));
    const endpoints = new Set(list.flatMap((e) => [e.a, e.b]));
    // Keep the real root in view even if an old or incomplete trail stops early.
    if (nodes.length) endpoints.add(r.root.id);
    const ids = [...endpoints].filter((id) => !known.has(id));
    for (let i = 0; i < ids.length; i += 400) {
      const batch = ids.slice(i, i + 400);
      const rows = await q.rows(
        'SELECT n.*,' +
          siblingSlot('n') +
          ' FROM node_records n WHERE n.run=$1 AND n.id IN (' +
          batch.map((_, j) => '$' + (j + 2)).join(',') +
          ')',
        [r.id, ...batch],
      );
      nodes.push(...rows.map(row => asNode(row, q.atlasPoint)));
    }
    edges = list.map((e) => ({
      id: e.id,
      from: e.a,
      to: e.b,
      kind: e.kind,
      count: 1,
      eventId: e.id,
    }));
  } else {
    nodes = (
      await q.rows(
        'SELECT n.*,ROW_NUMBER() OVER (PARTITION BY n.parent ORDER BY n.map_order,n.id)-1 AS orbit_slot,e.kind AS discovery_kind,e.a AS discovery_sender FROM node_records n LEFT JOIN events e ON e.run=n.run AND e.id=n.via WHERE n.run=$1 ORDER BY n.depth,n.id',
        [r.id],
      )
    ).map(row => asNode(row, q.atlasPoint));
    edges = overview.map((e) => ({
      id: e.evidence,
      from: e.a,
      to: e.b,
      kind: e.kind,
      count: Number(e.n),
      eventId: e.evidence,
    }));
  }
  const visible = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    const p = n.parent ? visible.get(n.parent) : undefined;
    if (p && !n.via)
      edges.push({ id: 'role/' + p.id + '/' + n.id, from: p.id, to: n.id, kind: 'call', count: 0 });
  }
  if (!focus && nodes.some((n) => n.seed && n.type === 'transaction' && n.chain !== 'btc'))
    await addReceiptLinks(q, r.id, edges);
  if (!focus) await markMajorTransfers(q, r, edges);
  return {
    graphRevision: r.graphRevision,
    structureRevision: r.structureRevision,
    nodes,
    edges,
    grouped: false,
    totalNodes: r.nodes,
    totalEvents: r.events,
  };
}

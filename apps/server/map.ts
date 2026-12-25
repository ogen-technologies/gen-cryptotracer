import { edgeFacts } from './atlas-facts.ts';
import { publicLabel } from '../../packages/core/labels.ts';
import { initialMapNodes, nodeNames, overviewLinkBudget, projectMapDetail, type MapDetail } from '../../packages/core/map-view.ts';
import type { Graph, GraphNode, Run } from '../../packages/core/model.ts';
import type { Conn, Row, Store } from './sql.ts';

export function readMapSnapshot<T>(db: Store, read: (q: Conn) => Promise<T>, isolated = false) {
  const snapshot = isolated ? db.isolatedSnapshot ?? db.snapshot : db.snapshot;
  return snapshot(async q => {
    if (db.dialect === 'pg' && q.scopeRun) {
      // These joins scan entire deduplicated sets. A nested loop over two unindexed sets
      // rescans the project for every vertex. Keep the planner settings local to this snapshot.
      await q.rows("SELECT set_config('enable_nestloop','off',true),set_config('jit','off',true)");
    }
    return read(q);
  });
}

export function asNode(r: Row, atlasPoint?: string): GraphNode {
  const homePoint = r.home_point ?? atlasPoint;
  const pointIds = r.point_ids ? String(r.point_ids).split(',') : atlasPoint && !Number(r.n) ? [atlasPoint] : undefined;
  return {
    id: r.id,
    ...(homePoint ? { homePoint } : {}),
    ...(pointIds ? { pointIds } : {}),
    chain: r.chain,
    value: r.value,
    type: r.type,
    label: r.label || publicLabel(r as { id: string })?.name || undefined,
    depth: r.depth,
    seed: r.depth === 0 && !r.parent && !Number(r.n),
    orbitSlot: r.orbit_slot == null ? undefined : Number(r.orbit_slot),
    parent: r.parent || undefined,
    via: r.via || undefined,
    discovery: r.discovery_kind
      ? { kind: r.discovery_kind, incoming: r.discovery_sender === r.id }
      : undefined,
  };
}

// A seeded account-chain transaction documents its participants even when another branch found them first.
export const seedParticipants = `SELECT t.id AS seed,e.a AS participant,e.id AS proof FROM node_records t JOIN events e
  ON e.run=t.run AND e.tx=t.value AND e.a LIKE t.chain||':%' WHERE t.run=$1 AND t.type='transaction' AND t.chain<>'btc' AND t.depth=0 AND t.parent IS NULL
  UNION ALL SELECT t.id,e.b,e.id FROM node_records t JOIN events e
  ON e.run=t.run AND e.tx=t.value AND e.a LIKE t.chain||':%' WHERE t.run=$1 AND t.type='transaction' AND t.chain<>'btc' AND t.depth=0 AND t.parent IS NULL`;
export async function addReceiptLinks(q:Conn,run:string,edges:Graph['edges'],projection?:{sql:string;args:unknown[]}) {
  const withMap = projection ? projection.sql + ', ' : 'WITH ';
  const sql = withMap+'participants AS ('+seedParticipants+') '+
    (projection ? 'SELECT p.seed,m.shown AS node,MIN(p.proof) AS proof FROM participants p JOIN mapped m ON m.id=p.participant WHERE p.seed<>m.shown GROUP BY p.seed,m.shown'
      : 'SELECT seed,participant AS node,MIN(proof) AS proof FROM participants WHERE seed<>participant GROUP BY seed,participant');
  const existing = new Map(edges.filter(e=>!e.count).map(e=>[e.id,e]));
  for (const r of await q.rows(sql,projection?.args??[run])) {
    const id='role/'+r.seed+'/'+r.node, prior=existing.get(id);
    if (prior) prior.eventId=r.proof;
    else edges.push({id,from:r.seed,to:r.node,kind:'call',count:0,eventId:r.proof});
  }
}

/** Project each stored vertex onto exactly one visible vertex before counting its transfers. */
export function mapProjection(q: Conn, run: Run, detail: MapDetail, withSlots = false) {
  const args: unknown[] = [run.id, run.root.id];
  const bind = (v: unknown) => {
    args.push(v);
    return '$' + args.length;
  };
  const band = 'CASE WHEN depth>=6 THEN 6 ELSE depth END';
  const groupPoint = run.atlasMulti ? 'n.home_point' : q.atlasPoint ? 'n.run' : '';
  const slots = withSlots
    ? 'ROW_NUMBER() OVER (PARTITION BY parent ORDER BY map_order,id)-1 AS orbit_slot,'
    : '';
  const ctes = [
    `members AS (SELECT n.*, ${slots} ${band} AS band,
    CASE WHEN id=$2 OR (depth=0 AND parent IS NULL) THEN id ELSE 'group:'||chain||':'||CAST((${band}) AS TEXT)||':'||type${groupPoint ? "||':'||" + groupPoint : ''} END AS bucket
    FROM node_records n WHERE run=$1)`,
  ];
  const rules = Object.entries(projectMapDetail(detail, run.atlasMulti ? run.id : q.atlasPoint).groups);
  const partial = rules.some(([, n]) => n > 0);
  const source = partial ? 'ranked' : 'members';
  if (partial)
    ctes.push(
      'ranked AS (SELECT m.*,ROW_NUMBER() OVER (PARTITION BY bucket ORDER BY map_order,id) AS position FROM members m)',
    );
  let joins = '';
  const cases = ['WHEN m.id=$2 OR (m.depth=0 AND m.parent IS NULL) THEN m.id'];
  if (detail.pin) cases.push('WHEN m.id=' + bind(detail.pin) + ' THEN m.id');
  if (detail.near) {
    const center = bind(detail.near);
    ctes.push(`neighbors AS (SELECT a AS id FROM events WHERE run=$1 AND b=${center}
      UNION SELECT b FROM events WHERE run=$1 AND a=${center}
      UNION SELECT child.id FROM node_records child JOIN node_records parent ON parent.run=child.run AND parent.id=child.parent WHERE child.run=$1 AND parent.id=${center} AND child.via IS NULL
      UNION SELECT parent.id FROM node_records child JOIN node_records parent ON parent.run=child.run AND parent.id=child.parent WHERE child.run=$1 AND child.id=${center} AND child.via IS NULL)`);
    joins += ' LEFT JOIN neighbors h ON h.id=m.id';
    cases.push('WHEN m.id=' + center + ' OR h.id IS NOT NULL THEN m.id');
  }
  if (rules.length) {
    const values = rules.map(([id, n]) => `(CAST(${bind(id)} AS TEXT),CAST(${bind(n)} AS BIGINT))`);
    ctes.push('choices(bucket,amount) AS (VALUES ' + values.join(',') + ')');
    joins += ' LEFT JOIN choices c ON c.bucket=m.bucket';
    cases.push(
      'WHEN c.bucket IS NOT NULL THEN CASE WHEN c.amount=-1' +
        (partial ? ' OR m.position<=c.amount' : '') +
        ' THEN m.id ELSE m.bucket END',
    );
  }
  if (detail.mode === 'auto') {
    ctes.push(
      run.atlasMulti ? 'initial AS (SELECT id FROM (SELECT id,home_point,map_order,ROW_NUMBER() OVER (PARTITION BY home_point ORDER BY map_order,id) AS pos FROM node_records WHERE run=$1) fair ORDER BY pos,home_point,id LIMIT '+initialMapNodes+')'
        : 'initial AS (SELECT id FROM node_records WHERE run=$1 ORDER BY map_order,id LIMIT '+initialMapNodes+')',
    );
    joins += ' LEFT JOIN initial i ON i.id=m.id';
    cases.push('WHEN i.id IS NOT NULL THEN m.id');
  }
  ctes.push(
    'mapped AS MATERIALIZED (SELECT m.*, CASE ' +
      cases.join(' ') +
      ' ELSE ' +
      (detail.mode === 'full' ? 'm.id' : 'm.bucket') +
      ' END AS shown FROM ' +
      source +
      ' m' +
      joins +
      ')',
  );
  return { ctes, args };
}

export async function projectedGraph(q: Conn, run: Run, detail: MapDetail): Promise<Graph> {
  const { ctes, args } = mapProjection(q, run, detail, true);
  const withMap = 'WITH ' + ctes.join(',') + ' ';
  const rows = await q.rows(
    withMap +
      `
    SELECT m.id AS id,m.chain,m.value,m.type,m.label,m.depth AS depth,p.shown AS parent,m.via,e.kind AS discovery_kind,e.a AS discovery_sender,CASE WHEN m.parent=p.shown THEN m.orbit_slot END AS orbit_slot,0 AS n${run.atlasMulti ? ',m.home_point,m.point_ids' : q.durableAtlas ? ',m.point_ids' : ''}
    FROM mapped m LEFT JOIN mapped p ON p.id=m.parent LEFT JOIN events e ON e.run=$1 AND e.id=m.via WHERE m.id=m.shown
    UNION ALL
    SELECT m.shown,m.chain,m.shown,m.type,NULL,m.band,NULL,NULL,NULL,NULL,NULL,COUNT(*)${run.atlasMulti ? ',MIN(m.home_point),NULL' : q.durableAtlas ? ',NULL' : ''}
    FROM mapped m WHERE m.id<>m.shown GROUP BY m.shown,m.chain,m.type,m.band
    ORDER BY depth,id`,
    args,
  );
  const nodes = rows.map((row) => {
    const n = asNode(row, q.atlasPoint),
      count = Number(row.n);
    if (count) {
      n.count = count;
      n.label = count + ' ' + nodeNames[n.type][count === 1 ? 0 : 1];
    }
    return n;
  });
  const flows = await q.rows(
    withMap +
      ', ' +
      edgeFacts(q) +
      ' ' +
      `
    SELECT a.shown AS src,b.shown AS dst,e.kind AS kind,SUM(e.n) AS n,MIN(e.evidence) AS evidence,0 AS ancestry
    FROM edges e JOIN mapped a ON a.id=e.a JOIN mapped b ON b.id=e.b GROUP BY a.shown,b.shown,e.kind
    UNION ALL
    SELECT DISTINCT p.shown,n.shown,'call',0,NULL,0 FROM mapped n JOIN mapped p ON p.id=n.parent
    WHERE n.via IS NULL
    UNION ALL
    SELECT DISTINCT p.shown,n.shown,NULL,0,NULL,1 FROM mapped n JOIN mapped p ON p.id=n.parent
    LEFT JOIN events proof ON proof.run=$1 AND proof.id=n.via
    WHERE n.id<>n.shown AND p.shown<>n.shown AND (n.via IS NULL OR
      (proof.a=n.id AND proof.b=n.parent) OR (proof.b=n.id AND proof.a=n.parent))`,
    args,
  );
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges: Graph['edges'] = [];
  for (const e of flows) {
    if (e.ancestry) {
      const child = byId.get(e.dst)!;
      (child.groupParents ??= []).push(e.src);
    } else
      edges.push({
        id: e.evidence ?? 'role/' + e.src + '/' + e.dst,
        from: e.src,
        to: e.dst,
        kind: e.kind,
        count: Number(e.n),
        eventId: e.evidence ?? undefined,
      });
  }
  if (nodes.some((n) => n.seed && n.type === 'transaction' && n.chain !== 'btc'))
    await addReceiptLinks(q, run.id, edges, { sql: withMap, args });
  for (const node of nodes) node.groupParents?.sort();
  await markMajorTransfers(q, run, edges, { ctes, args });
  return {
    graphRevision: run.graphRevision,
    structureRevision: run.structureRevision,
    nodes,
    edges,
    grouped: nodes.some((n) => n.count),
    totalNodes: run.nodes,
    totalEvents: run.events,
  };
}

// Rank amounts on original receipts, before projecting the winners into any collapsed groups.
export async function largestTransferPairs(
  q: Conn,
  args: unknown[],
  ctes: string[],
  gate: string,
  projected: boolean,
) {
  const ranks = `ranked_transfers AS (
    SELECT e.a,e.b,ROW_NUMBER() OVER (PARTITION BY e.asset ORDER BY length(ltrim(e.amount,'0')) DESC,
      ltrim(e.amount,'0') DESC,e.id) AS transfer_rank FROM events e WHERE ${gate} AND e.kind='transfer'
      AND e.asset IS NOT NULL AND e.amount IS NOT NULL AND ltrim(e.amount,'0')<>'')`;
  const query = projected
    ? 'SELECT DISTINCT a.shown AS src,b.shown AS dst FROM ranked_transfers t JOIN mapped a ON a.id=t.a JOIN mapped b ON b.id=t.b WHERE t.transfer_rank<=5'
    : 'SELECT DISTINCT t.a AS src,t.b AS dst FROM ranked_transfers t WHERE t.transfer_rank<=5';
  return q.rows('WITH ' + [...ctes, ranks].join(',') + ' ' + query, args);
}

export async function markMajorTransfers(
  q: Conn, run: Run, edges: Graph['edges'], projection?: ReturnType<typeof mapProjection>,
) {
  if (edges.length <= overviewLinkBudget) return;
  const rows = await largestTransferPairs(q, projection?.args ?? [run.id], projection?.ctes ?? [], 'e.run=$1', !!projection);
  const ranked = new Set(rows.map(({ src, dst }) => JSON.stringify([src, dst])));
  for (const edge of edges)
    if (edge.kind === 'transfer' && ranked.has(JSON.stringify([edge.from, edge.to]))) edge.majorTransfer = true;
}

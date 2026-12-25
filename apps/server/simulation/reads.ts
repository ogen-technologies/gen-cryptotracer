import { researchProgress } from './research.ts';
import type {
  Simulation,
  Enrichment,
  Reading,
  Scenario,
  SimulationPage,
  SimulationView,
  SimulationOverview,
  ScenarioSummary,
} from '../../../packages/core/simulation.ts';
import { summarizeScenario } from '../../../packages/core/simulation.ts';
import type { Relation } from '../../../packages/core/model.ts';
import type { Conn, Row } from '../sql.ts';
import type { Decoded } from '../adapters/base.ts';
import { receiptFee } from './fee.ts';
export const fail = (statusCode: number, msg: string) => Object.assign(Error(msg), { statusCode });
export async function folderScenario(q: Conn, atlas: string, simulation: string) {
  const [owner] = await q.rows<{ run: string; version: string }>(
    `SELECT v.run,v.id AS version FROM simulations s JOIN sim_versions v ON v.id=s.version
     JOIN folders f ON f.id=v.run JOIN runs a ON a.project=f.project JOIN runs r ON r.id=f.id
     WHERE s.id=$1 AND a.id=$2 AND a.role='atlas' AND r.status<>'deleting'`, [simulation, atlas],
  );
  if (!owner) throw fail(404, 'Simulation introuvable.');
  return owner;
}
const select =
  'SELECT s.*,v.run,v.coverage,v.revision FROM simulations s JOIN sim_versions v ON v.id=s.version ';
export const isUpstreamModel = (identity: string) =>
  identity.startsWith('3/') || identity.startsWith('4/');
const decode = (r: Row): Simulation => ({
  id: r.id,
  research: r.settings ? JSON.parse(r.settings) : undefined,
  version: r.version,
  model: Number(r.identity.split('/')[0]) || 1,
  direction: isUpstreamModel(r.identity) ? 'backward' : 'forward',
  reading:
    r.identity.split('/')[1] === 'whole'
      ? 'whole'
      : r.identity.split('/')[1] === 'partial'
        ? 'partial'
        : undefined,
  revision: r.revision,
  created: r.created,
  status: r.status,
  seed: r.seed,
  title: r.title,
  explored: r.explored,
  found: r.found,
  error: r.error,
  coverage: JSON.parse(r.coverage),
  issues: JSON.parse(r.issues),
  target: r.target ? JSON.parse(r.target) : undefined,
});
export async function listSimulations(q: Conn, run: string) {
  return (await q.rows(select + 'WHERE v.run=$1 ORDER BY s.created DESC,s.id', [run])).map(decode);
}
export async function simulation(q: Conn, run: string, id: string) {
  const [r] = await q.rows(select + 'WHERE v.run=$1 AND s.id=$2', [run, id]);
  if (!r) throw fail(404, 'Simulation introuvable.');
  return decode(r);
}
export async function archived(q: Conn, version: string, id: string): Promise<Relation> {
  if (id.startsWith('fee/')) {
    const [, chain, tx] = id.split('/');
    const [r] = await q.rows(
      'SELECT data FROM sim_receipts WHERE version=$1 AND chain=$2 AND tx=$3 UNION ALL SELECT r.data FROM sim_versions v JOIN receipt_records r ON r.run=v.run WHERE v.id=$1 AND v.frozen=0 AND r.chain=$2 AND r.tx=$3 LIMIT 1',
      [version, chain, tx],
    );
    if (r) {
      const d: Decoded = JSON.parse(r.data);
      const f = receiptFee(d);
      if (f && f.id === id)
        return {
          id,
          kind: 'transfer',
          asset: f.asset,
          amount: f.amount,
          from: f.from,
          to: f.to,
          proof: d.proof,
        };
    }
  }
  const [r] = await q.rows(
    'SELECT payload FROM sim_events WHERE version=$1 AND id=$2 UNION ALL SELECT e.payload FROM sim_versions v JOIN event_records e ON e.run=v.run WHERE v.id=$1 AND v.frozen=0 AND e.id=$2 LIMIT 1',
    [version, id],
  );
  if (!r) throw fail(404, 'Preuve absente de cette version.');
  return JSON.parse(r.payload);
}
export async function scenario(q: Conn, id: string, key: string): Promise<Scenario> {
  const [r] = await q.rows('SELECT payload FROM sim_results WHERE sim=$1 AND id=$2', [id, key]);
  if (!r) throw fail(404, 'Scénario introuvable.');
  return JSON.parse(r.payload);
}
export async function caseScenario(
  q: Conn,
  run: string,
  sim: string,
  key: string,
): Promise<Scenario> {
  const [row] = await q.rows(
    'SELECT r.payload FROM sim_results r JOIN simulations s ON s.id=r.sim JOIN sim_versions v ON v.id=s.version WHERE v.run=$1 AND r.sim=$2 AND r.id=$3',
    [run, sim, key],
  );
  if (!row) throw fail(404, 'Scénario introuvable.');
  return JSON.parse(row.payload);
}

async function examples(
  q: Conn,
  s: Simulation,
  reading: Reading,
  offset: number,
  fragmented: boolean,
  compact: boolean,
  family?: string,
) {
  const grouped = s.model === 4;
  if (family !== undefined && (!grouped || !/^[0-9a-f]{64}$/.test(family)))
    throw fail(400, 'Famille de financements invalide.');
  const args: (string | number)[] = [s.id, reading];
  let filter = ' WHERE f.sim=$1 AND f.reading=$2';
  if (grouped) {
    filter += " AND f.origin_key<>''";
    if (family !== undefined) filter += ' AND f.origin_key=$' + args.push(family);
    else if (compact)
      filter += fragmented ? " AND f.origin_key='combined'" : " AND f.origin_key='direct'";
    else filter += " AND f.origin_key NOT IN ('direct','combined')";
  }
  if (s.model >= 2 && fragmented) filter += ' AND f.split_count>0';
  const ordering = grouped
    ? 'f.complete DESC,length(f.explained) DESC,f.explained DESC,length(f.deep_amount) DESC,f.deep_amount DESC,f.max_depth DESC,f.hops DESC,f.result'
    : s.direction === 'backward' || s.research
      ? 'f.complete DESC,length(f.explained) DESC,f.explained DESC,f.split_count DESC,f.max_depth DESC,f.hops DESC,f.family'
      : s.model >= 2
        ? 'f.complete DESC,f.split_count DESC,f.max_depth DESC,f.hops DESC,f.family'
        : 'f.complete DESC,f.hops,f.family';
  const [families] = await q.rows('SELECT COUNT(*) AS n FROM sim_examples f' + filter, args);
  // Legacy portable databases have no summary column. Only five historical records are decoded.
  const storedSummary = compact && s.model >= 2;
  const directKey = fragmented ? 'substr(f.family,3)' : 'f.family';
  const groupInfo =
    grouped && compact && !family
      ? ',' +
        directKey +
        " AS family,(SELECT COUNT(*) FROM sim_examples v WHERE v.sim=f.sim AND v.reading=f.reading AND v.origin_key<>'' AND v.origin_key=" +
        directKey +
        (fragmented ? ' AND v.split_count>0' : '') +
        ') AS variants'
      : '';
  const select = storedSummary
    ? 'SELECT f.result,f.summary' + groupInfo + ' FROM sim_examples f'
    : 'SELECT r.payload FROM sim_examples f JOIN sim_results r ON r.sim=f.sim AND r.id=f.result';
  const rows = await q.rows(
    select + filter + ' ORDER BY ' + ordering + ' LIMIT 5 OFFSET $' + args.push(offset),
    args,
  );
  return { total: Number(families.n), rows };
}

async function destinations(q: Conn, id: string, reading: Reading, offset: number) {
  const [count] = await q.rows(
    'SELECT COUNT(*) AS full FROM sim_results WHERE sim=$1 AND reading=$2 AND complete=1',
    [id, reading],
  );
  const rows = await q.rows(
    'SELECT * FROM sim_ranges WHERE sim=$1 AND reading=$2 ORDER BY length(maximum) DESC,maximum DESC,node LIMIT 26 OFFSET $3',
    [id, reading, offset],
  );
  return {
    ranges: rows.slice(0, 25).map((r) => ({
      ...JSON.parse(r.payload),
      min: r.seen < Number(count.full) ? '0' : r.minimum,
      max: r.maximum,
      reading,
    })),
    moreRanges: rows.length > 25,
  };
}

export async function page(
  q: Conn,
  run: string,
  id: string,
  reading: Reading,
  offset: number,
  rangeOffset = 0,
  fragmented = false,
): Promise<SimulationPage> {
  const s = await simulation(q, run, id);
  const { rows, total } = await examples(q, s, reading, offset, fragmented, false);
  return {
    simulation: s,
    total,
    items: rows.map((r) => JSON.parse(r.payload)),
    ...(await destinations(q, id, reading, rangeOffset)),
  };
}

export async function overview(
  q: Conn,
  run: string,
  id: string,
  reading: Reading,
  view: SimulationView,
  offset: number,
  rangeOffset: number,
  fragmented: boolean,
  family?: string,
): Promise<SimulationOverview> {
  const s = await simulation(q, run, id);
  const response: SimulationOverview = {
    progress: await researchProgress(q, run, s),
    simulation: s,
    total: 0,
    items: [],
    ranges: [],
    moreRanges: false,
  };
  if (view === 'destinations')
    return { ...response, ...(await destinations(q, id, reading, rangeOffset)) };
  if (view === 'paths') {
    const { rows, total } = await examples(q, s, reading, offset, fragmented, true, family);
    response.total = total;
    for (const row of rows) {
      const digest: ScenarioSummary = row.summary
        ? JSON.parse(row.summary)
        : summarizeScenario(
            row.payload ? JSON.parse(row.payload) : await scenario(q, id, row.result),
          );
      response.items.push(
        row.family ? { ...digest, family: row.family, variants: Number(row.variants) } : digest,
      );
    }
  }
  return response;
}
export function readSimulationPage(
  q: Conn,
  run: string,
  id: string,
  reading: Reading,
  offset: number,
  rangeOffset: number,
  fragmented: boolean,
  view?: string,
  family?: string,
): Promise<SimulationOverview | SimulationPage> {
  if (view === 'paths' || view === 'destinations' || view === 'evidence')
    return overview(q, run, id, reading, view, offset, rangeOffset, fragmented, family);
  return page(q, run, id, reading, offset, rangeOffset, fragmented);
}

const publicFields =
  't.sim,t.event,t.node,t.state,t.scanned,t.added,t.message,t.derived,t.attempt,t.wake';
export const decodeEnrichment = (t: Row): Enrichment => ({
  sim: t.sim,
  event: t.event,
  node: JSON.parse(t.node),
  state: t.state,
  scanned: Number(t.scanned),
  added: Number(t.added),
  message: t.message,
  derived: t.derived ?? undefined,
  retryAt: t.state === 'queued' && t.attempt > 0 && t.wake > 0 ? Number(t.wake) : undefined,
});
export async function listEnrichments(q: Conn, run: string, sim?: string) {
  const rows = await q.rows(
    'SELECT ' +
      publicFields +
      ' FROM sim_enrichments t JOIN sim_versions v ON v.id=t.version WHERE v.run=$1' +
      (sim ? ' AND t.sim=$2' : '') +
      " ORDER BY CASE WHEN t.state IN ('queued','running') THEN 0 ELSE 1 END,t.updated DESC,t.event",
    sim ? [run, sim] : [run],
  );
  return rows.map(decodeEnrichment);
}

export async function rangeWitness(
  q: Conn,
  run: string,
  sim: string,
  reading: Reading,
  node: string,
  bound: string,
) {
  if (!['min', 'max'].includes(bound) || !node || node.length > 450)
    throw fail(400, 'Borne invalide.');
  await simulation(q, run, sim);
  const [r] = await q.rows('SELECT * FROM sim_ranges WHERE sim=$1 AND reading=$2 AND node=$3', [
    sim,
    reading,
    node,
  ]);
  if (!r) throw fail(404, 'Borne introuvable.');
  const [total] = await q.rows(
    'SELECT count(*) AS n FROM sim_results WHERE sim=$1 AND reading=$2 AND complete=1',
    [sim, reading],
  );
  const amount = bound === 'max' ? r.maximum : Number(total.n) > r.seen ? '0' : r.minimum;
  const saved = bound === 'max' ? r.max_result : amount === r.minimum ? r.min_result : undefined;
  if (saved) return { result: saved, amount };
  // Legacy archives and an absent destination (a zero minimum) need a concrete matching witness.
  let last = '';
  for (;;) {
    const rows = await q.rows(
      'SELECT id,payload FROM sim_results WHERE sim=$1 AND reading=$2 AND complete=1 AND id>$3 ORDER BY id LIMIT 64',
      [sim, reading, last],
    );
    if (!rows.length) throw fail(404, 'Hypothèse justificative introuvable.');
    for (const row of rows) {
      const result: Scenario = JSON.parse(row.payload);
      if ((result.ends.find((h) => h.node.id === node)?.amount ?? '0') === amount)
        return { result: row.id, amount };
    }
    last = rows.at(-1)!.id;
  }
}

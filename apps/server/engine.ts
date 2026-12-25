import { evidenceStamp, invalidProjectFacts, lockEvidence, removeInvalidFacts } from './project-forks.ts';
import { collectionAtlas, updateAtlasAnchor } from './atlas-storage.ts';
import { projectRead, readKey } from './project-reads.ts';
import { hasBlockPosition } from '../../packages/core/evidence-order.ts';
import { activateRefresh } from './branch-updates.ts';
import { readHistoryPage, HistoryFailure, stageCoverage, confirmCoverage, type CoverageChange } from './history-coverage.ts';
import { evidenceFields, storeReceipt } from './project-storage.ts';
import { readReceipt, matchesBlock } from './receipt-data.ts';
import { hasPending, openStates } from './job-scope.ts';
import { extendKnown, rankNeighbor, rememberSeed } from './exploration.ts';
import { receivedTransaction } from './sql.ts';
import {
  vertex,
  relation,
  type Vertex,
  type Run,
  type Anchor,
  type Chain,
  type Relation,
} from '../../packages/core/model.ts';
import { asNode, getRun, insertEvent, insertNode, queue, setStatus } from './store.ts';
import {
  SourceError,
  type Adapter,
  type Data,
  type Decoded,
  type Signal,
} from './adapters/base.ts';
import { bindCircle, bridgeMatch, wormCandidate } from './adapters/protocols.ts';
import type { Store, Conn } from './db.ts';
import { capacities, claimJobs, queueDetails, type Job } from './jobs.ts';
import { watchLease } from './job-leases.ts';
import { admitted, excluded } from './storage/exclusions.ts';
import { freezePending } from './simulation/archive.ts';
import { PendingReads, readScope, waitForRead } from './reads.ts';
/** A retry only needs a checkpoint for a job that actually spans several pages.
 * Keep earlier warnings visible until its final page commits. Older checkpoints
 * (including those restored from a backup) use the same per-job keys. */
export async function recordPageGaps(q: Conn, job: Job, gaps: string[] = [], more = false) {
  const key = [job.run, job.id];
  const first = job.cursor === job.initial;
  if (first && !more) {
    // Deletion and replacement share the page transaction. The FK also clears old checkpoints.
    await q.rows('DELETE FROM gaps WHERE run=$1 AND job=$2', key);
  } else if (first) {
    await q.rows(
      'INSERT INTO pending_gap_checks SELECT run,job,reason FROM gaps WHERE run=$1 AND job=$2 ON CONFLICT DO NOTHING',
      key,
    );
  }
  for (const reason of new Set(gaps)) {
    await q.rows(
      'INSERT INTO gaps(run,job,node,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [...key, job.node, reason],
    );
    if (!first || more)
      await q.rows('DELETE FROM pending_gap_checks WHERE run=$1 AND job=$2 AND reason=$3', [...key, reason]);
  }
  if (!first && !more)
    await q.rows(
      'DELETE FROM gaps WHERE run=$1 AND job=$2 AND reason IN (SELECT reason FROM pending_gap_checks WHERE run=$1 AND job=$2)',
      key,
    );
}

export type Adapters = Record<Chain, Adapter>;
interface Result {
  next?: Data;
  ids?: string[];
  data?: Decoded;
  gaps?: string[];
  note?: string;
  streams?: readonly string[];
  bridge?: { first: Signal; second: Signal };
  cached?: boolean;
  history?: CoverageChange;
  bounded?: boolean;
}
class Limit extends Error {}
const recent = new Map<string, number>();
function eligible(e: Relation, r: Run) {
  const o = r.options;
  if (!o.kinds.includes(e.kind)) return false;
  if (
    (o.after !== null && e.proof.time < o.after) ||
    (o.before !== null && e.proof.time > o.before)
  )
    return false;
  if (o.assets.length && (!e.asset || !o.assets.includes(e.asset.id))) return false;
  const min = e.asset && o.minAmounts[e.asset.id];
  return !min || (e.amount !== undefined && BigInt(e.amount) >= BigInt(min));
}
async function enqueueNode(
  q: Conn,
  r: Run,
  n: Vertex,
  depth: number,
  parent: string,
  via: string | null,
  priorityRoot: string | null,
) {
  const [present] = await q.rows('SELECT depth FROM nodes WHERE run=$1 AND id=$2', [r.id, n.id]);
  if (!present && r.options.maxNodes !== null && r.nodes >= r.options.maxNodes)
    throw new Limit('Nombre maximal de nœuds atteint.');
  const discovered = await insertNode(q, r.id, n, depth, parent, via);
  if (!present) r.nodes++;
  if (n.type === 'script' && (n.chain !== 'btc' || n.value.startsWith('6a'))) return;
  const actualDepth = Math.min(depth, present?.depth ?? depth);
  if (r.options.explorationMode === 'manual') {
    const [scope] = await q.rows(
      'SELECT remaining FROM exploration_frontier WHERE run=$1 AND node=$2',
      [r.id, parent],
    );
    const [chosen] = await q.rows(
      'SELECT depth FROM exploration_requests WHERE run=$1 AND node=$2',
      [r.id, n.id],
    );
    const technical = n.chain === 'btc' && n.type === 'transaction';
    const remaining = Math.max(chosen?.depth ?? 0, (scope?.remaining ?? 0) - (technical ? 0 : 1));
    if (remaining > 0) await extendKnown(q, r, n.id, remaining);
    const activated =
      present?.depth === 0 &&
      (
        await q.rows(
          'UPDATE exploration_seeds SET active=1 WHERE run=$1 AND node=$2 AND active=0 RETURNING node',
          [r.id, n.id],
        )
      ).length > 0;
    if (discovered || activated) {
      await queue(q, r.id, n.id, n.type === 'transaction' ? 'transaction' : 'history', actualDepth);
    }
    return;
  }
  if (!discovered) {
    if (!present || present.depth !== 0) return;
    const activated = await q.rows(
      'UPDATE exploration_seeds SET active=1 WHERE run=$1 AND node=$2 AND active=0 RETURNING node',
      [r.id, n.id],
    );
    if (!activated.length) return;
  }
  const boundary =
    (r.options.maxDepth !== null && actualDepth >= r.options.maxDepth) ||
    r.options.stops.includes(n.id);
  await queue(
    q,
    r.id,
    n.id,
    n.type === 'transaction' ? 'transaction' : 'history',
    actualDepth,
    {},
    undefined,
    boundary ? null : priorityRoot,
  );
}
async function save(q: Conn, r: Run, e: Relation) {
  if (r.options.maxEvents !== null && r.events >= r.options.maxEvents) {
    const existing = await q.rows('SELECT id FROM collection_events WHERE run=$1 AND id=$2', [r.id, e.id]);
    if (!existing.length) throw new Limit('Nombre maximal d’événements atteint.');
  }
  if (await insertEvent(q, r.id, e, r.project ?? null)) {
    r.events++;
  } else if (e.kind === 'bridge' && e.counterpart) {
    const [row] = await q.rows('SELECT payload FROM collection_event_records WHERE run=$1 AND id=$2', [r.id,e.id]);
    const prior: Relation = JSON.parse(row.payload);
    if (!hasBlockPosition(prior.proof) || (prior.counterpart && !hasBlockPosition(prior.counterpart))) {
      const doc = await evidenceFields(q,r.id,e,r.project ?? null);
      await q.rows('UPDATE events SET payload=$3,fact=$4 WHERE run=$1 AND id=$2', [(await collectionAtlas(q,r.id)) ?? r.id,e.id,doc.payload,doc.fact]);
      await q.rows('UPDATE runs SET graph_revision=graph_revision+1 WHERE id=$1 OR id=$2',[r.id,(await collectionAtlas(q,r.id)) ?? r.id]);
    }
  }
}
async function materialize(
  q: Conn,
  r: Run,
  n: Vertex,
  depth: number,
  d: Decoded,
  priorityRoot: string | null,
) {
  const txSeed = n.type === 'transaction' && n.value === d.proof.tx && n.chain !== 'btc';
  let incident = txSeed || n.type === 'transaction';
  for (const e of d.events) {
    const outgoing = e.from.id === n.id,
      incoming = e.to.id === n.id,
      dir = r.options.direction;
    // A trace started at a token can witness two other accounts exchanging that token.
    const tokenSeed =
      depth === 0 &&
      n.type !== 'transaction' &&
      n.type !== 'script' &&
      (e.kind === 'transfer' || e.kind === 'approval') &&
      e.asset?.id === n.chain + ':' + n.value;
    if (
      !txSeed &&
      !(tokenSeed && dir === 'both') &&
      !((outgoing && dir !== 'in') || (incoming && dir !== 'out'))
    )
      continue;
    incident = true;
    if (!eligible(e, r)) continue;
    if (tokenSeed && n.chain !== 'sol' && n.type === 'address') {
      await insertNode(q, r.id, { ...n, type: 'contract' }, depth);
      n.type = 'contract';
    }
    if (
      r.options.maxEvents !== null &&
      r.events >= r.options.maxEvents &&
      !(await q.rows('SELECT id FROM collection_events WHERE run=$1 AND id=$2', [r.id, e.id])).length
    )
      throw new Limit('Nombre maximal d’événements atteint.');
    if (r.options.maxNodes !== null) {
      let missing = 0;
      for (const end of new Set([e.from.id, e.to.id]))
        if (!(await q.rows('SELECT id FROM nodes WHERE run=$1 AND id=$2', [r.id, end])).length)
          missing++;
      if (r.nodes + missing > r.options.maxNodes)
        throw new Limit('Nombre maximal de nœuds atteint.');
    }
    for (const end of [e.from, e.to]) {
      if (end.id === n.id) {
        if (end.type === 'contract' && n.type !== 'contract') {
          await insertNode(q, r.id, end, depth);
          n.type = 'contract';
        }
        continue;
      }
      const nextDepth = end.type === 'transaction' && n.chain === 'btc' ? depth : depth + 1;
      await rankNeighbor(q, r.id, end.id, e);
      await enqueueNode(
        q,
        r,
        end,
        nextDepth,
        n.id,
        txSeed || (tokenSeed && !outgoing && !incoming) ? null : e.id,
        priorityRoot,
      );
    }
    await save(q, r, e);
  }
  if (incident && r.options.kinds.includes('bridge'))
    for (const s of d.signals || []) {
      if (
        (r.options.direction === 'in' && s.side === 'send') ||
        (r.options.direction === 'out' && s.side === 'receive')
      )
        continue;
      if (
        (r.options.after !== null && s.proof.time < r.options.after) ||
        (r.options.before !== null && s.proof.time > r.options.before)
      )
        continue;
      if (
        r.options.assets.length &&
        !d.events.some((x) => x.asset && r.options.assets.includes(x.asset.id))
      )
        continue;
      const key = 'bridge/' + s.proof.chain + '/' + s.proof.tx + '/' + s.proof.position;
      await queue(q, r.id, n.id, 'bridge', depth, { signal: s }, key, priorityRoot);
    }
}
async function bridgeStep(c: Data, a: Anchor, adapter: Adapter): Promise<Result> {
  const s: Signal = c.bound || (await bindCircle(c.signal));
  let ids: string[] = c.ids || [],
    after: Data | null = c.after ?? null;
  if (!c.started) {
    if (s.protocol === 'Wormhole WTT') {
      const hash = await wormCandidate(s);
      if (!hash) throw Error('Destination à confirmer · Wormhole WTT.');
      ids = [hash];
      after = null;
    } else if (s.lookup) {
      ids = [s.lookup];
    } else after = {};
  }
  if (!ids.length && after) {
    const address = s.side === 'send' ? s.target : s.sender;
    if (!address) throw Error('Contrepartie de pont indisponible.');
    const page = await adapter.history(vertex(adapter.chain, address), a, after);
    if (page.next && JSON.stringify(page.next) === JSON.stringify(after))
      throw new SourceError('Pagination du pont bloquée chez la source.');
    return { next: { signal: c.signal, bound: s, started: true, ids: page.ids, after: page.next } };
  }
  if (!ids.length) throw Error('Contrepartie du pont à confirmer dans cet instantané.');
  const next = { signal: c.signal, bound: s, started: true, ids: ids.slice(1), after };
  let data: Decoded;
  try {
    data = await adapter.transaction(ids[0]);
  } catch (e) {
    if ((e instanceof SourceError && e.retry) || (!next.ids.length && !after)) throw e;
    return { next };
  }
  checkReceipt(data, a, adapter.chain, ids[0]);
  if (data.proof.height <= a.height)
    for (const candidate of data.signals || []) {
      if (
        candidate.protocol !== s.protocol ||
        candidate.side === s.side ||
        candidate.source !== s.source ||
        candidate.destination !== s.destination ||
        (candidate.payload && s.payload && candidate.payload !== s.payload)
      )
        continue;
      const other = await bindCircle(candidate);
      if (bridgeMatch(s, other)) return { bridge: { first: s, second: other } };
    }
  return { next };
}
function checkReceipt(data: Decoded, anchor: Anchor, chain: Chain, hash: string) {
  if (!hasBlockPosition(data.proof))
    throw new SourceError('Position de la signature non vérifiée dans le bloc Solana finalisé.');
  if (data.proof.chain !== chain || data.proof.tx !== vertex(chain, hash, 'transaction').value)
    throw new SourceError('Le reçu ne correspond pas à la transaction demandée.');
  if (data.proof.height === anchor.height && data.proof.blockHash !== anchor.hash)
    throw new SourceError('Le reçu et le bloc de référence sont incompatibles.');
}
async function bridgeAlreadyProven(q: Conn, run: string, s: Signal) {
  const side = s.side === 'send' ? 'a' : 'b',
    id = vertex(s.proof.chain, s.proof.tx, 'transaction').id;
  const rows = await q.rows(
    "SELECT payload FROM collection_event_records WHERE run=$1 AND kind='bridge' AND " + side + '=$2',
    [run, id],
  );
  return rows.some((row) => {
    const edge: Relation = JSON.parse(row.payload);
    return (
      edge.protocol === s.protocol &&
      hasBlockPosition(edge.proof) && !!edge.counterpart && hasBlockPosition(edge.counterpart) &&
      (s.side === 'send'
        ? edge.proof.position === 'bridge/' + s.proof.position
        : edge.counterpart?.position === s.proof.position)
    );
  });
}
async function resetFork(q: Conn, r: Run, invalid: Awaited<ReturnType<typeof invalidProjectFacts>>, at: number) {
  const atlas = await collectionAtlas(q,r.id);
  if (atlas) {
    await removeInvalidFacts(q,atlas,invalid);
  }
  await freezePending(q, r.id);
  await q.rows(`INSERT INTO branch_pending_choices(run,node,chain,value,type,color,minutes,neighbors)
    SELECT n.run,n.id,n.chain,n.value,n.type,h.color,COALESCE(w.minutes,0),COALESCE(w.neighbors,0)
    FROM (SELECT node FROM highlights WHERE run=$1 UNION SELECT node FROM branch_updates WHERE run=$1 AND minutes>0) c
    JOIN nodes n ON n.run=$1 AND n.id=c.node
    LEFT JOIN highlights h ON h.run=n.run AND h.node=n.id
    LEFT JOIN branch_updates w ON w.run=n.run AND w.node=n.id WHERE n.run=$1
    ON CONFLICT(run,node) DO UPDATE SET color=excluded.color,minutes=excluded.minutes,neighbors=excluded.neighbors`, [r.id]);
  const seeds = await q.rows('SELECT vertex,active FROM exploration_seeds WHERE run=$1', [r.id]);
  const requests = await q.rows(
    `SELECT n.id,n.chain,n.value,n.type,n.label,n.depth AS distance,f.depth
    FROM exploration_requests f JOIN nodes n ON n.run=f.run AND n.id=f.node WHERE f.run=$1`,
    [r.id],
  );
  if (!seeds.length) seeds.push({ vertex: JSON.stringify(r.root), active: 1 });
  for (const tbl of [
    'events',
    'jobs',
    'nodes',
    'gaps',
    'receipts',
    'sim_lookup_receipts',
    'exploration_frontier',
    'exploration_ranks',
    'exploration_assets',
    'exploration_checks',
    'exploration_watch',
    'exploration_signatures',
  ])
    if (!atlas || tbl !== 'nodes') await q.rows('DELETE FROM ' + tbl + ' WHERE run=$1', [r.id]);
  await q.rows(
    "UPDATE runs SET evidence_epoch=evidence_epoch+1,retry_node=NULL,retry_job=NULL,anchors='{}',anchor_at=CASE WHEN anchor_at<$3 THEN $3 ELSE anchor_at END,node_count=0,event_count=0,reason=$2,revision=revision+1,marks_revision=marks_revision+1 WHERE id=$1",
    [r.id, 'Réorganisation détectée · reconstruction des preuves.', at],
  );
  if (atlas) await q.rows('UPDATE runs SET node_count=(SELECT COUNT(*) FROM nodes WHERE run=$1),event_count=(SELECT COUNT(*) FROM event_discoveries WHERE run=$1) WHERE id=$1',[r.id]);
  for (const seed of seeds) {
    const n: Vertex = JSON.parse(seed.vertex);
    await insertNode(q, r.id, n, 0);
    await rememberSeed(q, r.id, n, !!seed.active);
    if (seed.active && r.options.explorationMode !== 'manual')
      await queue(q, r.id, n.id, n.type === 'transaction' ? 'transaction' : 'history', 0);
  }
  if (r.options.explorationMode === 'manual') {
    for (const request of requests) {
      const { id, chain, value, type, label } = request;
      await insertNode(q, r.id, { id, chain, value, type, label }, request.distance);
      await extendKnown(q, r, id, request.depth);
    }
    await settle(q, { ...r, anchors: {} });
  }
}
export async function settle(q: Conn, r: Run, verified = false) {
  r = (await getRun(q, r.id, false))!;
  const [scope] = await q.rows('SELECT retry_node,retry_job FROM runs WHERE id=$1', [r.id]);
  if (scope?.retry_node) {
    if (
      !(
        await q.rows(
          `SELECT 1 FROM jobs WHERE run=$1 AND node=$2 AND (CAST($3 AS TEXT) IS NULL OR id=$3) AND state IN ${openStates} LIMIT 1`,
          [r.id, scope.retry_node, scope.retry_job],
        )
      ).length
    )
      await setStatus(q, r.id, 'paused', 'Reprise de la branche terminée.');
    return;
  }
  if (await hasPending(q, r.id, r.options.explorationMode === 'manual')) return;
  const [state] = await q.rows(
    "SELECT COUNT(CASE WHEN state='gap' THEN 1 END) AS missing,COUNT(CASE WHEN state='limited' THEN 1 END) AS stopped FROM jobs WHERE run=$1",
    [r.id],
  );
  const [coverage] = await q.rows('SELECT COUNT(*) AS n FROM gaps WHERE run=$1', [r.id]);
  if (Number(state.stopped)) await setStatus(q, r.id, 'limited', 'Limites de collecte atteintes.');
  else if (Number(state.missing) || Number(coverage.n)) {
    const [gap] = await q.rows(
      'SELECT reason FROM gaps WHERE run=$1 ORDER BY CASE WHEN node=$2 THEN 0 ELSE 1 END,job,reason LIMIT 1',
      [r.id, r.root.id],
    );
    await setStatus(
      q,
      r.id,
      'partial',
      gap?.reason || 'Certaines branches demandent une source complémentaire.',
    );
  } else if (!verified && Object.keys(r.anchors).length) {
    await q.rows("DELETE FROM jobs WHERE run=$1 AND id='verify/anchors' AND state='done'", [r.id]);
    await queue(q, r.id, r.root.id, 'verify', 0, {}, 'verify/anchors');
  } else {
    let reason = '';
    if (!r.events) {
      const [root] = await q.rows(
        "SELECT reason FROM jobs WHERE run=$1 AND node=$2 AND task IN ('history','account') AND reason<>'' ORDER BY task LIMIT 1",
        [r.id, r.root.id],
      );
      const [detail] = await q.rows(
        "SELECT 1 FROM jobs WHERE run=$1 AND task IN ('detail','transaction') AND state='done' LIMIT 1",
        [r.id],
      );
      reason =
        root?.reason ||
        (detail
          ? 'Transactions examinées. Aucune relation ne correspond aux critères de ce dossier.'
          : 'La source ne signale aucune transaction pour cette adresse au bloc de référence.');
    }
    await setStatus(
      q,
      r.id,
      r.options.explorationMode === 'manual' ? 'waiting' : 'complete',
      reason,
    );
  }
}
export async function tick(db: Store, adapters: Adapters): Promise<boolean> {
  const [job] = await claimJobs(db, 1, capacities(1));
  if (!job) return false;
  return executeJob(db, adapters, job, new PendingReads());
}
export async function executeJob(
  db: Store,
  adapters: Adapters,
  job: Job,
  reads: PendingReads,
  onQuota?: (origin: string, retry: number) => void,
  shutdown?: AbortSignal,
): Promise<boolean> {
  const lease = watchLease(db, job, shutdown);
  try {
    return await readScope.run(lease.signal, () =>
      processJob(db, adapters, job, reads, lease.signal, onQuota),
    );
  } finally {
    lease.close();
    if (shutdown?.aborted)
      await db.rows(
        "UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run=$1 AND id=$2 AND state='leased' AND token=$3",
        [job.run, job.id, job.token],
      );
  }
}
async function processJob(
  db: Store,
  adapters: Adapters,
  job: Job,
  reads: PendingReads,
  signal: AbortSignal,
  onQuota?: (origin: string, retry: number) => void,
): Promise<boolean> {
  const locked = async (q: Conn) => {
    if (signal.aborted) return false;
    const [current] = await q.rows(
      'SELECT status,used_ms,active_since FROM runs WHERE id=$1' +
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [job.run],
    );
    if (signal.aborted || current?.status !== 'running') return false;
    const [lease] = await q.rows(
      "SELECT priority_root FROM jobs WHERE run=$1 AND id=$2 AND token=$3 AND state='leased' AND wake>$4",
      [job.run, job.id, job.token, Date.now()],
    );
    if (lease) job.priority_root = lease.priority_root;
    return !!lease;
  };
  const r = await getRun(db, job.run, false),
    [node] = await db.rows(
      "SELECT n.*,u.started AS refresh_at,u.mode AS refresh_mode FROM jobs j JOIN nodes n ON n.run=j.run AND n.id=j.node JOIN runs r ON r.id=j.run LEFT JOIN branch_updates u ON u.run=n.run AND u.node=n.id WHERE j.run=$1 AND j.id=$2 AND j.token=$3 AND j.state='leased' AND j.wake>$4 AND r.status='running'",
      [job.run, job.id, job.token, Date.now()],
    );
  if (!node || !r || r.status !== 'running' || signal.aborted) return true;
  const n = asNode(node),
    c = JSON.parse(job.cursor),
    chain = job.chain;
  const adapter = adapters[chain];
  const atlas=r.role==='primary'?await collectionAtlas(db,r.id):undefined;
  const epoch = atlas ? (await evidenceStamp(db, atlas)).evidence_epoch : 0;
  async function rebuildFork(changes: Chain[], at=Date.now()) {
    const checked = atlas ? await evidenceStamp(db, atlas) : undefined;
    const invalid=atlas ? await invalidProjectFacts(db,atlas,changes,(network,height)=>adapters[network].block(height)) : [];
    await db.atomic(async q=>{
      if (atlas) await lockEvidence(q, db.dialect, atlas, epoch, checked);
      if(!await locked(q)) return;
      if(atlas) for(const changed of changes) await updateAtlasAnchor(q,atlas,changed);
      await resetFork(q,(await getRun(q,job.run,false))!,invalid,at);
    });
  }
  let anchors = { ...r.anchors };
  let deadline = Infinity;
  let releaseRead: (() => void) | undefined;
  try {
    if (r.options.maxSeconds !== null) {
      const [clock] = await db.rows('SELECT used_ms,active_since FROM runs WHERE id=$1', [r.id]);
      if (!clock || clock.active_since === null) return true;
      deadline = clock.active_since + r.options.maxSeconds * 1000 - clock.used_ms;
      if (Date.now() >= deadline) throw new Limit('Durée maximale atteinte.');
    }
    if (job.task === 'refresh') {
      const at = Date.now(), previous = anchors[chain];
      if (previous && (await waitForRead(adapter.block(previous.height))).hash !== previous.hash) {
        await rebuildFork([chain],at);
        return true;
      }
      const head = await waitForRead(adapter.anchor(at));
      if (previous && (head.height<previous.height || (head.height===previous.height && head.hash!==previous.hash)))
        throw new SourceError('La source ne confirme pas encore le nouveau bloc de référence.', 30000);
      if ((await waitForRead(adapter.block(head.height))).hash !== head.hash)
        throw new SourceError('Le nouveau bloc de référence est en cours de stabilisation.', 30000);
      await db.atomic(async q => {
        if (!(await locked(q))) return;
        if (Date.now()>=deadline) throw new Limit('Durée maximale atteinte.');
        const current = (await getRun(q,r.id,false))!;
        await activateRefresh(q,db.dialect,current,chain,at,head);
        await settle(q,current);
      });
      return true;
    }
    if (job.task === 'verify') {
      const checks = await waitForRead(
        Promise.all(
          Object.entries(anchors).map(
            async ([key, pin]) =>
              (await adapters[key as Chain].block(pin.height)).hash === pin.hash,
          ),
        ),
      );
      if (checks.includes(false)) {
        await rebuildFork((Object.keys(anchors) as Chain[]).filter((_,i)=>!checks[i]));
        return true;
      }
      await db.atomic(async (q) => {
        if (!(await locked(q))) return;
        if (Date.now() >= deadline) throw new Limit('Durée maximale atteinte.');
        await q.rows("UPDATE jobs SET state='done',token=NULL WHERE run=$1 AND id=$2", [
          r.id,
          job.id,
        ]);
        await settle(q, r, true);
      });
      return true;
    }
    if (
      (job.task === 'history' ||
        job.task === 'index' ||
        job.task === 'account' ||
        job.task === 'transaction') &&
      ((r.options.maxDepth !== null && job.depth >= r.options.maxDepth) ||
        r.options.stops.includes(n.id))
    ) {
      await db.atomic(async (q) => {
        if (!(await locked(q))) return;
        await q.rows(
          "UPDATE jobs SET state='limited',token=NULL,priority_root=NULL,reason=$3 WHERE run=$1 AND id=$2",
          [r.id, job.id, 'Profondeur ou adresse d’arrêt atteinte.'],
        );
        await settle(q, r);
      });
      return true;
    }
    let anchor = anchors[chain];
    if (!anchor) {
      const [last] = await db.rows('SELECT anchor_at AS at FROM runs WHERE id=$1',[r.id]);
      const at = Math.max(r.created, Number(last.at ?? 0));
      anchor = await reads.get('anchor/' + r.id + '/' + chain + '/' + at, () => adapter.anchor(at));
    }
    const stamp = (r.project ?? r.id) + '/' + chain + '/' + anchor.hash + '/' + epoch;
    if (!recent.has(stamp) || Date.now() - recent.get(stamp)! > 60000) {
      if (
        (await reads.get('block/' + stamp, () => adapter.block(anchor.height))).hash !== anchor.hash
      ) {
        await rebuildFork([chain]);
        return true;
      }
      if (recent.size > 5000) recent.clear();
      recent.set(stamp, Date.now());
    }
    // Persist the anchor before any potentially failing history or receipt lookup.
    const pinned =
      !!r.anchors[chain] ||
      (await db.atomic(async (q) => {
        if (atlas) await lockEvidence(q, db.dialect, atlas, epoch);
        if (!(await locked(q))) return false;
        const [row] = await q.rows('SELECT anchors FROM runs WHERE id=$1', [r.id]);
        anchors = JSON.parse(row.anchors);
        if (anchors[chain] && anchors[chain]!.hash !== anchor.hash)
          throw new SourceError('Instantané concurrent en cours de stabilisation.', 1000);
        if (!anchors[chain]) {
          if(atlas) await updateAtlasAnchor(q,atlas,chain,anchor);
          anchors[chain] = anchor;
          await q.rows('UPDATE runs SET anchors=$2,revision=revision+1 WHERE id=$1', [
            r.id,
            JSON.stringify(anchors),
          ]);
        }
        return true;
      }));
    if (!pinned || signal.aborted) return true;
    let result: Result;
    if (job.task === 'history' && adapter.historyStreams) {
      result = { streams: adapter.historyStreams };
    } else if (job.task === 'account' && adapter.verifyEmpty) {
      result = { note: r.options.after != null || r.options.before != null
        ? 'Aucune transaction dans la période demandée.' : await waitForRead(adapter.verifyEmpty(n, anchor)) };
    } else if (job.task === 'history' || job.task === 'index') {
      const page = await readHistoryPage(db, reads, r, job, n, anchor, adapter, node.refresh_at, node.refresh_mode === 'full');
      if (page.fork) {
        await rebuildFork([chain]);
        return true;
      }
      result = page;
    } else if (job.task === 'bridge')
      result = (await bridgeAlreadyProven(db, r.id, c.signal))
        ? {}
        : await waitForRead(bridgeStep(c, anchor, adapter));
    else {
      const hash = c.tx || n.value;
      const [cache] = await db.rows(
        'SELECT data FROM collection_receipt_records WHERE run=$1 AND chain=$2 AND tx=$3',
        [r.id, chain, hash],
      );
      const prior = readReceipt(cache?.data, chain, hash);
      const freshReceipt = job.task === 'repair' || (job.task === 'transaction' && !!node.refresh_at);
      const cached = !!prior && !prior.gaps?.length && !freshReceipt;
      let data = prior;
      if (!cached) {
        const key = readKey(['receipt', chain, anchor.hash, anchor.height, hash]);
        const fetch = async () => {
          if (r.project && !freshReceipt) {
            const [member] = await db.rows(
              `SELECT m.data FROM collection_receipt_records m JOIN runs p ON p.id=m.run
              WHERE p.project=$1 AND m.chain=$2 AND m.tx=$3 AND p.status<>'deleting' AND m.run<>$4
              ORDER BY p.created DESC LIMIT 1`,
              [r.project, chain, hash, r.id],
            );
            const shared = readReceipt(member?.data, chain, hash);
            if (
              shared &&
              !shared.gaps?.length &&
              shared.proof.height <= anchor.height &&
              (
                await reads.get('block/' + stamp + '/' + shared.proof.height, () =>
                  adapter.block(shared.proof.height),
                )
              ).hash === shared.proof.blockHash
            )
              return shared;
          }
          return adapter.transaction(hash);
        };
        const read = reads.acquire(
          stamp +
            '/' +
            key +
            (freshReceipt ? '/refresh' : '') +
            (r.project ? '' : '/' + job.run_start),
          () =>
            freshReceipt
              ? fetch()
              : projectRead(
                  db,
                  r,
                  key,
                  fetch,
                  (receipt) =>
                    !!readReceipt(JSON.stringify(receipt), chain, hash) &&
                    !receipt.gaps?.length &&
                    receipt.proof.height <= anchor.height &&
                    (receipt.proof.height !== anchor.height ||
                      receipt.proof.blockHash === anchor.hash),
                  true,
                ),
        );
        releaseRead = read.release;
        data = await read.result;
        let expected = c.blockHash ? undefined : prior?.proof;
        if (!expected && !c.blockHash) {
          const [original] = await db.rows(
            "SELECT payload FROM collection_event_records WHERE run=$1 AND tx=$2 AND a LIKE $3 UNION ALL SELECT payload FROM collection_event_records WHERE run=$1 AND kind='bridge' AND " +
              receivedTransaction(db.dialect) +
              '=$4 LIMIT 1',
            [r.id, hash, chain + ':%', vertex(chain, hash, 'transaction').id],
          );
          if (original) {
            const e: Relation = JSON.parse(original.payload);
            expected = e.proof.chain === chain && e.proof.tx === hash ? e.proof : e.counterpart;
          }
        }
        if (expected && !matchesBlock(data.proof, expected))
          throw new SourceError('La pièce récupérée diverge du bloc conservé dans le dossier.');
      }
      if (!data) throw new SourceError('Reçu indisponible.');
      checkReceipt(data, anchor, chain, hash);
      if (c.blockHash && (data.proof.blockHash !== c.blockHash || data.proof.height !== c.height))
        throw new SourceError('Le reçu diverge du bloc de la preuve.');
      if (data.proof.height > anchor.height) {
        if (n.type === 'transaction' && node.depth === 0 && !node.parent)
          throw Error('Transaction postérieure au bloc de référence.');
        result = {};
      } else result = { data, cached, gaps: data.gaps };
    }
    await db.atomic(async (q) => {
      if (atlas) await lockEvidence(q, db.dialect, atlas, epoch);
      if (!(await locked(q))) return;
      if (Date.now() >= deadline) throw new Limit('Durée maximale atteinte.');
      const current = (await getRun(q, r.id, false))!;
      const blocked = await excluded(q, r.id);
      if (
        result.data &&
        (blocked.has(chain + ':tx:' + result.data.proof.tx) ||
          (result.data.events.length && result.data.events.every((e) => !admitted(e, blocked))))
      )
        result.data = undefined;
      if (result.data) {
        if (job.task === 'detail' && adapter.verifyEmpty)
          await q.rows("DELETE FROM gaps WHERE run=$1 AND job=$2", [r.id, 'account/' + n.id]);
        if ((!result.cached || r.project) && !await storeReceipt(
            q,
            r.id,
            chain,
            result.data.proof.tx,
            JSON.stringify(result.data),
            r.project,
          )) throw new SourceError('Le reçu diverge du bloc conservé dans le projet.');
        try {
          if (job.task === 'repair' || !result.cached) {
            for (const e of result.data.events) {
              const [prior] = await q.rows(
                'SELECT payload FROM collection_event_records WHERE run=$1 AND id=$2',
                [r.id, e.id],
              );
              if (!prior || prior.payload === JSON.stringify(e)) continue;
              const doc = await evidenceFields(q, r.id, e, r.project ?? null);
              const changed = await q.rows(
                'UPDATE events SET amount=$3,payload=$4,asset=$5,fact=$6 WHERE run=$1 AND id=$2 RETURNING id',
                [(await collectionAtlas(q,r.id)) ?? r.id, e.id, e.amount ?? null, doc.payload, e.asset?.id ?? null, doc.fact],
              );
              if (changed.length) {
                await q.rows('UPDATE runs SET graph_revision=graph_revision+1 WHERE id=$1 OR id=$2',[r.id,(await collectionAtlas(q,r.id)) ?? r.id]);
              }
            }
          }
          if (job.task !== 'repair')
            await materialize(
              q,
              current,
              n,
              job.depth,
              { ...result.data, events: result.data.events.filter((e) => admitted(e, blocked)) },
              job.priority_root ?? null,
            );
        } catch (e) {
          if (!(e instanceof Limit)) throw e;
          await q.rows("UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run=$1 AND id=$2", [
            r.id,
            job.id,
          ]);
          await setStatus(q, r.id, 'limited', e.message);
          return;
        }
      }

      if (result.ids?.length)
        await queueDetails(
          q,
          job,
          result.ids.filter((tx) => !blocked.has(chain + ':tx:' + tx)),
        );
      for (const stream of result.streams || [])
        await queue(
          q,
          r.id,
          n.id,
          'index',
          job.depth,
          { stream },
          'index/' + n.id + '/' + stream,
          job.priority_root,
        );
      await recordPageGaps(q, job, result.gaps, !!result.next);
      if (result.bridge) {
        const { first, second } = result.bridge;
        const send = first.side === 'send' ? first : second,
          receive = first.side === 'receive' ? first : second;
        const a = vertex(send.source, send.proof.tx, 'transaction'),
          b = vertex(send.destination, receive.proof.tx, 'transaction');
        const e = relation(
          { ...send.proof, position: 'bridge/' + send.proof.position },
          a,
          b,
          'bridge',
        );
        e.counterpart = receive.proof;
        e.protocol = send.protocol;
        e.proof = {
          ...e.proof,
          raw: {
            messageId: send.key,
            event: e.proof.raw,
            transferPayload: send.protocol === 'Wormhole WTT' ? send.payload : undefined,
            target: send.target,
          },
        };
        const local = first.side === 'send' ? a : b,
          remote = first.side === 'send' ? b : a;
        if (admitted(e, blocked)) {
          if (local.id !== n.id)
            await enqueueNode(q, current, local, job.depth, n.id, null, job.priority_root ?? null);
          await enqueueNode(
            q,
            current,
            remote,
            job.depth + 1,
            local.id,
            e.id,
            job.priority_root ?? null,
          );
          await save(q, current, e);
        }
      }
      await q.rows(
        "UPDATE jobs SET state=$3,cursor=$4,turn=$5,token=NULL,wake=0,attempt=0,reason=$6,priority_root=CASE WHEN $3='done' THEN NULL ELSE priority_root END WHERE run=$1 AND id=$2",
        [
          r.id,
          job.id,
          result.next ? 'ready' : 'done',
          JSON.stringify(result.next || c),
          Date.now(),
          result.note || '',
        ],
      );
      if (job.task === 'index' && !result.bounded && !result.next && !result.ids?.length && adapter.verifyEmpty) {
        const [incomplete] = await q.rows(
          "SELECT 1 FROM jobs WHERE run=$1 AND node=$2 AND (task='detail' OR (task='index' AND state<>'done')) LIMIT 1",
          [r.id, n.id],
        );
        if (
          !incomplete &&
          !(await q.rows('SELECT 1 FROM gaps WHERE run=$1 AND node=$2 AND job<>$3 LIMIT 1', [r.id, n.id, 'account/' + n.id]))
            .length
        )
          await queue(q, r.id, n.id, 'account', job.depth, {}, undefined, job.priority_root);
      }
      if (result.history)
        await stageCoverage(q, job, result.history);
      if (result.history?.finished || ['detail','account','repair'].includes(job.task))
        await confirmCoverage(q, r.id, n.id);
      await q.rows(
        "UPDATE runs SET last_activity=$3,revision=revision+1,reason=CASE WHEN reason=$2 THEN '' ELSE reason END WHERE id=$1",
        [r.id, job.reason || '', Date.now()],
      );
      await settle(q, current);
    });
  } catch (e) {
    if (signal.aborted) return true;
    await db.atomic(async (q) => {
      if (!(await locked(q))) return;
      const reason = e instanceof Error ? e.message : 'Source indisponible.';
      if (e instanceof Limit) {
        await q.rows("UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run=$1 AND id=$2", [
          r.id,
          job.id,
        ]);
        await setStatus(q, r.id, 'limited', reason);
      } else if (e instanceof SourceError && e.retry) {
        if (e.origin) onQuota?.(e.origin, e.retry);
        await q.rows(
          "UPDATE jobs SET state='ready',attempt=attempt+1,token=NULL,wake=$3,turn=$3,reason=$4,provider=$5 WHERE run=$1 AND id=$2",
          [
            r.id,
            job.id,
            Math.min(
              deadline,
              Date.now() +
                Math.max(e.retry, Math.min(300000, 1000 * 2 ** Math.min(job.attempt, 9))),
            ),
            reason,
            e.origin && URL.canParse(e.origin) ? new URL(e.origin).hostname : null,
          ],
        );
        await q.rows('UPDATE runs SET last_activity=$3,revision=revision+1,reason=$2 WHERE id=$1', [
          r.id,
          reason,
          Date.now(),
        ]);
      } else {
        if (e instanceof HistoryFailure) await stageCoverage(q, job, e.coverage);
        await q.rows(
          "UPDATE jobs SET state='gap',reason=$3,token=NULL,priority_root=NULL WHERE run=$1 AND id=$2",
          [r.id, job.id, reason],
        );
        await q.rows(
          'INSERT INTO gaps(run,job,node,reason) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [r.id, job.id, n.id, reason],
        );
        await q.rows('UPDATE runs SET last_activity=$2,revision=revision+1 WHERE id=$1', [
          r.id,
          Date.now(),
        ]);
        if (e instanceof HistoryFailure) await confirmCoverage(q, r.id, n.id);
        await settle(q, r);
      }
    });
  } finally {
    releaseRead?.();
  }
  return true;
}

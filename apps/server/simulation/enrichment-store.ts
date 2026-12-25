import { publishScenarioReceipt } from './project-evidence.ts';
import { lockEvidence } from '../project-forks.ts';
import { atlasId } from '../../../packages/core/projects.ts';
import {
  ensureScenarioAvailable,
  scenarioCapacityMessage,
  pauseScenario,
} from '../storage/capacity.ts';
import { excluded, admitted } from '../storage/exclusions.ts';
import { randomUUID } from 'node:crypto';
import { jsonText, type Row, type Store } from '../sql.ts';
import {
  type Coverage,
  type Simulation,
  type ResearchSettings,
} from '../../../packages/core/simulation.ts';
import {
  type Anchor,
  type Chain,
  type Vertex,
  type Relation,
} from '../../../packages/core/model.ts';
import { creditedAmount } from '../../../packages/core/money.ts';
import { type Data, type Decoded } from '../adapters/base.ts';
import { leaseMs, type Capacity } from '../jobs.ts';
import { enqueueSimulation } from './repository.ts';
import { getRun } from '../store.ts';
import { freezePending } from './archive.ts';
import { transfer } from './index.ts';
import { archived, caseScenario, decodeEnrichment, fail, simulation } from './reads.ts';

export interface Ticket extends Row {
  sim: string;
  event: string;
  version: string;
  run: string;
  chain: Chain;
  token: string;
  width: number;
  remainingMs?: number;
  atlas_epoch?: number | null;
}
export interface Checkpoint {
  history: Data | null;
  anchor?: Anchor;
  level?: number;
  fetched?: string[];
  pending: string[];
  spentMs: number;
  verified: number;
  extraNodes?: number;
  inputOutputs?: Record<string, string[]>;
  initiated?: boolean;
  copied?: boolean;
  changed?: boolean;
}
export interface CollectedPage {
  base: Simulation;
  node: Vertex;
  checkpoint: Checkpoint;
  gaps: Set<string>;
  batch: { data: Decoded; events: Relation[] }[];
  scanned: number;
  fresh: number;
  duration: number;
}

export function stopAtLimit(c: Checkpoint, gaps: Set<string>, reason: string) {
  gaps.add(reason);
  c.pending = [];
  c.history = null;
}

export async function controlEnrichment(
  db: Store,
  run: string,
  sim: string,
  event: unknown,
  action: string,
) {
  if (typeof event !== 'string' || !['pause', 'resume'].includes(action))
    throw fail(400, 'Commande de collecte ciblée invalide.');
  return db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    const [ticket] = await q.rows(
      'SELECT t.* FROM sim_enrichments t JOIN sim_versions v ON v.id=t.version WHERE v.run=$1 AND t.sim=$2 AND t.event=$3' +
        (db.dialect === 'pg' ? ' FOR UPDATE OF t' : ''),
      [run, sim, event],
    );
    if (!ticket) throw fail(404, 'Collecte ciblée introuvable.');
    if(action==='resume' && (await q.rows('SELECT 1 FROM storage_purges WHERE sim=$1',[sim])).length)throw fail(409,'Suppression en cours.');
    if (action === 'resume') {
      await ensureScenarioAvailable(q, run);
      if ((await excluded(q, run)).has(JSON.parse(ticket.node).id))
        throw fail(409, 'Cette branche est exclue.');
    }
    const state = action === 'pause' ? 'paused' : 'queued';
    const canChange = action === 'pause' ? ['queued', 'running'] : ['paused', 'failed'];
    if (!canChange.includes(ticket.state)) return decodeEnrichment(ticket);
    const parent = await simulation(q, run, sim);
    if (parent.research) {
      const [i] = await q.rows('SELECT reason FROM sim_investigations WHERE run=$1 AND id=$2', [
        run,
        parent.research.investigation,
      ]);
      if (action === 'resume' && i.reason === 'budget')
        throw fail(409, 'Le budget de recherche est atteint.');
      await q.rows('UPDATE sim_investigations SET paused=$3,reason=$4 WHERE run=$1 AND id=$2', [
        run,
        parent.research.investigation,
        Number(action === 'pause'),
        action === 'pause' ? 'user' : 'collecting',
      ]);
    }
    await q.rows(
      "UPDATE sim_enrichments SET state=$3,token=NULL,wake=0,attempt=0,message='',updated=$4 WHERE sim=$1 AND event=$2",
      [sim, event, state, Date.now()],
    );
    return decodeEnrichment({ ...ticket, state, message: '' });
  });
}

export async function requestEnrichment(
  db: Store,
  run: string,
  sim: string,
  result: string,
  event: unknown,
) {
  if (typeof event !== 'string' || !event || event.length > 1024)
    throw fail(400, 'Branche invalide.');
  return db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    await ensureScenarioAvailable(q, run);
    const parent = await simulation(q, run, sim);
    if((await q.rows('SELECT 1 FROM storage_purges WHERE sim=$1',[sim])).length)throw fail(409,'Suppression en cours.');
    const scenario = await caseScenario(q, run, sim, result);
    const gap = scenario.openOrigins?.find((x) => x.event === event);
    const backward = parent.direction === 'backward';
    const source = scenario.frontier.some((lot) => lot.move === event)
      ? scenario.steps.find((s) => s.event === event)?.[backward ? 'from' : 'to']
      : undefined;
    const node = gap?.node ?? source;
    if (!node || (!backward && !parent.research))
      throw fail(400, 'Choisissez un financement à documenter dans ce scénario.');
    const masks = await excluded(q, run);
    if (
      masks.has(node.id) ||
      (masks.size && !admitted(await archived(q, parent.version, event), masks))
    )
      throw fail(409, 'Cette branche est exclue.');
    if (gap?.collectable === false) throw fail(409, gap.reason);
    let level = 1;
    const research = parent.research;
    if (research) {
      const [i] = await q.rows(
        'SELECT i.*,h.level AS depth,h.latest AS head FROM sim_investigations i JOIN sim_tracks h ON h.run=i.run AND h.investigation=i.id WHERE i.run=$1 AND i.id=$2 AND h.branch=$3',
        [run, research.investigation, research.track ?? 'root'],
      );
      const [lead] = await q.rows(
        'SELECT level FROM sim_leads WHERE run=$1 AND investigation=$2 AND event=$3 AND branch=$4',
        [run, research.investigation, event, research.track ?? 'root'],
      );
      level = Number(lead?.level ?? i.depth + 1);
      if (
        i.head !== sim ||
        i.paused ||
        i.reason === 'budget' ||
        level > research.budget.hops * i.grants
      )
        throw fail(409, 'Cette branche dépasse les limites de la recherche active.');
      if (
        (
          await q.rows(
            "SELECT 1 FROM sim_leads WHERE run=$1 AND investigation=$2 AND state='scheduled' AND (sim<>$3 OR event<>$4) LIMIT 1",
            [run, research.investigation, sim, event],
          )
        ).length
      )
        throw fail(409, 'Une collecte ciblée est déjà en cours.');
    }
    const [existing] = await q.rows('SELECT * FROM sim_enrichments WHERE sim=$1 AND event=$2', [
      sim,
      event,
    ]);
    if (existing) {
      if (existing.state === 'paused' || existing.state === 'failed') {
        await q.rows(
          "UPDATE sim_enrichments SET state='queued',attempt=0,wake=0,token=NULL,message='' WHERE sim=$1 AND event=$2",
          [sim, event],
        );
        return decodeEnrichment({ ...existing, state: 'queued', message: '' });
      }
      return decodeEnrichment(existing);
    }
    const current = await getRun(q, run, false);
    if (!current || current.example)
      throw fail(409, 'La collecte ciblée nécessite un dossier d’enquête.');
    const proof = await archived(q, parent.version, event);
    if (node.id !== (backward ? proof.from : proof.to).id || node.value.startsWith('émission/'))
      throw fail(409, 'Cette émission requiert une preuve de débit appariée.');
    const o = parent.coverage.options;
    const [position] = await q.rows('SELECT depth FROM nodes WHERE run=$1 AND id=$2', [
      run,
      node.id,
    ]);
    const depth =
      position?.depth ?? 1 + (scenario.steps.find((s) => s.event === event)?.depth ?? 0);
    if (
      o.stops.includes(node.id) ||
      (o.maxDepth !== null && depth >= o.maxDepth) ||
      !o.kinds.includes('transfer') ||
      (o.assets.length && !o.assets.includes(proof.asset!.id))
    )
      throw fail(409, 'Les limites de la version archivée excluent cette branche.');
    if (
      (await q.rows('SELECT 1 FROM sim_versions WHERE id=$1 AND frozen=0', [parent.version])).length
    )
      await freezePending(q, run);
    const version = randomUUID(),
      revision = current.revision + 1;
    // Reserve a distinct revision for this copy and keep future live snapshots distinct.
    await q.rows('UPDATE runs SET revision=$2 WHERE id=$1', [run, revision + 1]);
    const coverage = { ...parent.coverage, derivedFrom: parent.revision, branch: event };
    await q.rows(
      'INSERT INTO sim_versions(id,run,revision,coverage,frozen) VALUES($1,$2,$3,$4,1)',
      [version, run, revision, JSON.stringify(coverage)],
    );
    const cursor = { history: {}, pending: [], spentMs: 0, verified: 0, level };
    if (research) {
      await q.rows(
        "INSERT INTO sim_leads(run,investigation,sim,result,event,amount,level,created,branch,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'scheduled') ON CONFLICT(run,investigation,branch,event) DO UPDATE SET state='scheduled'",
        [
          run,
          research.investigation,
          sim,
          result,
          event,
          gap?.amount ?? scenario.frontier.find((f) => f.move === event)?.amount ?? '0',
          level,
          Date.now(),
          research.track ?? 'root',
        ],
      );
      await q.rows(
        "UPDATE sim_investigations SET turn=turn+1,reason='collecting' WHERE run=$1 AND id=$2",
        [run, research.investigation],
      );
    }
    const [ticket] = await q.rows(
      "INSERT INTO sim_enrichments(sim,event,version,chain,node,state,cursor,updated) VALUES($1,$2,$3,$4,$5,'queued',$6,$7) RETURNING *",
      [sim, event, version, node.chain, JSON.stringify(node), JSON.stringify(cursor), Date.now()],
    );
    return decodeEnrichment(ticket);
  });
}

// Copy a frozen version once, on a collector slot. Retrying a lease preserves the copied pages.
export async function prepareCopy(
  db: Store,
  t: Ticket,
  parentVersion: string,
  checkpoint: Checkpoint,
) {
  if (checkpoint.copied) return;
  await db.atomic(async (q) => {
    const [run] = await q.rows(
      "SELECT id,project,role FROM runs WHERE id=$1 AND status<>'deleting'" + (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [t.run],
    );
    const [owned] = run
      ? await q.rows(
          'SELECT 1 FROM sim_enrichments WHERE sim=$1 AND event=$2 AND token=$3' +
            (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
          [t.sim, t.event, t.token],
        )
      : [];
    if (!owned) throw Error('Collecte ciblée interrompue.');
    for (const [table, cols] of [
      ['sim_events', 'id,payload'],
      ['sim_receipts', 'chain,tx,data'],
      ['sim_gaps', 'node,reason'],
    ])
      await q.rows(
        'INSERT INTO ' +
          table +
          '(version,' +
          cols +
          ') SELECT $2,' +
          cols +
          ' FROM ' +
          table +
          ' WHERE version=$1 ON CONFLICT DO NOTHING',
        [parentVersion, t.version],
      );
    checkpoint.copied = true;
    await q.rows('UPDATE sim_enrichments SET cursor=$4 WHERE sim=$1 AND event=$2 AND token=$3', [
      t.sim,
      t.event,
      t.token,
      JSON.stringify(checkpoint),
    ]);
  });
  t.cursor = JSON.stringify(checkpoint);
}
// Schedule from published witnesses. Every fourth branch gives older, smaller leads a turn.
async function planBranch(db: Store, chains: Chain[]) {
  const filter = chains.map((_, n) => 'l.event LIKE $' + (n + 1)).join(' OR ');
  const waiting =
    "SELECT 1 FROM sim_leads l WHERE l.run=i.run AND l.investigation=i.id AND l.sim=h.latest AND l.state='waiting' AND (" +
    filter +
    ')';
  const hops =
    'CAST(' + jsonText(db.dialect, 's.settings', 'budget', 'hops') + ' AS INTEGER)*i.grants';
  const [i] = await db.rows(
    "SELECT i.*,h.latest AS head,h.branch,s.settings FROM sim_investigations i JOIN sim_tracks h ON h.run=i.run AND h.investigation=i.id JOIN simulations s ON h.latest=s.id WHERE i.paused=0 AND i.reason='' AND NOT EXISTS(SELECT 1 FROM storage_scan) AND NOT EXISTS(SELECT 1 FROM storage_cases c WHERE c.run=i.run AND c.blocked<>'') AND s.status IN ('running','complete') AND EXISTS(" +
      waiting +
      ') ORDER BY CASE WHEN EXISTS(' +
      waiting +
      ' AND l.level<=' +
      hops +
      ') THEN 0 ELSE 1 END,i.turn,h.level,s.created LIMIT 1',
    chains.map((c) => c + '/%'),
  );
  if (!i) return;
  const settings: ResearchSettings = JSON.parse(i.settings),
    cap = settings.budget;
  const eligible = chains.map((_, n) => 'event LIKE $' + (n + 5)).join(' OR ');
  const [lead] = await db.rows(
    "SELECT * FROM sim_leads WHERE run=$1 AND investigation=$2 AND sim=$3 AND state='waiting' AND level<=$4 AND (" +
      eligible +
      ') ORDER BY ' +
      (i.turn % 4 === 3
        ? 'created,level,'
        : 'length(explained) DESC,explained DESC,unresolved DESC,length(amount) DESC,amount DESC,level,') +
      'event LIMIT 1',
    [i.run, i.id, i.head, cap.hops * i.grants, ...chains.map((c) => c + '/%')],
  );
  if (
    !lead &&
    (
      await db.rows(
        "SELECT 1 FROM sim_tracks h JOIN simulations s ON s.id=h.latest WHERE h.run=$1 AND h.investigation=$2 AND s.status IN ('queued','running') LIMIT 1",
        [i.run, i.id],
      )
    ).length
  )
    return;
  if (
    !lead ||
    i.receipts >= cap.receipts * i.grants ||
    i.elapsed >= cap.seconds * 1000 * i.grants
  ) {
    await db.rows(
      "UPDATE sim_investigations SET reason='budget',paused=1 WHERE run=$1 AND id=$2 AND reason='' AND NOT EXISTS(SELECT 1 FROM sim_leads WHERE run=$1 AND investigation=$2 AND state='scheduled')",
      [i.run, i.id],
    );
    return;
  }
  try {
    await requestEnrichment(db, i.run, i.head, lead.result, lead.event);
  } catch (e) {
    if ((e as Error).message === scenarioCapacityMessage) {
      await db.atomic((q) => pauseScenario(q, i.head));
      return;
    }
    if ((e as { statusCode?: number }).statusCode !== 409) throw e;
    // A competing scheduler may have claimed this ticket. Only reject a lead still eligible on the same version.
    await db.rows(
      "UPDATE sim_leads SET state='excluded' WHERE run=$1 AND investigation=$2 AND event=$3 AND state='waiting' AND EXISTS(SELECT 1 FROM sim_investigations WHERE run=$1 AND id=$2 AND reason='' AND paused=0) AND sim=$4",
      [i.run, i.id, lead.event, i.head],
    );
  }
}
export async function claimEnrichment(
  db: Store,
  slots: Capacity,
  limit: number,
  providers: Partial<Record<Chain, string[]>> = {},
): Promise<Ticket | undefined> {
  const occupied = await db.rows(
    'SELECT p.provider,COUNT(*) AS n FROM sim_provider_slots p JOIN sim_enrichments t ON t.token=p.token WHERE t.wake>$1 GROUP BY p.provider',
    [Date.now()],
  );
  const usage = new Map(occupied.map((r) => [r.provider, Number(r.n)]));
  const chains = (Object.keys(slots) as Chain[]).filter(
    (c) => slots[c] > 0 && (providers[c] ?? [c]).every((p) => (usage.get(p) ?? 0) < 2),
  );
  if (!chains.length || limit <= 0) return;
  await planBranch(db, chains);
  return db.atomic(async (q) => {
    const now = Date.now();
    const [t] = await q.rows<Ticket>(
      "SELECT t.*,v.run,s.settings,a.evidence_epoch AS atlas_epoch FROM sim_enrichments t JOIN sim_versions v ON v.id=t.version JOIN simulations s ON s.id=t.sim JOIN runs owner ON owner.id=v.run LEFT JOIN runs a ON owner.role='folder' AND a.project=owner.project AND a.role='atlas' WHERE NOT EXISTS(SELECT 1 FROM storage_scan) AND NOT EXISTS(SELECT 1 FROM storage_cases c WHERE c.run=v.run AND c.blocked<>'') AND t.state IN ('queued','running') AND t.wake<=$1 AND t.chain IN (" +
        chains.map((_, i) => '$' + (i + 2)).join(',') +
        ') AND (s.settings IS NULL OR NOT EXISTS(SELECT 1 FROM sim_enrichments other JOIN sim_versions ov ON ov.id=other.version WHERE ov.run=v.run AND other.token IS NOT NULL AND other.wake>$1)) ORDER BY t.updated,t.sim,t.event LIMIT 1' +
        (db.dialect === 'pg' ? ' FOR UPDATE OF owner,t SKIP LOCKED' : ''),
      [now, ...chains],
    );
    if (!t) return;
    t.token = randomUUID();
    const checkpoint: Checkpoint = JSON.parse(t.cursor);
    t.width = Math.min(
      4,
      slots[t.chain],
      limit,
      checkpoint.initiated ? checkpoint.pending.length || 4 : 1,
    );
    if (t.settings) {
      const settings: ResearchSettings = JSON.parse(t.settings);
      const [i] = await q.rows('SELECT * FROM sim_investigations WHERE run=$1 AND id=$2', [
        t.run,
        settings.investigation,
      ]);
      if (!i || i.paused) return;
      t.width = Math.min(t.width, 2, settings.budget.receipts * i.grants - i.receipts);
      t.remainingMs = settings.budget.seconds * 1000 * i.grants - i.elapsed;
      if (t.width <= 0 || t.remainingMs <= 0) {
        await q.rows(
          "UPDATE sim_investigations SET paused=1,reason='budget' WHERE run=$1 AND id=$2",
          [t.run, settings.investigation],
        );
        await q.rows(
          "UPDATE sim_enrichments SET state='paused',token=NULL,wake=0 WHERE sim=$1 AND event=$2",
          [t.sim, t.event],
        );
        return;
      }
    }
    // Persistent slots coordinate workers sharing a provider. Expired and cancelled tickets release them.
    const free = new Map<string, number[]>();
    for (const host of [...(providers[t.chain] ?? [t.chain])].sort()) {
      await q.rows(
        "INSERT INTO sim_provider_slots(provider,slot,token) VALUES($1,0,''),($1,1,'') ON CONFLICT DO NOTHING",
        [host],
      );
      const rows = await q.rows(
        'SELECT p.slot,p.token FROM sim_provider_slots p WHERE p.provider=$1 ORDER BY p.slot' +
          (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
        [host],
      );
      const available: number[] = [];
      for (const row of rows)
        if (
          !row.token ||
          !(
            await q.rows('SELECT 1 FROM sim_enrichments WHERE token=$1 AND wake>$2', [
              row.token,
              now,
            ])
          ).length
        )
          available.push(row.slot);
      free.set(host, available);
      t.width = Math.min(t.width, available.length);
    }
    if (!t.width) return;
    for (const [host, slots] of free)
      for (const slot of slots.slice(0, t.width))
        await q.rows('UPDATE sim_provider_slots SET token=$3 WHERE provider=$1 AND slot=$2', [
          host,
          slot,
          t.token,
        ]);
    await q.rows(
      "UPDATE sim_enrichments SET token=$3,wake=$4,state='running' WHERE sim=$1 AND event=$2",
      [t.sim, t.event, t.token, now + leaseMs],
    );
    return t;
  });
}
export async function publishPage(db: Store, t: Ticket, page: CollectedPage) {
  const { base, node, checkpoint: c, gaps, batch, scanned } = page;
  const ids = [t.sim, t.event, t.token],
    chain = t.chain,
    o = base.coverage.options;
  await db.atomic(async (q) => {
    const [live] = await q.rows(
      "SELECT id,project,role FROM runs WHERE id=$1 AND status<>'deleting'" + (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [t.run],
    );
    if (
      !live ||
      !(
        await q.rows(
          'SELECT 1 FROM sim_enrichments WHERE sim=$1 AND event=$2 AND token=$3' +
            (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
          ids,
        )
      ).length
    )
      return;
    if (live.role === 'folder' && t.atlas_epoch != null)
      await lockEvidence(q, db.dialect, atlasId(live.project), t.atlas_epoch);
    if (base.research)
      await q.rows(
        'UPDATE sim_investigations SET receipts=receipts+$3,elapsed=elapsed+$4 WHERE run=$1 AND id=$2',
        [t.run, base.research.investigation, page.fresh, page.duration],
      );
    const blocked = await excluded(q, t.run);
    let added = Number(t.added);
    for (const { data, events: fetched } of batch) {
      const events = fetched.filter((e) => admitted(e, blocked));
      if (blocked.has(chain + ':tx:' + data.proof.tx) || (fetched.length && !events.length))
        continue;
      for (const e of events) {
        const [known] = await q.rows('SELECT payload FROM sim_events WHERE version=$1 AND id=$2', [
          t.version,
          e.id,
        ]);
        if (known) {
          const prior: Relation = JSON.parse(known.payload);
          if (
            prior.proof.blockHash !== e.proof.blockHash ||
            prior.proof.height !== e.proof.height ||
            prior.amount !== e.amount ||
            prior.from.id !== e.from.id ||
            prior.to.id !== e.to.id ||
            prior.asset?.id !== e.asset?.id ||
            (creditedAmount(prior) !== undefined &&
              creditedAmount(e) !== undefined &&
              creditedAmount(prior) !== creditedAmount(e))
          )
            throw Error('Un transfert contredit la preuve archivée.');
          if (
            (creditedAmount(prior) === undefined && creditedAmount(e) !== undefined) ||
            (prior.asset?.decimals === null && e.asset?.decimals != null) ||
            (prior.proof.chain === 'sol' &&
              ((transfer(prior)?.missingTokenSource && !transfer(e)?.missingTokenSource) ||
                (transfer(prior)?.missingTokenDestination &&
                  !transfer(e)?.missingTokenDestination)))
          ) {
            await q.rows('UPDATE sim_events SET payload=$3 WHERE version=$1 AND id=$2', [
              t.version,
              e.id,
              JSON.stringify({
                ...e,
                credited: e.credited ?? prior.credited,
                asset: { ...e.asset, decimals: e.asset?.decimals ?? prior.asset?.decimals },
              }),
            ]);
            c.changed = true;
          }
          continue;
        }
        if (o.maxEvents !== null && base.coverage.events + added >= o.maxEvents) {
          stopAtLimit(c, gaps, 'Nombre maximal de relations atteint.');
          break;
        }
        if (o.maxNodes !== null) {
          const a = jsonText(db.dialect, 'payload', 'from', 'id'),
            b = jsonText(db.dialect, 'payload', 'to', 'id');
          let fresh = 0;
          for (const id of new Set([e.from.id, e.to.id]))
            if (
              !(
                await q.rows(
                  'SELECT 1 FROM sim_events WHERE version=$1 AND (' +
                    a +
                    '=$2 OR ' +
                    b +
                    '=$2) LIMIT 1',
                  [t.version, id],
                )
              ).length
            )
              fresh++;
          const [n] =
            base.coverage.nodes === undefined
              ? await q.rows(
                  'SELECT COUNT(*) AS n FROM (SELECT ' +
                    a +
                    ' FROM sim_events WHERE version=$1 UNION SELECT ' +
                    b +
                    ' FROM sim_events WHERE version=$1) a',
                  [base.version],
                )
              : [];
          if ((base.coverage.nodes ?? Number(n.n)) + (c.extraNodes ?? 0) + fresh > o.maxNodes) {
            gaps.add('Nombre maximal de nœuds atteint.');
            continue;
          }
          c.extraNodes = (c.extraNodes ?? 0) + fresh;
        }
        await q.rows('INSERT INTO sim_events(version,id,payload) VALUES($1,$2,$3)', [
          t.version,
          e.id,
          JSON.stringify(e),
        ]);
        added++;
      }
      if(live.role==='folder') await publishScenarioReceipt(q,live.project,data,events);
      const receipt = await q.rows(
        'INSERT INTO sim_receipts(version,chain,tx,data) VALUES($1,$2,$3,$4) ON CONFLICT(version,chain,tx) DO UPDATE SET data=excluded.data WHERE sim_receipts.data<>excluded.data RETURNING tx',
        [t.version, chain, data.proof.tx, JSON.stringify(data)],
      );
      if (receipt.length) c.changed = true;
    }
    for (const reason of gaps) {
      const gap = await q.rows(
        'INSERT INTO sim_gaps(version,node,reason) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING reason',
        [t.version, node.id, reason],
      );
      if (gap.length) c.changed = true;
    }
    const done = !c.pending.length && !c.history;
    const newAnchor = c.anchor && c.anchor.hash !== base.coverage.anchors[chain]?.hash;
    const reuseVersion = done && base.research && !added && !c.changed && !newAnchor;
    let derived: string | null = null;
    if (done && !reuseVersion) {
      const [n] = await q.rows('SELECT COUNT(*) AS n FROM sim_gaps WHERE version=$1', [t.version]);
      const coverage: Coverage = {
        ...base.coverage,
        derivedFrom: base.revision,
        capturedEvents: base.research
          ? Number(
              (
                await q.rows('SELECT COUNT(*) AS n FROM sim_events WHERE version=$1', [t.version])
              )[0].n,
            )
          : undefined,
        capturedReceipts: base.research
          ? Number(
              (
                await q.rows('SELECT COUNT(*) AS n FROM sim_receipts WHERE version=$1', [t.version])
              )[0].n,
            )
          : undefined,
        anchors: c.anchor ? { ...base.coverage.anchors, [chain]: c.anchor } : base.coverage.anchors,
        elapsedMs: (base.coverage.elapsedMs ?? 0) + c.spentMs,
        branch: t.event,
        events: base.coverage.events + added,
        nodes:
          base.coverage.nodes === undefined || (added && o.maxNodes === null)
            ? undefined
            : base.coverage.nodes + (c.extraNodes ?? 0),
        gaps: Number(n.n),
      };
      await q.rows('UPDATE sim_versions SET coverage=$2 WHERE id=$1', [
        t.version,
        JSON.stringify(coverage),
      ]);
      const seed = await archived(q, t.version, base.seed);
      derived = (
        await enqueueSimulation(
          q,
          t.run,
          t.version,
          seed,
          base.direction ?? 'forward',
          base.target,
          undefined,
          base.research,
        )
      ).id;
    }
    if (done && base.research) {
      await q.rows(
        "UPDATE sim_leads SET state='done' WHERE run=$1 AND investigation=$2 AND event=$3 AND sim=$4",
        [t.run, base.research.investigation, t.event, t.sim],
      );
      if (derived)
        await q.rows(
          'UPDATE sim_tracks SET latest=$3,level=$4 WHERE run=$1 AND investigation=$2 AND latest=$5',
          [t.run, base.research.investigation, derived, c.level ?? 1, t.sim],
        );
      await q.rows("UPDATE sim_investigations SET reason='' WHERE run=$1 AND id=$2", [
        t.run,
        base.research.investigation,
      ]);
    }
    await q.rows(
      'UPDATE sim_enrichments SET state=$4,cursor=$5,updated=$6,scanned=scanned+$7,added=$8,derived=$9,token=NULL,wake=0,attempt=0,message=$10,version=$11 WHERE sim=$1 AND event=$2 AND token=$3',
      [
        ...ids,
        done ? 'complete' : 'running',
        JSON.stringify(c),
        Date.now(),
        scanned,
        added,
        derived,
        [...gaps].join(' ') || (done && !added ? 'Aucun nouveau transfert compatible.' : ''),
        reuseVersion ? base.version : t.version,
      ],
    );
    if (reuseVersion) await q.rows('DELETE FROM sim_versions WHERE id=$1', [t.version]);
  });
}

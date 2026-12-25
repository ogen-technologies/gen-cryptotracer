import { atlasId } from '../../../packages/core/projects.ts';
import { authorizedScope } from '../projects.ts';
import { projectConnection } from '../project-view.ts';
import { setImmediate as yieldToQueue } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import {
  displayAmount,
  type Run,
  type Chain,
  type Relation,
} from '../../../packages/core/model.ts';
import {
  creditedAmount,
  defaultResearchBudget,
  type ResearchSettings,
  type ResearchBudget,
  eligibleSeed,
  summarizeScenario,
  type Coverage,
  type Reading,
  type Scenario,
  type Simulation,
  type TraceDirection,
} from '../../../packages/core/simulation.ts';
import type { Conn, Row, Store } from '../db.ts';
import { getRun } from '../case-store.ts';
import { excluded, admitted } from '../storage/exclusions.ts';
import { ensureScenarioAvailable } from '../storage/capacity.ts';
import { registerLeads } from './research.ts';
import { captureVersion, collectScope, saveScope } from './capture.ts';
import { matchesBlock } from '../receipt-data.ts';
import { allowedMovement, savedReceipt } from './lookup.ts';
import { jsonText } from '../sql.ts';
import { freezeWhole, requireCaptured } from './archive.ts';
import { initialTask, type Batch, type Task } from './solver.ts';
import { MovementIndex, type Parameters } from './index.ts';

import { fail, simulation, archived, scenario, isUpstreamModel } from './reads.ts';
export { fail, archived, listSimulations, simulation, scenario, page } from './reads.ts';
export interface Start {
  points?: string[];
  direction?: TraceDirection;
  seed?: string;
  reference?: string;
  principal?: string;
  budget?: Partial<ResearchBudget>;
  transaction?: { chain: Chain; tx: string };
  conversion?: { result: string; event: string };
  parent?: string;
  result?: string;
  fromSeed?: boolean;
  target?: { node: string; amount: string };
}
export async function start(db: Store, run: string, body: Start = {}) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    (body.direction !== undefined &&
      body.direction !== 'forward' &&
      body.direction !== 'backward') ||
    (body.result && !body.parent) ||
    (body.fromSeed !== undefined &&
      (typeof body.fromSeed !== 'boolean' || !body.parent || !!body.result)) ||
    (body.reference !== undefined && (!body.seed || !!body.parent || !!body.transaction)) ||
    [body.seed, body.result, body.parent, body.reference].some(
      (s) => s !== undefined && (typeof s !== 'string' || s.length > 1024),
    ) ||
    (body.target !== undefined && (!body.target || typeof body.target !== 'object'))
  )
    throw fail(400, 'Paramètres de simulation invalides.');
  const budget =
    body.budget === undefined
      ? { hops: 0, receipts: 0, seconds: 0 }
      : { ...defaultResearchBudget, ...body.budget };
  if (
    (body.budget !== undefined &&
      (!body.budget || typeof body.budget !== 'object' || Array.isArray(body.budget))) ||
    !Object.keys(budget).every((k) => Object.hasOwn(defaultResearchBudget, k)) ||
    !Object.values(budget).every((v) => Number.isSafeInteger(v) && v >= 0) ||
    budget.hops > 64 ||
    budget.receipts > 100000 ||
    budget.seconds > 86400 ||
    (body.principal !== undefined &&
      (typeof body.principal !== 'string' ||
        !/^\d{1,100}$/.test(body.principal) ||
        BigInt(body.principal) === 0n)) ||
    (body.transaction &&
      (typeof body.transaction.tx !== 'string' || body.transaction.tx.length > 150)) ||
    (body.conversion &&
      (!body.parent ||
        typeof body.conversion.result !== 'string' ||
        typeof body.conversion.event !== 'string'))
  )
    throw fail(400, 'Paramètres de simulation invalides.');
  return db.atomic(async (q) => {
    const owner = await getRun(q, run, false);
    if (!owner) throw fail(404, 'Dossier introuvable.');
    const folder=owner.role==='folder';
    if(owner.role==='atlas' || owner.role==='primary') throw fail(400,'Choisissez un dossier d’enquête.');
    const evidenceId=folder ? atlasId(owner.project!) : run;
    const scope = !folder && body.points
      ? await authorizedScope(q, owner.project ?? '', body.points)
      : undefined;
    if (scope && (scope.active !== run || body.parent))
      throw fail(400, 'Sélection de points invalide.');
    const ids = scope?.ids ?? [run],
      slots = ids.map((_, i) => '$' + (i + 1)).join(',');
    if (db.dialect === 'pg') {
      const locked = await q.rows(
        "SELECT id FROM runs WHERE status<>'deleting' AND id IN (" +
          slots +
          ') ORDER BY id FOR UPDATE',
        ids,
      );
      if (locked.length !== ids.length) throw fail(404, 'Point absent du projet.');
    }
    const evidence = scope ? projectConnection(q, db.dialect, scope) : q;
    const current = await getRun(evidence, evidenceId);
    if (!current) throw fail(404, 'Dossier introuvable.');
    if (current.example) throw fail(409, 'Ce dossier de démonstration est figé.');
    const layers =
      scope && scope.ids.length > 1
        ? await q.rows(
            'SELECT id,graph_revision,anchors FROM runs WHERE id IN (' + slots + ') ORDER BY id',
            ids,
          )
        : [];
    const points = layers.map((row) => ({
      id: String(row.id),
      graphRevision: Number(row.graph_revision),
      anchors: JSON.parse(row.anchors) as Run['anchors'],
    }));
    let version: string, seed: Relation, prefix: Scenario | undefined;
    let research: ResearchSettings | undefined;
    let direction: TraceDirection = body.direction ?? 'forward';
    await ensureScenarioAvailable(q, run);
    if (body.parent) {
      if (
        body.seed ||
        body.transaction ||
        body.principal !== undefined ||
        (body.budget !== undefined && !body.fromSeed) ||
        (body.conversion && (body.result || body.target || body.fromSeed))
      )
        throw fail(400, 'Paramètres de simulation invalides.');
      const parent = await simulation(q, run, body.parent);
      research = parent.research;
      direction = parent.direction ?? 'forward';
      if (body.direction && body.direction !== direction)
        throw fail(400, 'Le sens doit correspondre au calcul archivé.');
      if (body.result && direction === 'backward')
        throw fail(400, 'La recherche de provenance inclut déjà les financements récursifs.');
      version = parent.version;
      seed = await archived(q, version, parent.seed);
      if (body.budget !== undefined)
        research = {
          investigation: randomUUID(),
          direction,
          principal: parent.research?.principal ?? creditedAmount(seed)!,
          budget,
        };
      if (body.conversion) {
        const selected = await scenario(q, parent.id, body.conversion.result);
        const branch = selected.conversions?.find((c) => c.next.id === body.conversion!.event);
        if (!branch) throw fail(400, 'Conversion non documentée.');
        return continueConversion(q, run, parent, selected.id, branch);
      } else if (body.result) {
        prefix = await scenario(q, parent.id, body.result);
        if (!prefix.total || !prefix.frontier.length)
          throw fail(400, 'Choisissez une répartition complète à prolonger.');
      } else if (!body.fromSeed) {
        const [r] = await q.rows('SELECT prefix FROM simulations WHERE id=$1', [parent.id]);
        if (r.prefix) prefix = JSON.parse(r.prefix);
      }
    } else {
      const [r] = await evidence.rows('SELECT payload FROM event_records WHERE run=$1 AND id=$2', [
        evidenceId,
        body.seed ?? '',
      ]);
      const saved =
        body.transaction &&
        (await savedReceipt(evidence, evidenceId, body.transaction.chain, body.transaction.tx));
      let { data: receiptData, receipt, anchor: lookupAnchor } = saved ?? {};
      let reference: Relation | undefined;
      if (body.reference) {
        const prior = await simulation(q, run, body.reference);
        for (const dependency of prior.coverage.points ?? [])
          if (
            !points.some(
              (p) => p.id === dependency.id && p.graphRevision === dependency.graphRevision,
            )
          )
            points.push(dependency);
        reference = await archived(q, prior.version, body.seed!);
        lookupAnchor = prior.coverage.anchors[reference.proof.chain];
        const [row] = await q.rows(
          'SELECT data FROM sim_receipts WHERE version=$1 AND chain=$2 AND tx=$3',
          [prior.version, reference.proof.chain, reference.proof.tx],
        );
        if (row) {
          receiptData = row.data;
          receipt = JSON.parse(row.data);
        }
      }
      const cached = receipt?.events.find(
        (e) =>
          e.id === body.seed &&
          e.proof.chain === receipt.proof.chain &&
          e.proof.tx === receipt.proof.tx &&
          e.proof.height === receipt.proof.height &&
          e.proof.blockHash === receipt.proof.blockHash,
      );
      const local: Relation | undefined = r && JSON.parse(r.payload);
      if (
        local &&
        ((receipt && !matchesBlock(local.proof, receipt.proof)) ||
          (reference && !matchesBlock(local.proof, reference.proof)))
      )
        throw fail(409, 'Le reçu ne correspond pas au bloc archivé.');
      const candidate = cached ?? local ?? reference;
      if (candidate && !admitted(candidate, await excluded(q, evidenceId)))
        throw fail(409, 'Cette branche est exclue.');
      if (
        !candidate ||
        !eligibleSeed(candidate) ||
        (reference && !allowedMovement(candidate, current.options)) ||
        (body.transaction &&
          (candidate.proof.tx !== body.transaction.tx ||
            candidate.proof.chain !== body.transaction.chain ||
            !allowedMovement(candidate, current.options)))
      )
        throw fail(
          400,
          'Sélectionnez un transfert fongible crédité, ou une sortie Bitcoin précise.',
        );
      seed = candidate;
      const anchors = { ...current.anchors };
      for (const point of points)
        for (const [key, pin] of Object.entries(point.anchors)) {
          const chain = key as Chain;
          if (pin && (!anchors[chain] || anchors[chain]!.height < pin.height)) anchors[chain] = pin;
        }
      if (lookupAnchor && !anchors[seed.proof.chain]) anchors[seed.proof.chain] = lookupAnchor;
      const anchor = anchors[seed.proof.chain];
      if (
        anchor &&
        (seed.proof.height > anchor.height ||
          (seed.proof.height === anchor.height && seed.proof.blockHash !== anchor.hash))
      )
        throw fail(409, 'Le reçu ne correspond pas au bloc archivé.');
      const scoped = folder ||
        points.length > 0 ||
        current.status === 'running' ||
        body.budget !== undefined ||
        body.principal !== undefined ||
        !!body.transaction ||
        !!reference;
      const [state] = await q.rows('SELECT evidence_epoch,used_ms FROM runs WHERE id=$1', [evidenceId]);
      const captureKey = createHash('sha256')
        .update(
          JSON.stringify([
            seed.id,
            points,
            direction,
            current.graphRevision,
            anchors,
            current.options,
            state.evidence_epoch,
            current.status,
            seed.proof.blockHash,
          ]),
        )
        .digest('hex');
      const [existing] = scoped
        ? await q.rows(
            'SELECT id FROM sim_versions WHERE run=$1 AND ' +
              jsonText(db.dialect, 'coverage', 'capture', 'key') +
              '=$2 AND ' +
              jsonText(db.dialect, 'coverage', 'derivedFrom') +
              ' IS NULL ORDER BY revision DESC LIMIT 1',
            [run, captureKey],
          )
        : await q.rows('SELECT id FROM sim_versions WHERE run=$1 AND revision=$2', [
            run,
            current.revision,
          ]);
      version = existing?.id ?? randomUUID();
      if (scoped)
        research = {
          principal: String(BigInt(body.principal ?? creditedAmount(seed)!)),
          budget,
          direction,
          investigation: randomUUID(),
        };
      if (!existing) {
        const [g] = await q.rows(
          'SELECT used_ms,(SELECT COUNT(*) FROM gaps WHERE run=$1) AS n FROM runs WHERE id=$1',
          [run],
        );
        const coverage: Coverage = {
          ...(points.length ? { points } : {}),
          status: current.status,
          anchors,
          options: current.options,
          pending: current.pending,
          gaps: g.n,
          events: current.events,
          nodes: current.nodes,
          elapsedMs: Number(g.used_ms),
          graphRevision: current.graphRevision,
        };
        let revision = (await getRun(q, run, false))!.revision;
        if (scoped) {
          revision++;
          await q.rows('UPDATE runs SET revision=revision+2 WHERE id=$1', [run]);
          coverage.capture = {
            event: seed.id,
            direction,
            epoch: state.evidence_epoch,
            key: captureKey,
          };
        }
        await q.rows(
          'INSERT INTO sim_versions(id,run,revision,coverage,frozen) VALUES($1,$2,$3,$4,$5)',
          [version, run, revision, JSON.stringify(coverage), scoped ? 2 : 0],
        );
        if (scoped) {
          await q.rows('INSERT INTO sim_events(version,id,payload) VALUES($1,$2,$3)', [
            version,
            seed.id,
            JSON.stringify(seed),
          ]);
          if (receiptData)
            await q.rows('INSERT INTO sim_receipts(version,chain,tx,data) VALUES($1,$2,$3,$4)', [
              version,
              seed.proof.chain,
              seed.proof.tx,
              receiptData,
            ]);
        }
        if (points.length || folder)
          await saveScope(q, version, await collectScope(evidence, evidenceId, version, coverage));
        else if (!scoped) await freezeWhole(q, run, version);
      }
    }
    return enqueueSimulation(q, run, version, seed, direction, body.target, prefix, research);
  });
}
export async function enqueueSimulation(
  q: Conn,
  run: string,
  version: string,
  seed: Relation,
  direction: TraceDirection,
  requested?: Start['target'],
  prefix?: Scenario,
  research?: ResearchSettings,
) {
  const principal = research?.principal ?? creditedAmount(seed)!;
  if (BigInt(principal) <= 0n || BigInt(principal) > BigInt(creditedAmount(seed)!))
    throw fail(400, 'Le montant suivi doit être compris dans le crédit net.');
  if (
    requested &&
    (typeof requested.node !== 'string' ||
      !requested.node.trim() ||
      requested.node.length > 400 ||
      typeof requested.amount !== 'string' ||
      !/^\d{1,100}$/.test(requested.amount) ||
      BigInt(requested.amount) > BigInt(principal))
  )
    throw fail(400, 'Indiquez une adresse et un montant compris dans le principal.');
  const target = requested
    ? { node: requested.node, amount: String(BigInt(requested.amount)) }
    : undefined;
  // A legacy continuation has no per-credit provenance. A fresh replay of its seed does.
  const model = direction === 'backward' ? 4 : prefix && !prefix.structure ? 1 : 2;
  const identity =
    model +
    '/' +
    (prefix?.reading ?? 'both') +
    '/' +
    (direction === 'backward' ? 'backward/' : '') +
    createHash('sha256')
      .update(
        JSON.stringify([
          model,
          seed.id,
          prefix?.id,
          target,
          ...(research
            ? [
                principal,
                research.budget,
                ...(research.track ? [research.investigation, research.track] : []),
              ]
            : []),
        ]),
      )
      .digest('hex');
  const [prior] = await q.rows('SELECT id FROM simulations WHERE version=$1 AND identity=$2', [
    version,
    identity,
  ]);
  if (prior) return simulation(q, run, prior.id);
  const id = randomUUID();
  await q.rows(
    "INSERT INTO simulations(id,version,identity,seed,title,target,prefix,created,status,settings) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued',$9)",
    [
      id,
      version,
      identity,
      seed.id,
      displayAmount(principal, seed.asset),
      target ? JSON.stringify(target) : null,
      prefix ? JSON.stringify(prefix) : null,
      Date.now(),
      research ? JSON.stringify(research) : null,
    ],
  );
  if (research) {
    await q.rows(
      'INSERT INTO sim_investigations(run,id,reason) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [
        run,
        research.investigation,
        Object.values(research.budget).some((v) => v === 0) ? 'local' : '',
      ],
    );
    await q.rows(
      'INSERT INTO sim_tracks(run,investigation,branch,latest,level) VALUES($1,$2,$3,$4,0) ON CONFLICT DO NOTHING',
      [run, research.investigation, research.track ?? 'root', id],
    );
  }
  for (const reading of (prefix ? [prefix.reading] : ['whole', 'partial']) as Reading[]) {
    const t = initialTask(reading, prefix);
    await q.rows('INSERT INTO sim_work(id,sim,payload,wake) VALUES($1,$2,$3,1),($4,$2,$5,0)', [
      randomUUID(),
      id,
      JSON.stringify(t),
      randomUUID(),
      JSON.stringify({ reading, stack: [], preview: t.stack[0].at }),
    ]);
    if (model === 4)
      await q.rows('INSERT INTO sim_work(id,sim,payload,wake) VALUES($1,$2,$3,0)', [
        randomUUID(),
        id,
        JSON.stringify({ reading, stack: [], fundingPreview: { queue: [], seen: [] } }),
      ]);
  }
  return simulation(q, run, id);
}
async function continueConversion(
  q: Conn,
  run: string,
  parent: Simulation,
  result: string,
  branch: NonNullable<Scenario['conversions']>[number],
) {
  const seed = await archived(q, parent.version, branch.next.id),
    prior = parent.research;
  const direction = parent.direction ?? 'forward',
    investigation = prior?.investigation ?? randomUUID();
  const track = createHash('sha256')
    .update(JSON.stringify([direction, seed.id, branch.min, branch.max]))
    .digest('hex');
  const [known] = await q.rows(
    'SELECT latest FROM sim_tracks WHERE run=$1 AND investigation=$2 AND branch=$3',
    [run, investigation, track],
  );
  if (known) return simulation(q, run, known.latest);
  const settings: ResearchSettings = {
    direction,
    investigation,
    principal: branch.max,
    budget: prior?.budget ?? { hops: 0, receipts: 0, seconds: 0 },
    track,
    continuation: {
      parent: parent.id,
      result,
      event: seed.id,
      min: branch.min,
      max: branch.max,
      asset: seed.asset!.id,
    },
  };
  const child = await enqueueSimulation(
    q,
    run,
    parent.version,
    seed,
    direction,
    undefined,
    undefined,
    settings,
  );
  const [head] = await q.rows(
    'SELECT level FROM sim_tracks WHERE run=$1 AND investigation=$2 AND branch=$3',
    [run, investigation, prior?.track ?? 'root'],
  );
  await q.rows('UPDATE sim_tracks SET level=$4 WHERE run=$1 AND investigation=$2 AND branch=$3', [
    run,
    investigation,
    track,
    Number(head?.level ?? 0) + 1,
  ]);
  return child;
}
async function followConversions(
  q: Conn,
  dialect: Store['dialect'],
  run: string,
  sim: string,
  results: Scenario[],
) {
  const branches = new Map<
    string,
    { result: string; branch: NonNullable<Scenario['conversions']>[number] }
  >();
  for (const r of results)
    for (const branch of r.conversions ?? []) {
      const prior = branches.get(branch.next.id);
      if (!prior || BigInt(branch.min) > BigInt(prior.branch.min))
        branches.set(branch.next.id, { branch, result: r.id });
    }
  if (!branches.size) return;
  const parent = await simulation(q, run, sim),
    settings = parent.research;
  if (!settings) return;
  const [head] = await q.rows(
    'SELECT h.level,i.grants,i.paused FROM sim_tracks h JOIN sim_investigations i ON i.run=h.run AND i.id=h.investigation WHERE h.run=$1 AND h.latest=$2',
    [run, sim],
  );
  if (!head || head.paused || head.level >= settings.budget.hops * head.grants) return;
  for (const { branch, result } of branches.values()) {
    // Precompute one local continuation per movement. Alternative allocations remain available on demand.
    const [existing] = await q.rows(
      'SELECT 1 FROM simulations WHERE version=$1 AND seed=$2 AND settings IS NOT NULL AND ' +
        jsonText(dialect, 'settings', 'investigation') +
        '=$3 LIMIT 1',
      [parent.version, branch.next.id, settings.investigation],
    );
    if (!existing) await continueConversion(q, run, parent, result, branch);
  }
}
export async function controlSimulation(db: Store, run: string, id: string, action: string) {
  if (!['pause', 'resume'].includes(action)) throw fail(400, 'Commande inconnue.');
  return db.atomic(async (q) => {
    if (db.dialect === 'pg')
      await q.rows('SELECT id FROM simulations WHERE id=$1 FOR UPDATE', [id]);
    const s = await simulation(q, run, id);
    if (action === 'resume') {
      const [version] = await q.rows('SELECT frozen FROM sim_versions WHERE id=$1', [s.version]);
      requireCaptured(version.frozen);
      await ensureScenarioAvailable(q, run);
      if ((await q.rows('SELECT 1 FROM storage_purges WHERE sim=$1', [id])).length)
        throw fail(409, 'Suppression en cours.');
    }
    if (s.status !== 'complete') {
      await q.rows("UPDATE simulations SET status=$2,error='' WHERE id=$1", [
        id,
        action === 'pause' ? 'paused' : 'queued',
      ]);
      await q.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE sim=$1', [id]);
    }
    return simulation(q, run, id);
  });
}
export interface Lease {
  groupedOrigins?: boolean;
  automatic?: boolean;
  id: string;
  sim: string;
  run: string;
  version: string;
  seed: string;
  token: string;
  task: Task;
  parameters: Parameters;
}
export async function claim(db: Store): Promise<Lease | undefined> {
  if (
    !(await db.rows("SELECT 1 FROM simulations WHERE status IN ('queued','running') LIMIT 1"))
      .length
  )
    return;
  return db.atomic(async (q) => {
    const now = Date.now();
    const [s] = await q.rows(
      "SELECT s.*,v.run,v.coverage FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE s.status IN ('queued','running') AND NOT EXISTS(SELECT 1 FROM storage_scan) AND NOT EXISTS(SELECT 1 FROM storage_cases c WHERE c.run=v.run AND c.blocked<>'') AND EXISTS (SELECT 1 FROM sim_work w WHERE w.sim=s.id AND w.wake<=$1) ORDER BY s.turn,s.created,s.id LIMIT 1" +
        (db.dialect === 'pg' ? ' FOR UPDATE OF s SKIP LOCKED' : ''),
      [now],
    );
    if (!s) return;
    const [w] = await q.rows(
      'SELECT * FROM sim_work WHERE sim=$1 AND wake<=$2 ORDER BY wake,id LIMIT 1',
      [s.id, now],
    );
    const token = randomUUID();
    await q.rows('UPDATE sim_work SET token=$2,wake=$3 WHERE id=$1', [w.id, token, now + 60_000]);
    await q.rows("UPDATE simulations SET turn=$2,status='running' WHERE id=$1", [s.id, now]);
    return {
      id: w.id,
      sim: s.id,
      automatic: !!JSON.parse(s.coverage).automatic,
      groupedOrigins: s.identity.startsWith('4/'),
      run: s.run,
      version: s.version,
      seed: s.seed,
      token,
      task: JSON.parse(w.payload),
      parameters: {
        principal: s.settings ? JSON.parse(s.settings).principal : undefined,
        recursive: s.identity.startsWith('2/') || isUpstreamModel(s.identity),
        direction: isUpstreamModel(s.identity) ? 'backward' : 'forward',
        target: s.target ? JSON.parse(s.target) : undefined,
        prefix: s.prefix ? JSON.parse(s.prefix) : undefined,
      },
    };
  });
}
export async function readIndex(db: Store, l: Lease) {
  const [v] = await db.rows('SELECT frozen,coverage FROM sim_versions WHERE id=$1', [l.version]);
  if (!v) throw Error('Dossier supprimé.');
  requireCaptured(v.frozen);
  if (v.frozen === 2) await captureVersion(db, l.run, l.version, JSON.parse(v.coverage));
  else if (!v.frozen)
    await db.atomic(async (q) => {
      if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [l.run]);
      const [current] = await q.rows('SELECT frozen FROM sim_versions WHERE id=$1', [l.version]);
      requireCaptured(current.frozen);
      if (!current.frozen) await freezeWhole(q, l.run, l.version);
    });
  const captured =
    v.frozen === 2
      ? (await db.rows('SELECT coverage FROM sim_versions WHERE id=$1', [l.version]))[0]
      : v;
  const index = new MovementIndex([], new Map(), JSON.parse(captured.coverage));
  for (const gap of await db.rows('SELECT node,reason FROM sim_gaps WHERE version=$1', [l.version]))
    index.issue(gap.node, gap.reason);
  let last = '';
  while (true) {
    const rows = await db.rows(
      'SELECT id,payload FROM sim_events WHERE version=$1 AND id>$2 ORDER BY id LIMIT 512',
      [l.version, last],
    );
    if (!rows.length) break;
    for (const r of rows) index.add(JSON.parse(r.payload));
    last = rows.at(-1)!.id;
    await yieldToQueue();
  }
  let chain = '',
    tx = '';
  while (true) {
    const rows = await db.rows(
      'SELECT chain,tx,data FROM sim_receipts WHERE version=$1 AND (chain,tx)>($2,$3) ORDER BY chain,tx LIMIT 128',
      [l.version, chain, tx],
    );
    if (!rows.length) break;
    for (const r of rows) index.receipt(r.chain + '/' + r.tx, JSON.parse(r.data));
    ({ chain, tx } = rows.at(-1)!);
    await yieldToQueue();
  }
  index.finish();
  return index;
}
async function insertRows(q: Conn, head: string, rows: (string | number)[][], tail: string) {
  const returned: Row[] = [];
  for (let i = 0; i < rows.length; i += 80) {
    const args: (string | number)[] = [];
    const values = rows
      .slice(i, i + 80)
      .map((row) => '(' + row.map((v) => '$' + args.push(v)).join(',') + ')');
    returned.push(...(await q.rows(head + ' VALUES ' + values.join(',') + ' ' + tail, args)));
  }
  return returned;
}
async function saveResults(q: Conn, sim: string, results: Scenario[], groupedOrigins: boolean) {
  const unique = new Map(results.map((r) => [r.id, r]));
  const stored = await insertRows(
    q,
    'INSERT INTO sim_results(sim,id,reading,complete,payload)',
    [...unique.values()].map((r) => [sim, r.id, r.reading, r.total ? 1 : 0, JSON.stringify(r)]),
    'ON CONFLICT DO NOTHING RETURNING id',
  );
  type Example = { r: Scenario; group: string; summary: ReturnType<typeof summarizeScenario> };
  const families = new Map<string, Example>();
  function record(key: string, item: Example) {
    const previous = families.get(key);
    if (previous) {
      const score = (e: Example) => [
        BigInt(e.r.total),
        BigInt(e.r.traced),
        BigInt(e.summary.upstream?.deeper ?? 0),
        BigInt(e.r.structure?.depth ?? 0),
        BigInt(e.r.steps.length),
      ];
      const a = score(item),
        b = score(previous);
      const index = a.findIndex((v, i) => v !== b[i]);
      if (index >= 0 ? a[index] < b[index] : item.r.id >= previous.r.id) return;
    }
    families.set(key, item);
  }
  const ranges = new Map<
    string,
    {
      reading: Reading;
      node: string;
      data: string;
      lo: bigint;
      hi: bigint;
      loId: string;
      hiId: string;
      seen: number;
    }
  >();
  for (const row of stored) {
    const r = unique.get(row.id)!;
    const summary = summarizeScenario(r);
    if (groupedOrigins) {
      const credits = (r.steps[0].funding ?? []).map((f) => f.event).sort();
      const family = createHash('sha256')
        .update(JSON.stringify([r.reading, credits]))
        .digest('hex');
      const distinctReading =
        r.reading === 'whole' ||
        r.steps.slice(1).some((m) => BigInt(m.attributed) < BigInt(m.net ?? m.observed));
      record('v/' + r.id, { r, group: distinctReading ? family : 'whole/' + family, summary });
      if (distinctReading) {
        record(family, { r, group: 'direct', summary });
        if (r.structure?.merges) record('c/' + family, { r, group: 'combined', summary });
      }
    } else {
      const family = createHash('sha256')
        .update(
          JSON.stringify([
            r.reading,
            r.steps.map((x) => x.event),
            r.ends.map((h) => h.node.id),
            r.total,
            ...(r.structure
              ? [
                  r.steps.map((s) => s.funding?.map((source) => source.event)),
                  r.frontier.map((lot) => lot.move),
                ]
              : []),
          ]),
        )
        .digest('hex');
      record(family, { r, group: '', summary });
    }
    if (!r.total) continue;
    for (const h of r.ends) {
      const key = r.reading + '/' + h.node.id,
        amount = BigInt(h.amount),
        old = ranges.get(key);
      if (old) {
        old.seen++;
        if (amount < old.lo) {
          old.lo = amount;
          old.loId = r.id;
        }
        if (amount > old.hi) {
          old.hi = amount;
          old.hiId = r.id;
        }
      } else
        ranges.set(key, {
          reading: r.reading,
          node: h.node.id,
          data: JSON.stringify({ node: h.node, unit: r.unit }),
          lo: amount,
          hi: amount,
          loId: r.id,
          hiId: r.id,
          seen: 1,
        });
    }
  }
  await insertRows(
    q,
    'INSERT INTO sim_examples(sim,reading,family,result,complete,hops,split_count,max_depth,summary,explained,origin_key,deep_amount)',
    [...families].map(([key, { r, group, summary }]) => [
      sim,
      r.reading,
      key,
      r.id,
      r.total ? 1 : 0,
      r.steps.length,
      (r.direction === 'backward' ? r.structure?.merges : r.structure?.splits) ?? 0,
      r.structure?.depth ?? 0,
      JSON.stringify(summary),
      r.traced,
      group,
      summary.upstream?.deeper ?? '0',
    ]),
    'ON CONFLICT(sim,reading,family) DO UPDATE SET result=excluded.result,summary=excluded.summary,complete=excluded.complete,hops=excluded.hops,split_count=excluded.split_count,max_depth=excluded.max_depth,explained=excluded.explained,deep_amount=excluded.deep_amount WHERE ' +
      '(excluded.complete,length(excluded.explained),excluded.explained,length(excluded.deep_amount),excluded.deep_amount,excluded.max_depth,excluded.hops) > ' +
      '(sim_examples.complete,length(sim_examples.explained),sim_examples.explained,length(sim_examples.deep_amount),sim_examples.deep_amount,sim_examples.max_depth,sim_examples.hops) OR ' +
      '(excluded.complete=sim_examples.complete AND excluded.explained=sim_examples.explained AND excluded.deep_amount=sim_examples.deep_amount AND excluded.max_depth=sim_examples.max_depth AND excluded.hops=sim_examples.hops AND excluded.result<sim_examples.result)',
  );
  // Non-negative canonical decimal strings compare exactly by length, then by digits.
  const extreme = (field: string, op: string, value = field) =>
    'CASE WHEN (length(excluded.' +
    field +
    '),excluded.' +
    field +
    ')' +
    op +
    '(length(sim_ranges.' +
    field +
    '),sim_ranges.' +
    field +
    ') THEN excluded.' +
    value +
    ' ELSE sim_ranges.' +
    value +
    ' END';
  await insertRows(
    q,
    'INSERT INTO sim_ranges(sim,reading,node,payload,minimum,maximum,seen,min_result,max_result)',
    [...ranges.values()].map((r) => [
      sim,
      r.reading,
      r.node,
      r.data,
      String(r.lo),
      String(r.hi),
      r.seen,
      r.loId,
      r.hiId,
    ]),
    'ON CONFLICT(sim,reading,node) DO UPDATE SET minimum=' +
      extreme('minimum', '<') +
      ',maximum=' +
      extreme('maximum', '>') +
      ',min_result=' +
      extreme('minimum', '<=', 'min_result') +
      ',max_result=' +
      extreme('maximum', '>=', 'max_result') +
      ',seen=sim_ranges.seen+excluded.seen',
  );
  return stored.length;
}
export async function publish(
  db: Store,
  l: Lease,
  b: Batch | Error,
  issues: string[],
  readyLimit = 16,
) {
  await db.atomic(async (q) => {
    if (db.dialect === 'pg')
      await q.rows('SELECT id FROM simulations WHERE id=$1 FOR UPDATE', [l.sim]);
    const [w] = await q.rows(
      'SELECT token FROM sim_work WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=$2)',
      [l.id, l.run],
    );
    if (w?.token !== l.token) return;
    if (b instanceof Error) {
      await q.rows("UPDATE simulations SET status='failed',error=$2 WHERE id=$1", [
        l.sim,
        b.message,
      ]);
      await q.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE sim=$1', [l.sim]);
      return;
    }
    const added = await saveResults(q, l.sim, b.results, !!l.groupedOrigins);
    if (added && l.parameters.principal !== undefined) {
      await registerLeads(q, l.run, l.sim, b.results);
      await followConversions(q, db.dialect, l.run, l.sim, b.results);
    }
    await q.rows('DELETE FROM sim_work WHERE id=$1', [l.id]);
    let tasks = b.tasks;
    if (
      tasks.length > 1 &&
      (
        await q.rows('SELECT 1 FROM sim_work WHERE sim=$1 AND token IS NULL LIMIT 1 OFFSET $2', [
          l.sim,
          readyLimit - 1,
        ])
      ).length
    )
      tasks = [{ reading: l.task.reading, stack: tasks.flatMap((t) => t.stack) }];
    for (const t of tasks)
      await q.rows('INSERT INTO sim_work(id,sim,payload,wake) VALUES($1,$2,$3,$4)', [
        randomUUID(),
        l.sim,
        JSON.stringify(t),
        Date.now(),
      ]);
    await q.rows(
      "UPDATE simulations SET issues=$2,explored=explored+$3,found=found+$4,status=CASE WHEN EXISTS(SELECT 1 FROM sim_work WHERE sim=$1) THEN 'running' ELSE 'complete' END WHERE id=$1",
      [l.sim, JSON.stringify(issues), b.examined, added],
    );
    if (l.automatic) {
      // A dense fan can have exponentially many allocations. Preserve the checkpoint for explicit continuation.
      const paused = await q.rows(
        "UPDATE simulations SET status='paused',error=$3 WHERE id=$1 AND status='running' AND explored>=$2 AND explored-$4<$2 RETURNING id",
        [
          l.sim,
          6000,
          'Budget du calcul automatique atteint. Les hypothèses restent consultables.',
          b.examined,
        ],
      );
      if (paused.length)
        await q.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE sim=$1', [l.sim]);
    }
  });
}
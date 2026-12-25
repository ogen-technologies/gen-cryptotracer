import { hasPending } from './job-scope.ts';
import { collectionAtlas } from './atlas-storage.ts';
import { atlasId } from '../../packages/core/projects.ts';
import { evidenceFields } from './project-storage.ts';
import { replayPauseReason } from '../../packages/core/supervision.ts';
import {
  rebuildManualFrontier,
  grantExpansion,
  settleManual,
  rememberSeed,
  switchMode,
  validateDepth,
} from './exploration.ts';
import { ensureAvailable } from './storage/usage.ts';
import { normalizeStops } from '../../packages/core/input.ts';
import { checkActiveLeases } from './job-leases.ts';
import { freezePending } from './simulation/archive.ts';
import { randomUUID } from 'node:crypto';
import { caseNameLimit, options, type Options, type Vertex, type Relation } from '../../packages/core/model.ts';
import type { Conn, Store } from './db.ts';
import { getRun } from './case-store.ts';
export { getRun, listRuns, pathTo, graph } from './case-store.ts';
export { asNode } from './map.ts';
export async function insertNode(
  q: Conn,
  id: string,
  n: Vertex,
  depth: number,
  parent: string | null = null,
  via: string | null = null,
) {
  const atlas = await collectionAtlas(q, id);
  if (atlas) await writeNode(q, atlas, n, depth, parent, via);
  return writeNode(q, id, n, depth, parent, via,atlas);
}
async function writeNode(q: Conn, id: string, n: Vertex, depth: number, parent: string | null, via: string | null, atlas?: string) {
  const inserted = await q.rows(
    'INSERT INTO nodes(run,id,chain,value,type,label,depth,parent,via,project) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,(SELECT project FROM runs WHERE id=$1)) ON CONFLICT(run,id) DO NOTHING RETURNING id,EXISTS(SELECT 1 FROM branch_pending_choices WHERE run=$1 AND node=$2) AS restore,EXISTS(SELECT 1 FROM node_tags WHERE run=$1 AND node=$2) AS tagged',
    [id, n.id, n.chain, n.value, n.type, n.label || null, depth, parent, via],
  );
  if (inserted.length) {
    if(atlas) await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1',[atlas]);
    let restoredMark = false;
    if (inserted[0].restore) {
      const [choice] = await q.rows('DELETE FROM branch_pending_choices WHERE run=$1 AND node=$2 RETURNING color,minutes,neighbors', [id,n.id]);
      if (choice?.color) {
        await q.rows('INSERT INTO highlights(run,node,color) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [id,n.id,choice.color]);
        restoredMark = true;
      }
      if (choice?.minutes)
        await q.rows('INSERT INTO branch_updates(run,node,minutes,neighbors,due) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [id,n.id,choice.minutes,choice.neighbors,Date.now() + choice.minutes * 60_000]);
    }
    await q.rows(
      'UPDATE runs SET node_count=node_count+1,graph_revision=graph_revision+1,structure_revision=structure_revision+1,marks_revision=marks_revision+$2 WHERE id=$1',
      [id, Number(restoredMark || !!inserted[0].tagged)],
    );
    return true;
  }
  const promoted =
    n.type === 'contract' &&
    (
      await q.rows(
        "UPDATE nodes SET type='contract' WHERE run=$1 AND id=$2 AND type='address' RETURNING id",
        [id, n.id],
      )
    ).length > 0;
  const shorter = await q.rows(
    'UPDATE nodes SET depth=$3,parent=$4,via=$5 WHERE run=$1 AND id=$2 AND (depth>$3 OR (depth=$3 AND depth>0 AND parent IS NULL AND CAST($4 AS TEXT) IS NOT NULL AND id<>$4)) RETURNING id',
    [id, n.id, depth, parent, via],
  );
  if (promoted || shorter.length)
    await q.rows(
      'UPDATE runs SET graph_revision=graph_revision+1,structure_revision=structure_revision+1,marks_revision=marks_revision+CASE WHEN EXISTS (SELECT 1 FROM highlights WHERE run=$1 AND node=$2) THEN 1 ELSE 0 END WHERE id=$1',
      [id, n.id],
    );
  return !!shorter.length;
}
export async function insertEvent(q: Conn, run: string, e: Relation, project?: string | null) {
  const atlas = project === null ? undefined : await collectionAtlas(q, run);
  if (atlas) {
    await writeEvent(q, atlas, e, project);
    const added = await q.rows('INSERT INTO event_discoveries(run,atlas,id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',[run,atlas,e.id]);
    if (added.length) {
      await q.rows('UPDATE runs SET event_count=event_count+1,graph_revision=graph_revision+1 WHERE id=$1',[run]);
      await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1',[atlas]);
    }
    return !!added.length;
  }
  return writeEvent(q, run, e, project);
}
async function writeEvent(q: Conn, run: string, e: Relation, project?: string | null) {
  if ((await q.rows('SELECT 1 FROM events WHERE run=$1 AND id=$2', [run, e.id])).length)
    return false;
  const doc = await evidenceFields(q, run, e, project);
  const res = await q.rows(
    'INSERT INTO events(run,id,a,b,kind,asset,amount,ts,height,tx,position,payload,fact) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT(run,id) DO NOTHING RETURNING id',
    [
      run,
      e.id,
      e.from.id,
      e.to.id,
      e.kind,
      e.asset?.id ?? null,
      e.amount ?? null,
      e.proof.time,
      e.proof.height,
      e.proof.tx,
      e.proof.position,
      doc.payload,
      doc.fact,
    ],
  );
  if (res.length) {
    const newParticipant = (endpoint: '$2' | '$3') => `NOT EXISTS (
      SELECT 1 FROM events e WHERE e.run=$1 AND e.tx=$6 AND e.id<>$7 AND e.a LIKE $8
        AND (e.a=${endpoint} OR e.b=${endpoint}))`;
    await q.rows(
      `UPDATE runs SET event_count=event_count+1,graph_revision=graph_revision+1,
       structure_revision=structure_revision+CASE
         WHEN NOT EXISTS (SELECT 1 FROM events WHERE run=$1 AND a=$2 AND b=$3 AND kind=$4 LIMIT 1 OFFSET 1) THEN 1
         WHEN EXISTS (SELECT 1 FROM exploration_seeds WHERE run=$1 AND node=$5)
              AND (${newParticipant('$2')} OR ${newParticipant('$3')}) THEN 1
         ELSE 0 END WHERE id=$1`,
      [
        run,
        e.from.id,
        e.to.id,
        e.kind,
        e.proof.chain === 'btc' ? null : e.proof.chain + ':tx:' + e.proof.tx,
        e.proof.tx,
        e.id,
        e.proof.chain + ':%',
      ],
    );
  } else if (doc.fact)
    await q.rows('DELETE FROM project_documents WHERE id=$1 AND refs=0', [doc.fact]);
  return !!res.length;
}
export async function queue(
  q: Conn,
  run: string,
  node: string,
  task: string,
  depth: number,
  cursor: Record<string, unknown> = {},
  key = task + '/' + node,
  priorityRoot: string | null = null,
) {
  await q.rows(
    "INSERT INTO jobs(run,id,node,task,cursor,initial,depth,turn,priority_root) VALUES($1,$2,$3,$4,$5,$5,$6,$7,$8) ON CONFLICT(run,id) DO UPDATE SET node=excluded.node,depth=excluded.depth,initial=excluded.initial,cursor=excluded.cursor,state='ready',wake=0,token=NULL,turn=excluded.turn,priority_root=COALESCE(jobs.priority_root,excluded.priority_root) WHERE jobs.depth>excluded.depth",
    [run, key, node, task, JSON.stringify(cursor), depth, Date.now(), priorityRoot],
  );
}
// Reattaching an existing point preserves the collection window and evidence.
// In particular, “add only” must never start a former automatic queue.
async function reactivatePrimary(q: Conn, id: string, mode: Options['explorationMode'], depth: number) {
  await ensureAvailable(q, id);
  const old = (await getRun(q, id, false))!;
  await q.rows('UPDATE primary_nodes SET enabled=1 WHERE run=$1', [id]);
  if (mode && mode !== old.options.explorationMode) await switchMode(q, old, mode);
  const current = (await getRun(q, id, false))!;
  const manual = current.options.explorationMode === 'manual';
  if (manual && !depth) {
    await setStatus(q, id, 'waiting');
    return;
  }
  await q.rows(
    "UPDATE runs SET status='running',reason='',active_since=$2,revision=revision+1 WHERE id=$1",
    [id, Date.now()],
  );
  if (manual) {
    await grantExpansion(q, { ...current, status: 'running' }, current.root.id, depth);
    return;
  }
  if (await hasPending(q, id, false)) return;
  const root = current.root;
  await q.rows(
    `UPDATE jobs SET state='ready',wake=0,cursor=initial,reason='',attempt=0
     WHERE run=$1 AND node=$2 AND task IN ('history','transaction')`, [id, root.id],
  );
  await queue(q, id, root.id, root.type === 'transaction' ? 'transaction' : 'history', 0);
}

export async function createRun(
  db: Store,
  root: Vertex,
  settings: Partial<Options> = {},
  name?: string,
  example = false,
  depth = 1,
  project?: string,
) {
  validateDepth(depth, true);
  let id = randomUUID() as string;
  const
    now = Date.now(),
    opts = options(settings);
  opts.stops = normalizeStops(opts.stops);
  await db.atomic(async (q) => {
    const durable = project && (await q.rows("SELECT id FROM runs WHERE id=$1 AND role='atlas'"+(db.dialect==='pg'?' FOR UPDATE':''),[atlasId(project)])).length > 0;
    if (durable) {
      const [prior] = await q.rows('SELECT run,enabled FROM primary_nodes WHERE project=$1 AND node=$2',[project,root.id]);
      if (prior) {
        id = prior.run;
        if (!prior.enabled) {
          await reactivatePrimary(q, id, settings.explorationMode, depth);
          await q.rows('UPDATE projects SET membership_revision=membership_revision+1 WHERE id=$1', [project]);
        }
        return;
      }
    }
    await q.rows(
      'INSERT INTO runs(id,name,root,settings,status,created,active_since,example,project,role) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8,$9)',
      [
        id,
        name?.trim().slice(0, caseNameLimit) ||
          (project ? root.value.slice(0, 16) : 'Enquête ' + root.value.slice(0, 10)),
        JSON.stringify(root),
        JSON.stringify(opts),
        'running',
        now,
        example ? 1 : 0,
        project ?? null, durable ? 'primary' : 'legacy',
      ],
    );
    if (durable) await ensureAvailable(q, id);
    if (durable) await q.rows('INSERT INTO primary_nodes(project,node,run) VALUES($1,$2,$3)',[project,root.id,id]);
    await insertNode(q, id, root, 0);
    await rememberSeed(q, id, root, opts.explorationMode !== 'manual' || depth > 0);
    if (!example && opts.explorationMode === 'manual') {
      if (depth) await grantExpansion(q, (await getRun(q, id, false))!, root.id, depth);
      else await setStatus(q, id, 'waiting');
    } else if (!example)
      await queue(q, id, root.id, root.type === 'transaction' ? 'transaction' : 'history', 0);
  });
  return id;
}
/** Start a fresh collection window on an existing primary while keeping its evidence and discovery paths. */
export async function restartPrimary(db:Store,id:string,settings:Partial<Options>,name?:string) {
  await db.atomic(async q=>{
    const [row]=await q.rows("SELECT r.id FROM runs r JOIN primary_nodes p ON p.run=r.id AND p.enabled=1 WHERE r.id=$1"+
      (db.dialect==='pg'?' FOR UPDATE OF r':''),[id]);
    const old=row && await getRun(q,id,false);
    if(!old) throw Object.assign(Error('Nœud principal absent du projet.'),{statusCode:409});
    const updated=options({...old.options,...settings});
    updated.stops=normalizeStops(updated.stops);
    await ensureAvailable(q,id);
    await pauseRun(q,id);
    for(const table of ['pending_gap_checks','gaps','jobs','exploration_frontier','exploration_checks','exploration_ranks','exploration_assets','exploration_watch','exploration_signatures','branch_coverage'])
      await q.rows('DELETE FROM '+table+' WHERE run=$1',[id]);
    const now=Date.now();
    await q.rows(`UPDATE runs SET settings=$2,name=$3,status='running',reason='',anchors='{}',anchor_at=$4,active_since=$4,used_ms=0,
      revision=revision+1,evidence_epoch=evidence_epoch+1 WHERE id=$1`,[id,JSON.stringify(updated),name?.trim().slice(0,caseNameLimit)||old.name,now]);
    const current=(await getRun(q,id,false))!;
    if(updated.explorationMode==='manual') {
      const requests=await q.rows('SELECT node,depth FROM exploration_requests WHERE run=$1 ORDER BY node',[id]);
      if(!requests.length) await grantExpansion(q,current,current.root.id,1);
      else for(const request of requests) await grantExpansion(q,current,request.node,request.depth);
    } else {
      const seeds=await q.rows('SELECT vertex FROM exploration_seeds WHERE run=$1',[id]);
      for(const seed of seeds) {
        const node:Vertex=JSON.parse(seed.vertex);
        await queue(q,id,node.id,node.type==='transaction'?'transaction':'history',0);
      }
    }
  });
  checkActiveLeases(db);
  return id;
}
export async function setStatus(q: Conn, id: string, status: string, reason = '', preserveRetry = false) {
  const clearRetry = preserveRetry ? '' : 'retry_node=NULL,retry_job=NULL,';
  await q.rows(
    `UPDATE runs SET status=$2,reason=$3,last_activity=$4,${clearRetry}
     used_ms=used_ms+CASE WHEN active_since IS NULL THEN 0 ELSE $4-active_since END,
     active_since=NULL,revision=revision+1 WHERE id=$1 AND status<>'deleting'`,
    [id, status, reason, Date.now()],
  );
}
export async function pauseRun(q: Conn, id: string, forReplay = false) {
  await setStatus(q, id, 'paused', forReplay ? replayPauseReason : '', forReplay);
  if (!forReplay) await q.rows('DELETE FROM replay_holds WHERE run=$1', [id]);
  await q.rows("UPDATE jobs SET state='ready',token=NULL,wake=0 WHERE run=$1 AND state='leased'", [
    id,
  ]);
}
export async function pauseRunning(db: Store) {
  const count = await db.atomic(async (q) => {
    const active = await q.rows(
      "SELECT id FROM runs WHERE (status='running' OR (status='paused' AND reason=$1)) AND example=0 ORDER BY id" +
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''), [replayPauseReason],
    );
    for (const { id } of active) await pauseRun(q, id);
    return active.length;
  });
  checkActiveLeases(db);
  return count;
}
export async function control(
  db: Store,
  id: string,
  action: 'pause' | 'resume' | 'recheck' | 'limits',
  changes?: Partial<Options>,
) {
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [id]);
    const r = await getRun(q, id, false);
    if (!r || r.example) throw Error('Enquête indisponible.');
    if(r.role==='primary' && !(await q.rows('SELECT 1 FROM primary_nodes WHERE run=$1 AND enabled=1',[id])).length)
      throw Object.assign(Error('Le statut principal a été retiré.'),{statusCode:409});
    if (
      changes &&
      (typeof changes !== 'object' ||
        Array.isArray(changes) ||
        Object.keys(changes).some(
          (k) => !['maxDepth', 'maxNodes', 'maxEvents', 'maxSeconds', 'stops'].includes(k),
        ))
    )
      throw Error('Modifier le périmètre demande une nouvelle enquête.');
    const updated = options({ ...r.options, ...changes });
    updated.stops = normalizeStops(updated.stops);
    const boundaryChanged =
      updated.maxDepth !== r.options.maxDepth ||
      JSON.stringify(updated.stops) !== JSON.stringify(r.options.stops);
    if (action === 'limits') {
      if (JSON.stringify(r.options) === JSON.stringify(updated)) return;
      await q.rows('UPDATE runs SET settings=$2,revision=revision+1 WHERE id=$1', [
        id,
        JSON.stringify(updated),
      ]);
      // Reclaim with the new limits from the last committed cursor.
      if (r.status === 'running') {
        await q.rows(
          "UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run=$1 AND state='leased'",
          [id],
        );
        if (updated.maxSeconds !== null) {
          const [clock] = await q.rows('SELECT used_ms,active_since FROM runs WHERE id=$1', [id]);
          const elapsed =
            clock.used_ms + (clock.active_since == null ? 0 : Date.now() - clock.active_since);
          if (elapsed >= updated.maxSeconds * 1000)
            await setStatus(q, id, 'limited', 'Durée maximale atteinte.');
        }
      }
      if (boundaryChanged) {
        await q.rows("UPDATE jobs SET state='ready',wake=0 WHERE run=$1 AND state='limited'", [id]);
        if (updated.explorationMode === 'manual') {
          await rebuildManualFrontier(q, { ...r, options: updated });
          await settleManual(q, id);
        }
      }
      return;
    }
    if (action === 'pause') {
      if (r.status === 'running' || r.status === 'waiting' || r.reason === replayPauseReason) await pauseRun(q, id);
      return;
    }
    if (r.status === 'paused' && r.reason === replayPauseReason)
      throw Object.assign(Error('Quittez la relecture avant de reprendre l’exploration.'), { statusCode: 409 });
    await ensureAvailable(q, id);
    if (r.status === 'running') return;
    await freezePending(q, id, action === 'recheck');
    if (action === 'recheck') {
      if (r.status !== 'complete' || r.events)
        throw Error('La revérification concerne les dossiers clos sans relation.');
      await q.rows("DELETE FROM jobs WHERE run=$1 AND task IN ('verify','account')", [id]);
      await q.rows(
        "UPDATE jobs SET state='ready',cursor=initial,reason='',wake=0,token=NULL,attempt=0 WHERE run=$1",
        [id],
      );
      await queue(q, id, r.root.id, r.root.type === 'transaction' ? 'transaction' : 'history', 0);
    } else if (r.status === 'complete') return;
    await q.rows(
      "UPDATE runs SET status='running',reason='',retry_node=NULL,retry_job=NULL,last_activity=$3,settings=$2,active_since=$3,revision=revision+1 WHERE id=$1",
      [id, JSON.stringify(updated), Date.now()],
    );
    // Pages that reported missing channels must be revisited after source changes.
    await q.rows(
      "UPDATE jobs SET state='ready',cursor=initial,reason='',wake=0,token=NULL,attempt=0 WHERE run=$1 AND task='index' AND node IN (SELECT node FROM jobs WHERE run=$1 AND task='account' AND state='gap')",
      [id],
    );
    await q.rows(
      "DELETE FROM gaps WHERE run=$1 AND job IN (SELECT id FROM jobs WHERE run=$1 AND task='account' AND state='gap')",
      [id],
    );
    await q.rows("DELETE FROM jobs WHERE run=$1 AND task='account' AND state='gap'", [id]);
    // Retry only affected jobs. A join on the job key avoids two large IN
    // subplans over the whole frontier when a point has many missing proofs.
    await q.rows(
      `UPDATE jobs SET state='ready',cursor=CASE WHEN state='gap' THEN initial ELSE cursor END,
       wake=0,token=NULL,attempt=0 WHERE run=$1 AND state IN ('gap','limited','leased')`, [id],
    );
    await q.rows(
      `UPDATE jobs AS j SET state='ready',cursor=j.initial,wake=0,token=NULL,attempt=0
       FROM (SELECT DISTINCT job FROM gaps WHERE run=$1) g
       WHERE j.run=$1 AND j.id=g.job AND
       (j.state<>'ready' OR j.cursor<>j.initial OR j.wake<>0 OR j.token IS NOT NULL OR j.attempt<>0)`, [id],
    );
    if (updated.explorationMode === 'manual') {
      if (boundaryChanged) await rebuildManualFrontier(q, { ...r, options: updated });
      await settleManual(q, id);
    }
  });
  if (action === 'pause' || action === 'limits') checkActiveLeases(db);
}

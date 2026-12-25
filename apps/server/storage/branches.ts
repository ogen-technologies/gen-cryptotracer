import { hasPending } from '../job-scope.ts';
import { evidenceFields, storeReceipt } from '../project-storage.ts';
import { defaultBookmarkColor, isBookmarkColor } from '../../../packages/core/bookmarks.ts';
import { queueRefreshHeads } from '../branch-updates.ts';
import { settle } from '../engine.ts';
import { getRun } from '../case-store.ts';
import { setStatus } from '../store.ts';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { receivedTransaction, jsonText, type Conn, type Store, type Row } from '../sql.ts';
import { admitted } from './exclusions.ts';
import type { Relation } from '../../../packages/core/model.ts';
import { tables } from '../archives/tables.ts';
import { freezePending } from '../simulation/archive.ts';
import { checkActiveLeases } from '../job-leases.ts';
import { storageError } from './usage.ts';

function add(map: Map<string, Set<string>>, a: string, b: string) {
  let group = map.get(a);
  if (!group) map.set(a, (group = new Set()));
  group.add(b);
}
export function branchClosure(selected: string[], anchors: Set<string>, edges: [string, string][]) {
  const outgoing = new Map<string, Set<string>>(),
    incoming = new Map<string, Set<string>>();
  for (const [a, b] of edges) {
    add(outgoing, a, b);
    add(incoming, b, a);
  }
  const down = new Set(selected),
    boundary = new Set<string>();
  for (const id of down)
    for (const next of outgoing.get(id) ?? []) {
      if (anchors.has(next)) boundary.add(next);
      else down.add(next);
    }
  const up = new Set<string>();
  for (const id of down)
    for (const prev of incoming.get(id) ?? []) if (!down.has(prev)) up.add(prev);
  for (const id of up)
    if (!anchors.has(id))
      for (const prev of incoming.get(id) ?? []) if (!down.has(prev)) up.add(prev);
  // Keep the entire upstream component when any member has a surviving side connection or anchor.
  const keep = new Set<string>();
  for (const id of up) {
    if (anchors.has(id)) {
      keep.add(id);
      boundary.add(id);
    }
    for (const n of outgoing.get(id) ?? []) if (!down.has(n) && !up.has(n)) keep.add(id);
  }
  for (const id of keep)
    for (const n of [...(outgoing.get(id) ?? []), ...(incoming.get(id) ?? [])])
      if (up.has(n)) keep.add(n);
  return {
    nodes: [...down, ...[...up].filter((n) => !keep.has(n))].sort(),
    protected: [...boundary].sort(),
    down: down.size,
  };
}
export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function proofKeys(dialect: Store['dialect']) {
  const accountChain = dialect === 'pg' ? "split_part(a,':',1)" : "substr(a,1,instr(a,':')-1)";
  const origin =
    "(CASE WHEN kind='bridge' THEN " +
    jsonText(dialect, 'payload', 'proof', 'chain') +
    ' ELSE ' +
    accountChain +
    " END||':tx:'||tx)";
  const remote = "(CASE WHEN kind='bridge' THEN " + receivedTransaction(dialect) + ' END)';
  return { origin, remote };
}
export async function branchImpact(
  q: Conn,
  run: string,
  selection: unknown,
  dialect: Store['dialect'],
) {
  if (
    !Array.isArray(selection) ||
    !selection.length ||
    selection.length > 10000 ||
    !selection.every((n) => typeof n === 'string' && n.length <= 500)
  )
    throw storageError('Sélection de nœuds invalide.', 400);
  const [r] = await q.rows('SELECT root,example,project,role FROM runs WHERE id=$1', [run]);
  if (!r || r.example) throw storageError('Dossier indisponible.', 409);
  const root = JSON.parse(r.root).id,
    chosen = [...new Set<string>(selection)].sort();
  if (chosen.includes(root)) throw storageError('La racine principale est protégée.', 409);
  const nodes = await q.rows('SELECT id,type FROM nodes WHERE run=$1', [run]);
  const ids = new Set(nodes.map((n) => n.id));
  if (chosen.some((n) => !ids.has(n))) throw storageError('La sélection a changé.', 409);
  const anchors = new Set([
    root,
    ...(await q.rows('SELECT node FROM exploration_seeds WHERE run=$1', [run])).map((r) => r.node),
  ]);
  if (r.role==='atlas') {
    const protectedNodes=await q.rows('SELECT node FROM primary_nodes WHERE project=$1 AND (enabled=1 OR EXISTS(SELECT 1 FROM folder_nodes f WHERE f.project=primary_nodes.project AND f.node=primary_nodes.node))',[r.project]);
    for (const p of protectedNodes) anchors.add(p.node);
    if(chosen.some(n=>anchors.has(n))) throw storageError('Un nœud principal actif ou référencé est protégé.',409);
  }
  for (const id of chosen) anchors.delete(id);
  const txs = new Set(nodes.filter((n) => n.type === 'transaction').map((n) => n.id));
  const { origin, remote } = proofKeys(dialect);
  // Collapse repeated payments before bringing topology into the API process.
  const pairs = await q.rows('SELECT DISTINCT a,b FROM events WHERE run=$1', [run]);
  const edges: [string, string][] = pairs.map((e) => [e.a, e.b]);
  if (txs.size) {
    const transfers = await q.rows(
      'SELECT DISTINCT a,b,' +
        origin +
        ' AS tx,' +
        remote +
        ' AS peer FROM events WHERE run=$1 AND (' +
        origin +
        " IN (SELECT id FROM nodes WHERE run=$1 AND type='transaction') OR " +
        remote +
        " IN (SELECT id FROM nodes WHERE run=$1 AND type='transaction'))",
      [run],
    );
    for (const e of transfers)
      for (const tx of [e.tx, e.peer])
        if (txs.has(tx) && e.a !== tx && e.b !== tx) edges.push([e.a, tx], [tx, e.b]);
  }
  const closure = branchClosure(chosen, anchors, edges),
    blocked = new Set(closure.nodes);
  const touched = new Set<string>(),
    retained = new Set<string>(),
    hash = createHash('sha256');
  let cursor = '',
    events = 0;
  for (;;) {
    const page = await q.rows(
      'SELECT id,a,b,' +
        origin +
        ' AS origin,' +
        remote +
        ' AS remote FROM events WHERE run=$1 AND id>$2 ORDER BY id LIMIT 2000',
      [run, cursor],
    );
    for (const e of page) {
      const removed = [e.a, e.b, e.origin, e.remote].some((x) => blocked.has(x));
      const group = removed ? touched : retained;
      group.add(e.origin);
      if (e.remote) group.add(e.remote);
      if (removed) {
        hash.update(JSON.stringify([e.id, e.a, e.b, e.origin, e.remote]));
        events++;
      }
    }
    if (page.length < 2000) break;
    cursor = page.at(-1)!.id;
    if (dialect === 'sqlite') await yieldToLoop();
  }
  const notes = (
    await q.rows('SELECT node,body FROM notes WHERE run=$1 ORDER BY node', [run])
  ).filter((r) => blocked.has(r.node));
  let tags = 0;
  for (let i = 0; i < closure.nodes.length; i += 512) {
    const ids = closure.nodes.slice(i, i + 512);
    const bind = ids.map((_, j) => '$' + (j + 2)).join(',');
    const rows = await q.rows(`SELECT node,title,foreground,background FROM node_tags
      WHERE run=$1 AND node IN (${bind}) ORDER BY node`, [run, ...ids]);
    tags += rows.length;
    for (const tag of rows) hash.update(JSON.stringify([tag.node,tag.title,tag.foreground,tag.background]));
  }
  const receipts = await q.rows('SELECT chain,tx FROM receipts WHERE run=$1', [run]);
  const shared = receipts.filter((r) => {
    const key = r.chain + ':tx:' + r.tx;
    return touched.has(key) && retained.has(key);
  }).length;
  const versions = r.role==='atlas'
    ? await q.rows('SELECT v.id FROM folders f JOIN sim_versions v ON v.run=f.id WHERE f.project=$1 ORDER BY v.id',[r.project])
    : await q.rows('SELECT id FROM sim_versions WHERE run=$1 ORDER BY id', [run]);
  return {
    ...closure,
    selection: chosen,
    events,
    notes: notes.length,
    tags,
    shared,
    versions: versions.length,
    digest: fingerprint([closure, hash.digest('hex'), notes, shared, versions]),
  };
}
const branchTables = [
  'nodes',
  'exploration_seeds',
  'exploration_requests',
  'exploration_frontier',
  'branch_updates',
  'branch_coverage',
  'exploration_ranks',
  'exploration_checks',
  'exploration_signatures',
  'exploration_watch',
  'profile_snapshots',
  'profile_assets',
  'notes',
  'highlights',
  'node_tags',
  'events',
  'jobs',
  'gaps',
  'pending_gap_checks',
  'receipts',
  'sim_lookup_receipts',
];
const members = 'SELECT node FROM branch_nodes WHERE run=$1 AND batch=$2';
function predicate(name: string, dialect: Store['dialect']) {
  const node = (col: string) => col + ' IN (' + members + ')';
  if (name === 'nodes') return node('id');
  const { origin, remote } = proofKeys(dialect);
  const incident =
    'EXISTS(SELECT 1 FROM branch_nodes m WHERE m.run=$1 AND m.batch=$2 AND m.node IN (a,b,' +
    origin +
    ',' +
    remote +
    '))';
  if (name === 'events') return incident;
  if (name === 'receipts' || name === 'sim_lookup_receipts') {
    const own = '(' + name + ".chain||':tx:'||" + name + '.tx)';
    const refers =
      'e.run=$1 AND ((e.tx=' +
      name +
      '.tx AND ' +
      origin +
      '=' +
      own +
      ") OR (e.kind='bridge' AND " +
      receivedTransaction(dialect) +
      '=' +
      own +
      '))';
    const sole =
      node(own) + ' OR EXISTS(SELECT 1 FROM events e WHERE ' + refers + ' AND ' + incident + ')';
    // A cached receipt may precede any event on the map. Retain mixed receipts as shared evidence.
    const document = name==='receipts'
      ? '(SELECT rr.data FROM receipt_records rr WHERE rr.run=receipts.run AND rr.chain=receipts.chain AND rr.tx=receipts.tx)'
      : name+'.data';
    const source =
      dialect === 'pg'
        ? 'jsonb_array_elements(' + document + "::jsonb->'events') AS item(movement)"
        : 'json_each(' + document + ",'$.events') item";
    const field = (...keys: string[]) =>
      jsonText(dialect, dialect === 'pg' ? 'item.movement' : 'item.value', ...keys);
    const belongs =
      'EXISTS(SELECT 1 FROM branch_nodes m WHERE m.run=$1 AND m.batch=$2 AND m.node IN (' +
      [
        field('from', 'id'),
        field('to', 'id'),
        '(' + field('counterpart', 'chain') + "||':tx:'||" + field('counterpart', 'tx') + ')',
      ].join(',') +
      '))';
    return (
      '(' +
      sole +
      ' OR (EXISTS(SELECT 1 FROM ' +
      source +
      ') AND NOT EXISTS(SELECT 1 FROM ' +
      source +
      ' WHERE NOT ' +
      belongs +
      '))) AND NOT EXISTS(SELECT 1 FROM events e WHERE ' +
      refers +
      ' AND NOT ' +
      incident +
      ')'
    );
  }
  if (name === 'pending_gap_checks')
    return 'job IN (SELECT job FROM gaps WHERE run=$1 AND ' + node('node') + ')';
  if (name === 'exploration_watch') return '(' + node('node') + ' OR ' + node('origin') + ')';
  return node('node');
}
async function archiveRows(
  q: Conn,
  run: string,
  batch: string,
  name: string,
  hide: boolean,
  dialect: Store['dialect'],
) {
  const t = tables.find((t) => t.name === name)!;
  const filter = predicate(name, dialect);
  const key = '(' + t.keys.join(',') + ')';
  for (;;) {
    const rich = hide && ['receipts', 'events'].includes(name);
    const complete = new Map<string, string>();
    if (rich) {
      const field = name === 'events' ? 'payload' : 'data';
      const view = name === 'events' ? 'event_records' : 'receipt_records';
      const batchRows = await q.rows(
        'SELECT ' +
          t.keys.join(',') +
          ',' +
          field +
          ' FROM ' +
          view +
          ' ' +
          name +
          ' WHERE run=$1 AND (' +
          filter +
          ') ORDER BY ' +
          t.keys.join(',') +
          ' LIMIT 240',
        [run, batch],
      );
      for (const row of batchRows)
        complete.set(JSON.stringify(t.keys.map((k) => row[k])), row[field]);
    }
    const rows = await q.rows(
      'DELETE FROM ' +
        name +
        ' WHERE run=$1 AND ' +
        key +
        ' IN (SELECT ' +
        t.keys.join(',') +
        ' FROM ' +
        name +
        ' WHERE run=$1 AND (' +
        filter +
        ') ORDER BY ' +
        t.keys.join(',') +
        ' LIMIT 240) RETURNING ' +
        (hide ? t.columns.join(',') : '1'),
      [run, batch],
    );
    if (hide && rows.length) {
      const params: unknown[] = [run, batch, name];
      const values = rows.map((r) => {
        if (rich) {
          const value = complete.get(JSON.stringify(t.keys.map((k) => r[k])));
          if (value === undefined) throw Error('Preuve introuvable.');
          r[name === 'events' ? 'payload' : 'data'] = value;
        }
        delete r.run;
        if (name === 'jobs' && r.state === 'leased') {
          r.state = 'ready';
          r.token = null;
          r.wake = 0;
        }
        return (
          '($1,$2,$3,$' +
          params.push(JSON.stringify(t.keys.map((k) => r[k]))) +
          ',$' +
          params.push(JSON.stringify(r)) +
          ')'
        );
      });
      await q.rows(
        'INSERT INTO branch_saved(run,batch,kind,rowkey,payload) VALUES ' + values.join(','),
        params,
      );
    }
    if (rows.length < 240) return;
  }
}
function savedEndpoints(name: string, data: Row, masked: Set<string>) {
  const endpoints = [data.node, data.origin];
  if (name === 'events') {
    const e = JSON.parse(data.payload) as Relation;
    endpoints.push(
      e.from.id,
      e.to.id,
      e.proof.chain + ':tx:' + e.proof.tx,
      e.counterpart && e.counterpart.chain + ':tx:' + e.counterpart.tx,
    );
  }
  if (name === 'parent_link') endpoints.push(data.id, data.parent);
  if (name === 'nodes') endpoints.push(data.id);
  if (name === 'receipts' || name === 'sim_lookup_receipts') {
    endpoints.push(data.chain + ':tx:' + data.tx);
    const events: Relation[] = JSON.parse(data.data).events ?? [];
    if (events.length && !events.some((e) => admitted(e, masked)))
      for (const e of events)
        endpoints.push(
          e.from.id,
          e.to.id,
          e.counterpart && e.counterpart.chain + ':tx:' + e.counterpart.tx,
        );
  }
  return endpoints.filter((id): id is string => typeof id === 'string');
}
// Drop large queues and reversible copies in bounded, restartable transactions.
export async function branchCleanupPage(db: Store, limit = 400) {
  return db.atomic(async (q) => {
    const [job] = await q.rows(
      'SELECT run,batch,cursor FROM storage_branch_cleanup b WHERE NOT EXISTS(SELECT 1 FROM case_deletions d WHERE d.run=b.run) ORDER BY run,batch LIMIT 1' +
        (db.dialect === 'pg' ? ' FOR UPDATE SKIP LOCKED' : ''),
    );
    if (!job) return false;
    const args = [job.run, job.batch];
    if (db.dialect === 'pg')
      await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', args.slice(0, 1));
    const rows = await q.rows(
      'DELETE FROM jobs WHERE run=$1 AND id IN (SELECT id FROM jobs WHERE run=$1 AND node IN (' +
        members +
        ') LIMIT ' +
        limit +
        ') RETURNING 1',
      args,
    );
    if (rows.length === limit) return true;
    const saved = await q.rows(
      'DELETE FROM branch_saved WHERE run=$1 AND batch=$2 AND (kind,rowkey) IN (SELECT kind,rowkey FROM branch_saved WHERE run=$1 AND batch=$2 LIMIT ' +
        limit +
        ') RETURNING 1',
      args,
    );
    if (saved.length === limit) return true;
    // A prior exclusion can own an edge to a node that is being permanently deleted now.
    // Clean that copy before releasing the rediscovery marker, including after a restart.
    const cursor = JSON.parse(job.cursor) as string[];
    const after = cursor.length ? ' AND (batch,kind,rowkey)>($3,$4,$5)' : '';
    const page = await q.rows(
      'SELECT batch,kind,rowkey,payload FROM branch_saved WHERE run=$1 AND batch<>$2' +
        after +
        ' ORDER BY batch,kind,rowkey LIMIT ' +
        Math.min(limit, 100),
      [...args, ...cursor],
    );
    if (page.length) {
      const ids = new Set((await q.rows(members, args)).map((r) => String(r.node)));
      for (const row of page) {
        const data = JSON.parse(row.payload);
        if (savedEndpoints(row.kind, data, ids).some((n) => ids.has(n))) {
          await q.rows(
            'DELETE FROM branch_saved WHERE run=$1 AND batch=$2 AND kind=$3 AND rowkey=$4',
            [job.run, row.batch, row.kind, row.rowkey],
          );
        } else if (row.kind === 'nodes' && ids.has(data.parent)) {
          data.parent = null;
          data.via = null;
          await q.rows(
            'UPDATE branch_saved SET payload=$5 WHERE run=$1 AND batch=$2 AND kind=$3 AND rowkey=$4',
            [job.run, row.batch, row.kind, row.rowkey, JSON.stringify(data)],
          );
        }
      }
      const last = page.at(-1)!;
      await q.rows('UPDATE storage_branch_cleanup SET cursor=$3 WHERE run=$1 AND batch=$2', [
        ...args,
        JSON.stringify([last.batch, last.kind, last.rowkey]),
      ]);
    } else {
      await q.rows('DELETE FROM storage_branch_cleanup WHERE run=$1 AND batch=$2', args);
      const current = await getRun(q, job.run, false);
      if (current?.status === 'running') await settle(q, current);
    }
    return true;
  });
}
async function revision(q: Conn, run: string) {
  await q.rows(
    'UPDATE runs SET revision=revision+1,graph_revision=graph_revision+1,structure_revision=structure_revision+1,marks_revision=marks_revision+1,evidence_epoch=evidence_epoch+1,node_count=(SELECT COUNT(*) FROM nodes WHERE run=$1),event_count=(SELECT COUNT(*) FROM events WHERE run=$1) WHERE id=$1',
    [run],
  );
}
export async function applyBranch(
  db: Store,
  run: string,
  selection: unknown,
  digest: string,
  mode: string,
) {
  if (!['exclude', 'purge'].includes(mode)) throw storageError('Action invalide.', 400);
  const id = randomUUID();
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    const [owner]=await q.rows('SELECT role,project FROM runs WHERE id=$1',[run]);
    if(owner?.role==='primary' || (owner?.role==='atlas' && mode!=='purge')) throw storageError('Utilisez la purge du stockage du projet.',409);
    const impact = await branchImpact(q, run, selection, db.dialect);
    if (impact.digest !== digest)
      throw storageError('Le périmètre a changé. Vérifiez le nouvel aperçu.', 409);
    await freezePending(q, run);
    await q.rows(
      'INSERT INTO branch_actions(run,id,kind,selection,created) VALUES($1,$2,$3,$4,$5)',
      [run, id, mode, JSON.stringify(impact.selection), Date.now()],
    );
    for (let i = 0; i < impact.nodes.length; i += 200) {
      const page = impact.nodes.slice(i, i + 200);
      await q.rows(
        'INSERT INTO branch_nodes(run,batch,node) VALUES ' +
          page.map((_, j) => '($1,$2,$' + (j + 3) + ')').join(','),
        [run, id, ...page],
      );
    }
    // Children before parents. Receipts must see the original incident events.
    if (mode === 'purge') {
      await q.rows('INSERT INTO storage_branch_cleanup(run,batch) VALUES($1,$2)', [run, id]);
      await q.rows(
        "UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run=$1 AND state='leased' AND node IN (" +
          members +
          ')',
        [run, id],
      );
    } else {
      const children = await q.rows(
        'SELECT id,parent,via FROM nodes WHERE run=$1 AND parent IN (' +
          members +
          ') AND id NOT IN (' +
          members +
          ')',
        [run, id],
      );
      for (const row of children)
        await q.rows(
          "INSERT INTO branch_saved(run,batch,kind,rowkey,payload) VALUES($1,$2,'parent_link',$3,$4)",
          [run, id, row.id, JSON.stringify(row)],
        );
    }
    await q.rows(
      "UPDATE sim_enrichments SET state='paused',wake=0,token=NULL,message=$3 WHERE version IN (SELECT id FROM sim_versions WHERE run=$1) AND " +
        jsonText(db.dialect, 'node', 'id') +
        ' IN (' +
        members +
        ") AND state IN ('queued','running')",
      [run, id, 'Cette branche est exclue.'],
    );
    if(owner.role==='atlas') {
      // The immutable scenario tables own the exact event and receipt used in each retained calculation.
      const sources=await q.rows('SELECT run FROM primary_nodes WHERE project=$1 ORDER BY run',[owner.project]);
      const selected='SELECT node FROM branch_nodes WHERE run=$1 AND batch=$2';
      for(const source of sources) {
        for(const table of ['jobs','branch_updates','branch_coverage','exploration_requests','exploration_seeds','gaps']) {
          await q.rows('DELETE FROM '+table+' WHERE run=$3 AND node IN ('+selected+')',[run,id,source.run]);
        }
        await q.rows('UPDATE nodes SET parent=NULL,via=NULL WHERE run=$3 AND parent IN ('+selected+')',[run,id,source.run]);
        await q.rows('DELETE FROM nodes WHERE run=$3 AND id IN ('+selected+')',[run,id,source.run]);
      }
      await q.rows('DELETE FROM project_positions WHERE project=$3 AND node IN ('+selected+')',[run,id,owner.project]);
    }
    for (const name of [...branchTables].reverse()) {
      if (name === 'jobs' && mode === 'purge') continue;
      await archiveRows(q, run, id, name, mode === 'exclude', db.dialect);
    }
    await q.rows(
      'DELETE FROM profile_requests WHERE run=$1 AND node IN (SELECT node FROM branch_nodes WHERE run=$1 AND batch=$2)',
      [run, id],
    );
    await q.rows(
      'UPDATE jobs SET priority_root=NULL WHERE run=$1 AND priority_root IN (SELECT node FROM branch_nodes WHERE run=$1 AND batch=$2)',
      [run, id],
    );
    await q.rows(
      'UPDATE nodes SET parent=NULL,via=NULL WHERE run=$1 AND parent IN (SELECT node FROM branch_nodes WHERE run=$1 AND batch=$2)',
      [run, id],
    );
    await q.rows(
      'UPDATE runs SET retry_node=NULL,retry_job=NULL WHERE id=$1 AND retry_node IN (' +
        members +
        ')',
      [run, id],
    );
    if(owner.role==='atlas') await q.rows(`UPDATE runs SET node_count=(SELECT COUNT(*) FROM nodes n WHERE n.run=runs.id),
      event_count=(SELECT COUNT(*) FROM event_discoveries d WHERE d.run=runs.id),revision=revision+1,graph_revision=graph_revision+1,
      structure_revision=structure_revision+1 WHERE project=$1 AND role='primary'`,[owner.project]);
    else await queueRefreshHeads(q, run);
    await revision(q, run);
    if (mode === 'exclude') {
      const current = await getRun(q, run, false);
      if (current?.status === 'running') await settle(q, current);
    }
  });
  checkActiveLeases(db);
  return { id };
}
export async function editExclusion(db: Store, run: string, id: string, purge: boolean) {
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    const [action] = await q.rows('SELECT kind FROM branch_actions WHERE run=$1 AND id=$2', [
      run,
      id,
    ]);
    if (!action) throw storageError('Exclusion introuvable.', 404);
    if (purge) {
      await q.rows(
        'INSERT INTO storage_branch_cleanup(run,batch) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [run, id],
      );
      await q.rows("UPDATE branch_actions SET kind='purge' WHERE run=$1 AND id=$2", [run, id]);
    } else {
      if (
        (await q.rows('SELECT 1 FROM storage_branch_cleanup WHERE run=$1 AND batch=$2', [run, id]))
          .length
      )
        throw storageError('Suppression en cours.', 409);
      await freezePending(q, run);
      await q.rows('DELETE FROM branch_nodes WHERE run=$1 AND batch=$2', [run, id]);
      const owner = (await getRun(q, run, false))?.project;
      const masks = new Map(
        (
          await q.rows(
            'SELECT n.node,n.batch,b.kind FROM branch_nodes n JOIN branch_actions b ON b.run=n.run AND b.id=n.batch WHERE n.run=$1',
            [run],
          )
        ).map((r) => [r.node, r]),
      );
      const masked = new Set(masks.keys());
      for (const name of [...branchTables, 'parent_link']) {
        const t = tables.find((t) => t.name === name)!;
        for (;;) {
          const rows = await q.rows(
            'SELECT rowkey,payload FROM branch_saved WHERE run=$1 AND batch=$2 AND kind=$3 ORDER BY rowkey LIMIT 120',
            [run, id, name],
          );
          if (!rows.length) break;
          for (const row of rows) {
            const data = JSON.parse(row.payload);
            await q.rows(
              'DELETE FROM branch_saved WHERE run=$1 AND batch=$2 AND kind=$3 AND rowkey=$4',
              [run, id, name, row.rowkey],
            );
            const endpoints = savedEndpoints(name, data, masked);
            const other = endpoints.map((k) => masks.get(k)).filter((r): r is Row => !!r);
            if (other.length) {
              if (other.every((r) => r.kind === 'exclude'))
                await q.rows(
                  'INSERT INTO branch_saved(run,batch,kind,rowkey,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
                  [run, other[0].batch, name, row.rowkey, row.payload],
                );
              continue;
            }
            if (name === 'parent_link') {
              await q.rows(
                'UPDATE nodes SET parent=$3,via=$4 WHERE run=$1 AND id=$2 AND parent IS NULL AND EXISTS (SELECT 1 FROM nodes WHERE run=$1 AND id=$3)',
                [run, data.id, data.parent, data.via],
              );
              continue;
            }
            if (name === 'nodes' && masks.has(data.parent)) {
              data.parent = null;
              data.via = null;
            }
            if (name === 'highlights' && !isBookmarkColor(data.color)) data.color = defaultBookmarkColor;
            if (name === 'branch_updates') data.mode ??= 'incremental';
            const columns = t.columns.filter((c) => c !== 'map_order' || data[c] != null);
            if (owner && name === 'nodes') {
              columns.push('project');
              data.project = owner;
            }
            if (owner && name === 'events') {
              Object.assign(data, await evidenceFields(q, run, JSON.parse(data.payload), owner));
              columns.push('fact');
            }
            if (owner && name === 'receipts') {
              await storeReceipt(q, run, data.chain, data.tx, data.data, owner);
              continue;
            }
            await q.rows(
              'INSERT INTO ' +
                name +
                '(' +
                columns.join(',') +
                ') VALUES(' +
                columns.map((_, j) => '$' + (j + 1)).join(',') +
                ') ON CONFLICT DO NOTHING',
              columns.map((c) => (c === 'run' ? run : (data[c] ?? null))),
            );
          }
        }
      }
      await q.rows('DELETE FROM branch_actions WHERE run=$1 AND id=$2', [run, id]);
      await queueRefreshHeads(q, run);
      const current = await getRun(q, run, false);
      if (
        action.kind === 'exclude' &&
        current &&
        ['complete', 'waiting'].includes(current.status) &&
        await hasPending(q, run, current.options.explorationMode === 'manual')
      )
        await setStatus(
          q,
          run,
          'paused',
          'Branche réintégrée. Reprenez l’exploration pour continuer.',
        );
    }
    await revision(q, run);
  });
}

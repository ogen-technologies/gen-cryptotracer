import { jobStage } from '../job-scope.ts';
import { selectProject, evidenceFilter, selectedCoverage, type SelectedProject, type ExportScope } from './project-selection.ts';
import { createAtlas } from '../atlas-storage.ts';
import { publishScenarioReceipt } from '../simulation/project-evidence.ts';
import { createFolder } from '../project-folders.ts';
import { insertNode, insertEvent } from '../store.ts';
import { storeReceipt } from '../project-storage.ts';
import { atlasId } from '../../../packages/core/projects.ts';
import { annotationPredicate } from './selection.ts';
import { positionPages } from '../project-layout.ts';
import { validPosition, type NodePosition } from '../../../packages/core/project-layout.ts';
import { authorizedScope, getProject } from '../projects.ts';
import { eventIndex, eventCols, internEvidence } from '../project-storage.ts';
import { scenarioPredicate, selectedView } from './selection.ts';
import { projectConnection } from '../project-view.ts';
import { ProjectScope } from '../../../packages/core/projects.ts';
import { compactPairs } from '../atlas-facts.ts';
import { receiptScope } from '../receipt-coverage.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { setImmediate as giveTime } from 'node:timers/promises';
import { database } from '../db.ts';
import { getRun, selectedRuns } from '../case-store.ts';
import { freezePending } from '../simulation/archive.ts';
import type { Conn, Row, Store } from '../sql.ts';
import type { ArchiveKind, ArchiveManifest } from '../../../packages/core/archive.ts';
import { caseNameLimit, options } from '../../../packages/core/model.ts';
import { isNodeTag, tagSearchKey } from '../../../packages/core/node-tags.ts';

import { tables, type Table } from './tables.ts';
const err = (m: string) => Object.assign(Error(m), { statusCode: 400 });
function scope(t: Table) {
  if (t.owner === 'version') return 'version IN (SELECT id FROM sim_versions WHERE run=$1)';
  if (t.owner === 'sim')
    return 'sim IN (SELECT s.id FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run=$1)';
  if (t.name === 'jobs')
    return 'run=$1 AND EXISTS(SELECT 1 FROM nodes n WHERE n.run=jobs.run AND n.id=jobs.node)';
  if (t.name === 'branch_saved')
    return "run=$1 AND EXISTS(SELECT 1 FROM branch_actions b WHERE b.run=branch_saved.run AND b.id=branch_saved.batch AND b.kind='exclude')";
  return t.owner + '=$1';
}
async function* pages(
  q: Conn,
  t: Table,
  run: string,
  signal: AbortSignal,
  selection?: { ids: string[]; dialect: Store['dialect']; filterAnnotations: boolean; backup: boolean },
  documents = false,
  selectedProject?: SelectedProject,
  selectedDialect: Store['dialect'] = 'sqlite',
  manual = false,
) {
  const source =
    documents && t.name === 'nodes'
      ? '(SELECT n.run,n.id,n.chain,n.value,COALESCE(p.type,n.type) AS type,COALESCE(p.label,n.label) AS label,n.depth,n.parent,n.via,n.map_order FROM nodes n LEFT JOIN project_entities p ON p.project=n.project AND p.id=n.id) nodes'
      : documents && t.name === 'events'
        ? '(SELECT ' +
          eventCols
            .split(',')
            .map((col) => 'e.' + col)
            .join(',') +
          ',COALESCE(d.data,e.payload) AS payload FROM events e LEFT JOIN project_documents d ON d.id=e.fact) events'
        : documents && t.name === 'receipts'
          ? '(SELECT r.run,r.chain,r.tx,COALESCE(d.data,r.data) AS data FROM receipts r LEFT JOIN project_documents d ON d.id=r.fact) receipts'
          : t.name;
  // Materialize the visible state only for outbound copies. Older readers
  // have no dynamic frontier and must not resume unselected manual branches.
  const columns = documents && t.name === 'jobs'
    ? t.columns.map(c => c === 'state' ? jobStage(manual, 'jobs') + ' AS state' : c)
    : t.columns;
  let key: unknown[] = [];
  for (;;) {
    signal.throwIfAborted();
    const order = t.keys.join(','),
      after = key.length
        ? ' AND (' + order + ')>(' + key.map((_, i) => '$' + (i + 2)).join(',') + ')'
        : '';
    const ids = selection?.ids ?? [];
    const slots = ids.map((_, i) => '$' + (i + key.length + 2)).join(',');
    const guard = selection
      ? scenarioPredicate(
          t,
          selection.dialect,
          slots,
        ) + (selection.filterAnnotations ? annotationPredicate(t.name,slots,selection.backup) : '')
      : '';
    const args = [run, ...key, ...(guard ? ids : [])];
    const subset = selectedProject?.atlas===run ? evidenceFilter(selectedProject,t.name,args,selection?.dialect ?? selectedDialect) : '';
    const rows = await q.rows(
      'SELECT ' +
        columns.join(',') +
        ' FROM ' +
        source +
        ' WHERE ' +
        scope(t) +
        guard + subset +
        after +
        ' ORDER BY ' +
        order +
        ' LIMIT 256',
      args,
    );
    if (!rows.length) break;
    key = t.keys.map((k) => rows.at(-1)![k]);
    yield rows;
    await giveTime();
  }
}
function localConn(db: DatabaseSync): Conn {
  return {
    rows: async <T extends Row>(sql: string, args: unknown[] = []) => {
      const params: any[] = [];
      const query = sql.replace(/\$(\d+)/g, (_, n) => {
        params.push(args[Number(n) - 1]);
        return '?';
      });
      return db.prepare(query).all(...params) as T[];
    },
  };
}
export async function makeSnapshot(
  db: Store,
  id: string,
  file: string,
  kind: ArchiveKind,
  notes: boolean,
  view: unknown,
  signal: AbortSignal,
  progress: (phase: string, rows: number) => void,
  maxBytes?: number,
  selected?: string[],
  projectInput?: ExportScope,
): Promise<ArchiveManifest> {
  const initialized = await database('', file, true);
  await initialized.close();
  const out = new DatabaseSync(file);
  out.aggregate<bigint>('sum_units', {
    start: 0n,
    step: (s, n) => s + BigInt(String(n ?? 0)),
    result: (s) => s.toString(),
  });
  try {
    if (maxBytes) {
      const size = Number(out.prepare('PRAGMA page_size').get()!.page_size);
      out.exec('PRAGMA max_page_count=' + Math.max(1, Math.floor(maxBytes / size)));
    }
    out.exec(
      'PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA foreign_keys=ON; BEGIN; CREATE TABLE archive_info(manifest TEXT NOT NULL)',
    );
    let done = 0;
    const manifest = await (db.isolatedSnapshot ?? db.snapshot)(async (q) => {
      const run = await getRun(q, id);
      if (!run) throw err('Dossier introuvable.');
      const chosen = run.role === 'atlas' ? await selectProject(q,run.project!,projectInput ?? {}) : undefined;
      const scope = run.project && !chosen
        ? await authorizedScope(q, run.project, selected ?? [id])
        : undefined;
      const ids = chosen ? [id,...chosen.sources.map(p=>p.run),...chosen.folders.map(f=>f.id)] : scope?.ids ?? [id];
      const project = run.project ? await getProject(q,run.project) : undefined;
      const backup = kind === 'backup';
      const fullBackup = project && backup && ids.length === Number((await q.rows(
        "SELECT COUNT(*) AS n FROM runs WHERE project=$1 AND status<>'deleting'", [project.id],
      ))[0].n);
      if (project)
        out
          .prepare('INSERT INTO projects(id,name,created) VALUES(?,?,?)')
          .run(project.id, project.name, project.created);
      const points = ids.length === 1 && ids[0] === run.id ? [run] : await selectedRuns(q, ids);
      const manualPoints = new Set(points.filter(p => p.options.explorationMode === 'manual').map(p => p.id));
      const sourceStates = new Map(chosen?.sources.map(p => [p.run, p.enabled]));
      const folderIds = new Set(chosen?.folders.map(f => f.id));
      const m: ArchiveManifest = {
        format: 'gen-cryptotracer',
        version: chosen ? 3 : project ? 2 : 1,
        ...(project ? { project, points } : {}),
        ...(chosen ? {folders:chosen.folders,points:points.filter(p => sourceStates.get(p.id) === 1),
          retiredNodes:points.filter(p => sourceStates.get(p.id) === 0)} : {}),
        kind,
        snapshot: randomUUID(),
        run,
        created: Date.now(),
        notes: notes || (kind === 'backup' && !project),
        view,
        counts: {},
        missingReceipts: 0,
        sources: [],
      };
      for (const t of tables) {
        m.counts[t.name] = 0;
        if (
          (kind === 'transmission' &&
            (t.name.startsWith('branch_') || t.name === 'sim_lookup_receipts')) ||
          (['notes', 'highlights', 'node_tags'].includes(t.name) && !m.notes) ||
          ((['sim_work', 'pending_gap_checks'].includes(t.name) ||
            (t.name.startsWith('exploration_') && t.name !== 'exploration_seeds')) &&
            kind === 'transmission')
        )
          continue;
        const doc = !!project && (t.name === 'events' || t.name === 'receipts');
        const cols = doc
          ? [...t.columns, 'fact']
          : ['runs', 'nodes'].includes(t.name) && project
            ? [...t.columns, 'project',...(chosen && t.name==='runs'?['role']:[])]
            : t.columns;
        const insert = out.prepare(
          'INSERT INTO ' +
            t.name +
            '(' +
            cols.join(',') +
            ') VALUES(' +
            cols.map(() => '?').join(',') +
            ')',
        );
        for (const point of ids.filter(key=>!(chosen && !chosen.whole && key===id && t.name.startsWith('branch_'))))
          for await (const rows of pages(
            q,
            t.name === 'node_tags' && kind === 'transmission' && !project ? { ...t, name: 'node_tag_records' } : t,
            point,
            signal,
            project && !chosen ? { ids, dialect: db.dialect, filterAnnotations: !fullBackup, backup } : undefined,
            true,chosen,db.dialect,manualPoints.has(point),
          )) {
            for (const row of rows) {
              if (t.name === 'branch_pending_choices' && !m.notes) {
                if (!row.minutes) { m.counts[t.name]--; continue; }
                row.color = null;
              }
              if (
                t.name === 'branch_saved' &&
                !m.notes &&
                ['notes', 'highlights', 'node_tags'].includes(row.kind)
              ) {
                m.counts[t.name]--;
                continue;
              }
              if (t.name === 'jobs') {
                row.token = null;
                if (kind === 'transmission') {
                  row.priority_root = null;
                  row.cursor = '{}';
                  row.initial = '{}';
                }
              }
              if (t.name === 'sim_work') row.token = null;
              if (t.name === 'sim_enrichments') {
                row.token = null;
                row.wake = 0;
                if (kind === 'transmission') row.cursor = '{}';
              }
              if (chosen && !chosen.whole && t.name === 'sim_versions')
                row.coverage = selectedCoverage(row.coverage, sourceStates);
              if (chosen && t.name==='runs') row.role=point===id?'atlas':folderIds.has(point)?'folder':'primary';
              if (project && ['runs', 'nodes'].includes(t.name)) row.project = project.id;
              if (doc) {
                const field = t.name === 'events' ? 'payload' : 'data';
                row.fact = await internEvidence(localConn(out), project!.id, row[field]);
                row[field] = t.name === 'events' ? eventIndex(JSON.parse(row[field])) : '';
              }
              insert.run(...cols.map((k) => row[k] ?? null));
            }
            done += rows.length;
            m.counts[t.name] += rows.length;
            progress(t.name, done);
          }
      }
      if (chosen) {
        const insertSource=out.prepare('INSERT INTO primary_nodes(project,node,run,enabled) VALUES(?,?,?,?)');
        for(const p of chosen.sources) insertSource.run(chosen.project,p.node,p.run,p.enabled);
        for(const f of chosen.folders) {
          out.prepare('INSERT INTO folders(id,project,visible) VALUES(?,?,?)').run(f.id,chosen.project,Number(f.visible));
          for(const node of f.nodes) out.prepare('INSERT INTO folder_nodes(project,folder,node) VALUES(?,?,?)').run(chosen.project,f.id,node);
        }
        for(const [name,keys] of [['event_discoveries',['id']],['receipt_discoveries',['chain','tx']]] as const) {
          const t:Table={name,columns:['run','atlas',...keys],keys:[...keys],owner:'run'};
          const insert=out.prepare('INSERT INTO '+name+'('+t.columns+') VALUES('+t.columns.map(()=>'?')+')');
          m.counts[name]=0;
          for(const p of chosen.sources) for await(const batch of pages(q,t,p.run,signal)) {
            for(const row of batch) insert.run(...t.columns.map(c=>row[c]));
            m.counts[name]+=batch.length;
          }
        }
        if (!chosen.whole) {
          out.prepare('UPDATE nodes SET parent=NULL,via=NULL WHERE run=? AND parent IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nodes p WHERE p.run=nodes.run AND p.id=nodes.parent)').run(id);
          out.prepare('UPDATE nodes SET via=NULL WHERE run=? AND via IS NOT NULL AND NOT EXISTS(SELECT 1 FROM events e WHERE e.run=nodes.run AND e.id=nodes.via)').run(id);
        }
        const size=out.prepare('SELECT (SELECT COUNT(*) FROM nodes WHERE run=?) n,(SELECT COUNT(*) FROM events WHERE run=?) e').get(id,id)!;
        m.run={...m.run,nodes:Number(size.n),events:Number(size.e)};
        out.prepare('UPDATE runs SET node_count=?,event_count=? WHERE id=?').run(size.n,size.e,id);
      }
      if (project) {
        const insert=out.prepare('INSERT INTO project_positions(project,node,mode,x,y,z) VALUES(?,?,?,?,?,?)');
        m.counts.project_positions=0;
        const filter = chosen ? (args: unknown[]) => evidenceFilter(chosen, 'project_positions', args, db.dialect) : undefined;
        for await(const rows of positionPages(q, project.id, chosen ? undefined : ids, filter)) {
          signal.throwIfAborted();
          for(const row of rows) {
            insert.run(project.id,row.node,row.mode,row.x,row.y,row.z);
            m.counts.project_positions++;
          }
        }
      }
      return m;
    });
    signal.throwIfAborted();
    // Pending immutable versions and the live rows are from the very same read snapshot.
    const local = localConn(out);
    for (const point of manifest.version===3 ? [manifest.run] : manifest.points ?? [manifest.run]) {
      while (await compactPairs(local, 'sqlite', point.id, 512)) {
        signal.throwIfAborted();
        progress('Indexation de la carte', done);
        await giveTime();
      }
      await freezePending(local, point.id);
    }
    const allPoints = manifest.points?.map((p) => p.id) ?? [id];
    const evidence = manifest.project && manifest.version!==3
      ? projectConnection(local, 'sqlite', new ProjectScope(manifest.project.id, id, allPoints))
      : local;
    manifest.missingReceipts = Number(
      (await evidence.rows(receiptScope('sqlite') + 'SELECT COUNT(*) AS n FROM absent', [id]))[0].n,
    );
    if (manifest.project) manifest.view = selectedView(out, manifest.project.id, view);
    for (const t of ['sim_events', 'sim_gaps', 'sim_receipts'])
      manifest.counts[t] = Number(out.prepare('SELECT COUNT(*) AS n FROM ' + t).get()!.n);
    if (manifest.project)
      manifest.unique = {
        nodes: Number(out.prepare('SELECT COUNT(DISTINCT id) AS n FROM nodes').get()!.n),
        events: Number(out.prepare('SELECT COUNT(DISTINCT id) AS n FROM events').get()!.n),
        receipts: Number(
          out.prepare('SELECT count(*) AS n FROM (SELECT DISTINCT chain,tx FROM receipts)').get()!
            .n,
        ),
      };
    manifest.sources = out
      .prepare(
        "SELECT DISTINCT json_extract(payload,'$.proof.chain') chain,json_extract(payload,'$.proof.source') source FROM events UNION SELECT json_extract(payload,'$.counterpart.chain'),json_extract(payload,'$.counterpart.source') FROM events WHERE kind='bridge' AND json_extract(payload,'$.counterpart.source') IS NOT NULL UNION SELECT json_extract(payload,'$.proof.chain'),json_extract(payload,'$.proof.source') FROM sim_events ORDER BY 1,2",
      )
      .all() as any;
    if(manifest.version<3) {
      // Historic readers use the original views. Keep newer views from imposing schema dependencies on a v1/v2 file.
      for (const name of ['atlas_node_records','atlas_event_records','atlas_highlights','atlas_tags','atlas_jobs','atlas_gaps'])
        out.exec('DROP VIEW IF EXISTS '+name);
    }
    out.prepare('INSERT INTO archive_info VALUES(?)').run(JSON.stringify(manifest));
    out.exec('COMMIT; ANALYZE; PRAGMA optimize;');
    return manifest;
  } finally {
    out.close();
  }
}

export async function restoreSnapshot(db: Store, file: string, signal: AbortSignal) {
  const source = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    const schema = source
      .prepare("SELECT name,type,sql FROM sqlite_schema WHERE type IN ('table','view')")
      .all();
    const optional = [
      'superseded_proofs',
      'branch_updates',
      'branch_coverage',
      'branch_pending_choices',
      'branch_actions',
      'branch_saved',
      'branch_nodes',
      'sim_lookup_receipts',
      'highlights',
      'node_tags',
      'sim_enrichments',
      'sim_investigations',
      'sim_leads',
      'sim_tracks',
      'profile_snapshots',
      'profile_assets',
      ...tables.filter((t) => t.name.startsWith('exploration_')).map((t) => t.name),
    ];
    const available = tables.filter(
      (t) => !optional.includes(t.name) || schema.some((s) => s.name === t.name),
    );
    for (const t of ['archive_info', ...available.map((t) => t.name)]) {
      const obj = schema.find((r) => r.name === t);
      if (obj?.type !== 'table' || !/^CREATE TABLE/i.test(String(obj.sql)))
        throw err('Structure de sauvegarde invalide.');
    }
    const manifest: ArchiveManifest = JSON.parse(
      String(source.prepare('SELECT manifest FROM archive_info').get()?.manifest),
    );
    if (
      manifest.format !== 'gen-cryptotracer' ||
      ![1, 2, 3].includes(manifest.version) ||
      manifest.kind !== 'backup'
    )
      throw err('Sauvegarde de travail incompatible.');
    const modern=manifest.version===3;
    if (modern && (!manifest.project?.id || manifest.run?.id!==atlasId(manifest.project.id) ||
        !Array.isArray(manifest.points) || !Array.isArray(manifest.folders) || !Array.isArray(manifest.retiredNodes) ||
        !['primary_nodes','folders','folder_nodes','event_discoveries','receipt_discoveries','project_documents','project_entities'].every(
          name=>schema.some(t=>t.name===name && t.type==='table'))))
      throw err('Manifeste de projet invalide.');
    if(modern) {
      const project=manifest.project!;
      const primary=[...manifest.points!,...manifest.retiredNodes!];
      if(typeof project.name!=='string' || !project.name.trim() || project.name.length>caseNameLimit ||
          primary.some(p=>!p || p.project!==project.id || !p.root?.id) ||
          new Set(primary.map(p=>p.root.id)).size!==primary.length) throw err('Manifeste de projet invalide.');
      const membership=new Map(primary.map(p=>[p.id,p]));
      const actual=source.prepare('SELECT run,node,enabled FROM primary_nodes WHERE project=?').all(project.id);
      if(actual.length!==primary.length || actual.some(r=>membership.get(String(r.run))?.root.id!==r.node ||
          Number(r.enabled)!==Number(manifest.points!.some(p=>p.id===r.run)))) throw err('Provenance invalide.');
      const nodeIds=new Set(primary.map(p=>p.root.id));
      for(const folder of manifest.folders!) {
        if(!folder || typeof folder.name!=='string' || !folder.name.trim() || folder.name.length>caseNameLimit ||
           typeof folder.visible!=='boolean' || !Array.isArray(folder.nodes) ||
           folder.nodes.some(n=>!nodeIds.has(n)) || new Set(folder.nodes).size!==folder.nodes.length) throw err('Dossier archivé invalide.');
      }
    }
    const owners=modern ? [manifest.run,...manifest.points!,...manifest.retiredNodes!,...manifest.folders!] : manifest.points ?? [manifest.run];
    if(new Set(owners.map(p=>p.id)).size!==owners.length || owners.some(p=>typeof p?.id!=='string' || !p.id))
      throw err('Identifiants du manifeste invalides.');
    if (
      typeof manifest.run?.id !== 'string' ||
      !manifest.run.id ||
      (manifest.version === 1 &&
        (manifest.project !== undefined || manifest.points !== undefined)) ||
      manifest.counts?.runs !== owners.length ||
      (manifest.version === 2 &&
        (!manifest.project?.id ||
          typeof manifest.project.name !== 'string' ||
          !manifest.project.name.trim() ||
          manifest.project.name.length > caseNameLimit ||
          !Array.isArray(manifest.points) ||
          !manifest.points.length ||
          manifest.points.some(
            (p) => !p || typeof p.id !== 'string' || !p.id || p.project !== manifest.project!.id,
          ) ||
          !manifest.points.some((p) => p.id === manifest.run.id) ||
          new Set(manifest.points.map((p) => p.id)).size !== manifest.points.length ||
          !['project_documents', 'project_entities'].every((name) =>
            schema.some((s) => s.name === name && s.type === 'table'),
          ))) ||
      !Number.isSafeInteger(manifest.created) ||
      optional.some(
        (name) => !available.some((t) => t.name === name) && manifest.counts?.[name] !== undefined,
      ) ||
      available.some(
        (t) => !Number.isSafeInteger(manifest.counts?.[t.name]) || manifest.counts[t.name] < 0,
      )
    )
      throw err('Manifeste de sauvegarde invalide.');
    if (source.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      throw err('Base endommagée.');
    const points = owners;
    const project = randomUUID();
    const remap = new Map(points.map((p) => [p.id, modern && p.id===manifest.run.id ? atlasId(project) : String(randomUUID())]));
    const legacyFolders=new Map<string,string>();
    const mergedPrimaries=new Map<string,string>();
    const id = remap.get(manifest.run.id)!,
      versions = new Map<string, string>(),
      sims = new Map<string, string>();
    const continuationParents: {
      sim: string;
      settings: import('../../../packages/core/simulation.ts').ResearchSettings;
    }[] = [];
    const input = localConn(source);
    const runColumns = new Set(
      source
        .prepare('PRAGMA table_info(runs)')
        .all()
        .map((row) => row.name),
    );
    const hasResearch = source
      .prepare('PRAGMA table_info(simulations)')
      .all()
      .some((c) => c.name === 'settings');
    const rangeColumns = new Set(
      source
        .prepare('PRAGMA table_info(sim_ranges)')
        .all()
        .map((row) => row.name),
    );
    const priorityColumn = source
      .prepare('PRAGMA table_info(jobs)')
      .all()
      .some((column) => column.name === 'priority_root');
    const refreshMode = source.prepare('PRAGMA table_info(branch_updates)').all().some(c => c.name === 'mode');
    const colorColumn = source
      .prepare('PRAGMA table_info(highlights)')
      .all()
      .some((c) => c.name === 'color');
    const exampleColumns = new Set(
      source
        .prepare('PRAGMA table_info(sim_examples)')
        .all()
        .map((column) => column.name),
    );
    await db.atomic(async (q) => {
      await q.rows('INSERT INTO projects(id,name,created) VALUES($1,$2,$3)', [
        project,
        manifest.project?.name || manifest.run.name || manifest.run.root.value,
        Date.now(),
      ]);
      if (!modern) {
        await createAtlas(q,project);
        for (const p of points) legacyFolders.set(p.id,await createFolder(q,project,p.name));
      }
      const totals: Record<string, number> = {};
      for (const point of points) {
        const old = point.id,
          id = remap.get(old)!;
        for (const spec of available) {
          const t =
            spec.name === 'runs'
              ? { ...spec, columns: spec.columns.filter((c) => runColumns.has(c)) }
              : spec.name === 'sim_ranges'
                ? { ...spec, columns: spec.columns.filter((c) => rangeColumns.has(c)) }
                : spec.name === 'simulations' && !hasResearch
                  ? { ...spec, columns: spec.columns.filter((c) => c !== 'settings') }
                  : spec.name === 'jobs' && !priorityColumn
                    ? { ...spec, columns: spec.columns.filter((c) => c !== 'priority_root') }
                    : spec.name === 'sim_examples'
                      ? {
                          ...spec,
                          columns: spec.columns.filter((c) => exampleColumns.has(c)),
                        }
                      : spec.name === 'highlights' && !colorColumn
                        ? { ...spec, columns: spec.columns.filter((c) => c !== 'color') }
                        : spec.name === 'branch_updates' && !refreshMode
                          ? { ...spec, columns: spec.columns.filter(c => c !== 'mode') } : spec;
          let count = 0;
          for await (const batch of pages(
            input,
            t,
            old,
            signal,
            undefined,
            manifest.version >= 2,
          )) {
            const args: unknown[] = [];
            const doc = t.name === 'events' || t.name === 'receipts';
            const cols = doc
              ? [...t.columns, 'fact']
              : ['runs', 'nodes'].includes(t.name)
                ? [...t.columns, 'project',...(t.name==='runs'?['role']:[])]
                : t.columns;
            for (const row of batch) {
              if (t.name === 'node_tags') {
                const tag: unknown = row;
                if (!isNodeTag(tag)) throw err('Titre ou couleurs de l’étiquette invalides.');
                row.lookup = tagSearchKey(tag.title);
              }
              if (['runs', 'nodes'].includes(t.name)) row.project = project;
              if (doc) {
                const key = t.name === 'events' ? 'payload' : 'data';
                row.fact = await internEvidence(q, project, row[key]);
                row[key] = t.name === 'events' ? eventIndex(JSON.parse(row[key])) : '';
              }
            }
            const values = batch.map((row) => {
              if (t.name === 'runs') {
                options(JSON.parse(row.settings));
                row.id = id;
                row.role=modern && point.id===manifest.run.id?'atlas':modern && manifest.folders!.some(f=>f.id===old)?'folder':'primary';
                row.example = 0;
                if (row.active_since != null)
                  row.used_ms += Math.max(0, manifest.created - row.active_since);
                row.active_since = null;
                row.status = row.role === 'atlas' || row.role === 'folder' ? 'waiting' : 'paused';
                row.reason = 'Sauvegarde restaurée';
                row.revision++;
              }
              if (t.owner === 'run') row.run = !modern && (['notes','highlights','node_tags'].includes(t.name) || t.name.startsWith('sim_')) ? legacyFolders.get(old)! : id;
              if (t.owner === 'version') {
                if (!versions.has(row.version)) throw err('Version manquante.');
                row.version = versions.get(row.version);
              }
              if (t.owner === 'sim') {
                if (!sims.has(row.sim)) throw err('Calcul manquant.');
                row.sim = sims.get(row.sim);
              }
              if (t.name === 'sim_versions') {
                const coverage = JSON.parse(row.coverage);
                if (coverage.points)
                  for (const dep of coverage.points) {
                    if (!remap.has(dep.id)) throw err('Point requis par le scénario absent.');
                    dep.id = remap.get(dep.id);
                  }
                row.coverage = JSON.stringify(coverage);
                versions.set(row.id, randomUUID());
                row.id = versions.get(row.id);
              }
              if (t.name === 'simulations') {
                sims.set(row.id, randomUUID());
                row.id = sims.get(row.id);
                const settings = row.settings && JSON.parse(row.settings);
                if (settings?.continuation) continuationParents.push({ sim: row.id, settings });
                if (['queued', 'running'].includes(row.status)) row.status = row.role === 'atlas' || row.role === 'folder' ? 'waiting' : 'paused';
              }
              if (t.name === 'sim_investigations') {
                row.paused = 1;
                if (!row.reason || row.reason === 'collecting') row.reason = 'user';
              }
              if (t.name === 'sim_tracks') {
                if (!sims.has(row.latest)) throw err('Calcul manquant.');
                row.latest = sims.get(row.latest);
              }
              if (t.name === 'sim_leads') {
                if (!sims.has(row.sim)) throw err('Calcul manquant.');
                row.sim = sims.get(row.sim);
              }
              if (t.name === 'sim_work') {
                row.id = randomUUID();
                row.token = null;
                row.wake = 0;
              }
              if (t.name === 'sim_enrichments') {
                if (!versions.has(row.version) || (row.derived && !sims.has(row.derived)))
                  throw err('Version enrichie manquante.');
                row.version = versions.get(row.version);
                row.derived = row.derived ? sims.get(row.derived) : null;
                row.token = null;
                row.wake = 0;
                if (row.state === 'running' || row.state === 'queued') row.state = 'paused';
              }
              if (t.name === 'jobs') {
                row.token = null;
                if (row.state === 'leased') {
                  row.state = 'ready';
                  row.wake = 0;
                }
              }
              return '(' + cols.map((k) => '$' + args.push(row[k] ?? null)).join(',') + ')';
            });
            await q.rows(
              'INSERT INTO ' + t.name + '(' + cols.join(',') + ') VALUES ' + values.join(','),
              args,
            );
            count += batch.length;
          }
          totals[t.name] = (totals[t.name] ?? 0) + count;
        }
        if (!modern) {
          const root=(await getRun(q,id,false))!.root;
          const [source]=await q.rows('INSERT INTO primary_nodes(project,node,run) VALUES($1,$2,$3) ON CONFLICT(project,node) DO NOTHING RETURNING run',[project,root.id,id]);
          const primary=source?.run ?? (await q.rows('SELECT run FROM primary_nodes WHERE project=$1 AND node=$2',[project,root.id]))[0].run;
          await q.rows('INSERT INTO folder_nodes(project,folder,node) VALUES($1,$2,$3)',[project,legacyFolders.get(old),root.id]);
          // Keep the original root and per-collector paths while interning shared map evidence.
          for(const spec of tables.filter(t=>['nodes','events','receipts'].includes(t.name))) {
            for await(const batch of pages(input,spec,old,signal,undefined,manifest.version===2)) {
              for(const r of batch) {
                if(spec.name==='nodes') await insertNode(q,primary===id?atlasId(project):primary,r as import('../../../packages/core/model.ts').Vertex,r.depth,r.parent,r.via);
                if(spec.name==='events') await insertEvent(q,primary,JSON.parse(r.payload),project);
                if(spec.name==='receipts') await storeReceipt(q,primary,r.chain,r.tx,r.data,project);
              }
            }
          }
          for (const snapshot of await q.rows('SELECT node,part,observed,data FROM profile_snapshots WHERE run=$1',[id])) {
            const updated=await q.rows(`INSERT INTO profile_snapshots(run,node,part,observed,data) VALUES($1,$2,$3,$4,$5)
              ON CONFLICT(run,node,part) DO UPDATE SET observed=excluded.observed,data=excluded.data
              WHERE profile_snapshots.observed<=excluded.observed RETURNING node`,[atlasId(project),snapshot.node,snapshot.part,snapshot.observed,snapshot.data]);
            if (updated.length && snapshot.part==='assets') {
              await q.rows('DELETE FROM profile_assets WHERE run=$1 AND node=$2',[atlasId(project),snapshot.node]);
              await q.rows('INSERT INTO profile_assets(run,node,id,priority,lookup,data) SELECT $1,node,id,priority,lookup,data FROM profile_assets WHERE run=$2 AND node=$3',[atlasId(project),id,snapshot.node]);
            }
          }
          await q.rows('DELETE FROM profile_snapshots WHERE run=$1',[id]);
          await q.rows('DELETE FROM profile_assets WHERE run=$1',[id]);
          await q.rows('DELETE FROM events WHERE run=$1',[id]);
          await q.rows('DELETE FROM receipts WHERE run=$1',[id]);
          if(primary!==id) {
            mergedPrimaries.set(id,primary);
            // Old points could have the same seed. Merge their paths and resumable queues into the first collector.
            for(const t of tables.filter(t=>t.owner==='run' && (t.name==='jobs' || t.name==='gaps' || t.name==='pending_gap_checks' || t.name.startsWith('branch_') || t.name.startsWith('exploration_')))) {
              await q.rows('INSERT INTO '+t.name+'('+t.columns+') SELECT '+t.columns.map(c=>c==='run'?'$1':c).join(',')+' FROM '+t.name+' WHERE run=$2 ON CONFLICT DO NOTHING',[primary,id]);
            }
          }
          await q.rows('UPDATE runs SET event_count=(SELECT COUNT(*) FROM event_discoveries WHERE run=$1) WHERE id=$1',[id]);
        }
        if (!modern && !manifest.counts.exploration_seeds) {
          const { root } = (await getRun(q, id, false))!;
          await q.rows(
            'INSERT INTO exploration_seeds(run,node,vertex,active) VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING',
            [id, root.id, JSON.stringify(root)],
          );
        }
      }
      if(!modern) {
        for(const [duplicate,primary] of mergedPrimaries) {
          await q.rows('DELETE FROM runs WHERE id=$1',[duplicate]);
          await q.rows('UPDATE runs SET event_count=(SELECT COUNT(*) FROM event_discoveries WHERE run=$1) WHERE id=$1',[primary]);
        }
        // Old calculations stored acquired receipts only in the private calculation partition.
        for(const folder of legacyFolders.values()) {
          for(const collection of ['sim_lookup_receipts','sim_receipts']) {
            const spec=tables.find(t=>t.name===collection)!;
            for await(const batch of pages(q,spec,folder,signal)) for(const row of batch) {
              const receipt=JSON.parse(row.data);
              if(receipt?.proof?.blockHash && Array.isArray(receipt.events)) await publishScenarioReceipt(q,project,receipt,receipt.events);
            }
          }
        }
      }
      if(modern) {
        for(const row of source.prepare('SELECT run,node,enabled FROM primary_nodes WHERE project=?').iterate(manifest.project!.id)) {
          const target=remap.get(String(row.run));
          if(!target || ![0,1].includes(Number(row.enabled))) throw err('Référence de collecte invalide.');
          await q.rows('INSERT INTO primary_nodes(project,node,run,enabled) VALUES($1,$2,$3,$4)',[project,row.node,target,row.enabled]);
        }
        for(const f of manifest.folders!) {
          const folder=remap.get(f.id)!;
          await q.rows('INSERT INTO folders(id,project,visible) VALUES($1,$2,$3)',[folder,project,Number(f.visible)]);
          for(const node of f.nodes) await q.rows('INSERT INTO folder_nodes(project,folder,node) VALUES($1,$2,$3)',[project,folder,node]);
        }
        for(const [name,keys] of [['event_discoveries',['id']],['receipt_discoveries',['chain','tx']]] as const) {
          let count=0;
          for(const row of source.prepare('SELECT run,'+keys.join(',')+' FROM '+name+' WHERE atlas=?').iterate(manifest.run.id)) {
            const primary=remap.get(String(row.run));
            if(!primary) throw err('Provenance invalide.');
            await q.rows('INSERT INTO '+name+'(run,atlas,'+keys.join(',')+') VALUES('+Array.from({length:keys.length+2},(_,i)=>'$'+(i+1)).join(',')+')',
              [primary,atlasId(project),...keys.map(k=>row[k])]);
            count++;
          }
          if(count!==manifest.counts[name]) throw err('Décompte de provenance incohérent.');
        }
      }
      if (manifest.project && manifest.counts.project_positions) {
        if (!schema.some(s=>s.name==='project_positions' && s.type==='table')) throw err('Disposition invalide.');
        const rows=source.prepare('SELECT node,mode,x,y,z FROM project_positions WHERE project=?');
        let count=0;
        for (const raw of rows.iterate(manifest.project.id)) {
          signal.throwIfAborted();
          const p=raw as unknown as NodePosition;
          if (!['orbit','plan'].includes(p.mode) || !validPosition(p)) throw err('Disposition invalide.');
          await q.rows('INSERT INTO project_positions(project,node,mode,x,y,z) VALUES($1,$2,$3,$4,$5,$6)',[project,p.node,p.mode,p.x,p.y,p.z]);
          count++;
        }
        if (count!==manifest.counts.project_positions) throw err('Décompte incohérent pour la disposition.');
      }
      for (const t of available)
        if (totals[t.name] !== manifest.counts[t.name])
          throw err('Décompte incohérent pour ' + t.name);
      for (const { sim, settings } of continuationParents) {
        const parent = sims.get(settings.continuation!.parent);
        if (!parent) throw err('Calcul manquant.');
        settings.continuation!.parent = parent;
        await q.rows('UPDATE simulations SET settings=$2 WHERE id=$1', [
          sim,
          JSON.stringify(settings),
        ]);
      }
    });
    return { id:mergedPrimaries.get(id) ?? id, project, atlas:atlasId(project), ...(modern ? {} : {folder:legacyFolders.get(manifest.run.id)!}) };
  } finally {
    source.close();
  }
}

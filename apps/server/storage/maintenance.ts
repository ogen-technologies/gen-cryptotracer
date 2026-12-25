import { readStorageStatus, storageFields, storageJoins, storageRow } from './status.ts';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { Conn, Store } from '../sql.ts';
import { meters } from './schema.ts';
import { fingerprint, branchCleanupPage } from './branches.ts';
import {
  measure,
  inventoryPage,
  pauseCapacity,
  finishFile,
  exportDir,
  storageError,
} from './usage.ts';

export async function calculationImpact(q: Conn, run: string, id: string) {
  const rows = await q.rows(
    'SELECT s.id,s.settings,s.version,s.title FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run=$1',
    [run],
  );
  const start = rows.find((r) => r.id === id);
  if (!start) throw storageError('Calcul introuvable.', 404);
  const family = new Set([id]),
    research = start.settings && JSON.parse(start.settings).investigation;
  const links = await q.rows(
    'SELECT t.sim,t.derived FROM sim_enrichments t JOIN sim_versions v ON v.id=t.version WHERE v.run=$1 AND t.derived IS NOT NULL',
    [run],
  );
  const children = new Map<string, string[]>();
  for (const r of rows) {
    const settings = r.settings && JSON.parse(r.settings);
    if (research && research === settings?.investigation) family.add(r.id);
    if (settings?.continuation?.parent)
      links.push({ sim: settings.continuation.parent, derived: r.id });
  }
  for (const l of links) {
    const a = children.get(l.sim) ?? [];
    a.push(l.derived);
    children.set(l.sim, a);
  }
  for (const key of family) for (const child of children.get(key) ?? []) family.add(child);
  const all = rows.filter((r) => family.has(r.id)).sort((a, b) => a.id.localeCompare(b.id));
  const usage = await q.rows(
    'SELECT owner,SUM(bytes) AS bytes FROM storage_units WHERE run=$1 GROUP BY owner',
    [run],
  );
  const sizes = new Map(usage.map((r) => [r.owner, Number(r.bytes)]));
  const references = await q.rows(
    'SELECT e.version,e.sim FROM sim_enrichments e JOIN sim_versions v ON v.id=e.version WHERE v.run=$1',
    [run],
  );
  const versions = [
    ...new Set([
      ...all.map((r) => String(r.version)),
      ...references.filter((r) => family.has(r.sim)).map((r) => String(r.version)),
    ]),
  ].sort();
  const shared = versions.filter(
    (v) =>
      rows.some((r) => r.version === v && !family.has(r.id)) ||
      references.some((r) => r.version === v && !family.has(r.sim)),
  );
  const bytes =
    all.reduce((a, r) => a + (sizes.get(r.id) ?? 0), 0) +
    versions.filter((v) => !shared.includes(v)).reduce((a, v) => a + (sizes.get(v) ?? 0), 0);
  return {
    calculations: all.map((r) => ({
      id: r.id,
      title: r.title,
      version: r.version,
      investigation: r.settings ? JSON.parse(r.settings).investigation : null,
    })),
    shared: shared.length,
    bytes,
    digest: fingerprint([all.map((r) => r.id), versions, shared]),
  };
}
export async function queuePurge(db: Store, run: string, id: string, digest: string) {
  await db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    const impact = await calculationImpact(q, run, id);
    if (digest !== impact.digest)
      throw storageError('Le périmètre a changé. Vérifiez le nouvel aperçu.', 409);
    for (const s of impact.calculations) {
      await q.rows(
        'INSERT INTO storage_purges(run,sim,version,created,investigation) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [run, s.id, s.version, Date.now(), s.investigation ?? null],
      );
      await q.rows(
        "UPDATE simulations SET status='paused',error='Suppression en cours.' WHERE id=$1",
        [s.id],
      );
      await q.rows('UPDATE sim_work SET token=NULL,wake=0 WHERE sim=$1 AND token IS NOT NULL', [
        s.id,
      ]);
      await q.rows(
        "UPDATE sim_enrichments SET state='paused',token=NULL,wake=0 WHERE sim=$1 AND state IN ('running','queued')",
        [s.id],
      );
      await q.rows('DELETE FROM sim_tracks WHERE run=$1 AND latest=$2', [run, s.id]);
    }
  });
}
export async function purgePage(db: Store, limit = 500) {
  return db.atomic(async (q) => {
    const [job] = await q.rows(
      'SELECT * FROM storage_purges p WHERE NOT EXISTS(SELECT 1 FROM case_deletions d WHERE d.run=p.run) ORDER BY created,sim LIMIT 1' +
        (db.dialect === 'pg' ? ' FOR UPDATE SKIP LOCKED' : ''),
    );
    if (!job) return false;
    const { sim, run, version } = job;
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    async function drain(owner: 'sim' | 'version', id: string) {
      for (const m of meters.filter((m) => m.owner === owner && m.name !== 'simulations')) {
        const key = '(' + m.keys.join(',') + ')';
        const rows = await q.rows(
          'DELETE FROM ' +
            m.name +
            ' WHERE ' +
            owner +
            '=$1 AND ' +
            key +
            ' IN (SELECT ' +
            m.keys.join(',') +
            ' FROM ' +
            m.name +
            ' WHERE ' +
            owner +
            '=$1 LIMIT ' +
            limit +
            ') RETURNING 1',
          [id],
        );
        if (rows.length === limit) return false;
      }
      return true;
    }
    if (!sim.startsWith('version/')) {
      for (const v of await q.rows('SELECT DISTINCT version FROM sim_enrichments WHERE sim=$1', [
        sim,
      ])) {
        await q.rows(
          'INSERT INTO storage_purges(run,sim,version,created) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [run, 'version/' + v.version, v.version, Number(job.created) + 1],
        );
      }
      if (!(await drain('sim', sim))) return true;
      await q.rows('DELETE FROM sim_leads WHERE run=$1 AND sim=$2', [run, sim]);
      await q.rows('DELETE FROM simulations WHERE id=$1', [sim]);
    }
    if (
      !(
        await q.rows(
          'SELECT 1 FROM simulations WHERE version=$1 UNION ALL SELECT 1 FROM sim_enrichments WHERE version=$1 LIMIT 1',
          [version],
        )
      ).length
    ) {
      if (!(await drain('version', version))) return true;
      await q.rows('DELETE FROM sim_versions WHERE id=$1', [version]);
    }
    await q.rows('DELETE FROM storage_units WHERE run=$1 AND bytes=0 AND owner IN ($2,$3)', [
      run,
      sim,
      version,
    ]);
    await q.rows('DELETE FROM storage_purges WHERE sim=$1', [sim]);
    if (job.investigation)
      await q.rows(
        'DELETE FROM sim_investigations WHERE run=$1 AND id=$2 AND NOT EXISTS(SELECT 1 FROM sim_tracks t WHERE t.run=$1 AND t.investigation=$2)',
        [run, job.investigation],
      );
    return true;
  });
}
export async function reconcileFiles(db: Store) {
  const dir = exportDir(db);
  await mkdir(dir, { recursive: true });
  const rows = await db.rows('SELECT id,run,data,updated FROM case_exports');
  const ids = new Map(rows.map((r) => [r.id, r]));
  const cutoff = Date.now() - 86400_000;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      !/^([a-f0-9-]{36}|restore-[\w-]+|atlas-table-[\w-]+)$/.test(entry.name)
    )
      continue;
    const path = join(dir, entry.name),
      r = ids.get(entry.name);
    if (r && JSON.parse(r.data).state === 'ready') {
      const size = (await stat(join(path, 'download')).catch(() => null))?.size;
      if (size !== undefined)
        await db.atomic(async (q) => {
          if (db.dialect === 'pg')
            await q.rows('SELECT id FROM storage_policy WHERE id=1 FOR UPDATE');
          const [old] = await q.rows('SELECT bytes,updated FROM storage_files WHERE id=$1', [r.id]);
          if (old?.updated === 0 && old.bytes === size) return;
          await q.rows(
            'INSERT INTO storage_files(id,run,bytes,updated) VALUES($1,$2,$3,0) ON CONFLICT(id) DO UPDATE SET bytes=excluded.bytes,updated=0',
            [r.id, r.run, size],
          );
          await q.rows('UPDATE storage_policy SET files=files+$1 WHERE id=1', [
            size - Number(old?.bytes ?? 0),
          ]);
        });
    } else if (
      (r || entry.name.startsWith('restore-') || entry.name.startsWith('atlas-table-')) &&
      (r?.updated ?? (await stat(path)).mtimeMs) < cutoff
    ) {
      await rm(path, { force: true, recursive: true });
      await finishFile(db, r?.id ?? path);
    }
  }
  for (const r of await db.rows('SELECT id FROM storage_files WHERE updated<$1', [cutoff])) {
    const path = join(dir, basename(r.id));
    if (!(await stat(path).catch(() => null))) await finishFile(db, r.id);
  }
}
export async function enforceStorageLimits(db: Store) {
  const candidates = await db.rows(
    `SELECT r.id,r.status,${storageFields} FROM runs r ${storageJoins}
      WHERE c.blocked='' AND r.status<>'deleting'`,
  );
  const handled = new Set<string>();
  for (const candidate of candidates) {
    const { storageIssue, storageScope } = readStorageStatus(candidate);
    if (storageIssue !== 'quota' && storageIssue !== 'reserve') continue;
    if ((storageScope === 'instance' || storageScope === 'disk') && candidate.status !== 'running') continue;
    const target = storageScope === 'project' ? candidate.budget_id
      : storageScope === 'atlas' && candidate.atlas_id ? candidate.atlas_id : candidate.id;
    if (handled.has(target)) continue;
    handled.add(target);
    // A concurrent quota change or purge may have freed space between the scan and this transaction.
    await db.atomic(async q => {
      const row = await storageRow(q, candidate.id);
      if (!row || row.blocked) return;
      const current = readStorageStatus(row);
      if (current.storageIssue !== storageIssue || current.storageScope !== storageScope) return;
      await pauseCapacity(q, target);
    });
  }
}

export function maintainStorage(db: Store) {
  let stopping = false,
    timer: ReturnType<typeof setTimeout>,
    work = Promise.resolve(),
    sampled = 0,
    filesAt = 0;
  async function tick() {
    let busy = false;
    try {
      if (Date.now() - sampled > 10000) {
        await measure(db);
        sampled = Date.now();
        await enforceStorageLimits(db);
      }
      if (Date.now() - filesAt > 3600000) {
        await reconcileFiles(db);
        filesAt = Date.now();
      }
      busy = (await branchCleanupPage(db)) || (await purgePage(db)) || (await inventoryPage(db));
    } catch (e) {
      console.error('Storage maintenance:', (e as Error).message);
    }
    if (!stopping)
      timer = setTimeout(
        () => {
          work = tick();
        },
        busy ? 5 : 1500,
      );
  }
  work = tick();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await work;
  };
}

import { storageAdvice, type StorageStatus } from '../../../packages/core/storage.ts';
import type { Conn, Row } from '../sql.ts';
import { readStorageStatus, storageFields, storageJoins, storageRow } from './status.ts';
export const storageError = (reason: string, code = 507) =>
  Object.assign(Error(reason), { statusCode: code });
export const capacityMessage =
  'Limite de stockage atteinte. Libérez de l’espace ou ajustez le quota, puis reprenez le travail.';
export const inventoryMessage = 'Inventaire du stockage en cours.';
const refusedWrite = 'Écriture annulée. Vérifiez le stockage avant de reprendre la collecte.';

/** A point owns its queue, the atlas accepts writes from all primary nodes,
 * and the project budget covers every member, including investigation folders. */
export async function pauseCapacity(q: Conn, target: string) {
  const changed = await q.rows(
    `UPDATE storage_cases SET blocked='capacity'
     WHERE blocked='' AND (run=$1 OR run IN (
       SELECT r.id FROM runs r WHERE r.status<>'deleting'
       AND (r.project=$1 OR (r.role='primary' AND 'map-'||r.project=$1))
     )) RETURNING run`, [target],
  );
  const collecting = "role IN ('primary','legacy') AND status IN ('running','waiting')";
  for (const { ids, slots } of batches(changed.map(r => r.run))) {
    await q.rows(
      `UPDATE runs SET used_ms=used_ms+CASE WHEN active_since IS NULL THEN 0 ELSE $${ids.length+1}-active_since END,
        active_since=NULL,status=CASE WHEN ${collecting} THEN 'paused' ELSE status END,
        reason=CASE WHEN ${collecting} THEN $${ids.length+2} ELSE reason END,
        revision=revision+1 WHERE id IN (${slots}) AND status<>'deleting'`,
      [...ids, Date.now(), refusedWrite],
    );
    await q.rows(
      `UPDATE jobs SET state='ready',wake=0,token=NULL WHERE run IN (${slots}) AND state='leased'`, ids,
    );
    const sims = `SELECT s.id FROM simulations s JOIN sim_versions v ON v.id=s.version WHERE v.run IN (${slots})`;
    await q.rows(
      `UPDATE simulations SET status='paused',error=$${ids.length+1}
       WHERE id IN (${sims}) AND status IN ('queued','running')`, [...ids, capacityMessage],
    );
    await q.rows(`UPDATE sim_work SET token=NULL,wake=0 WHERE token IS NOT NULL AND sim IN (${sims})`, ids);
    await q.rows(
      `UPDATE sim_enrichments SET token=NULL,wake=0,state='paused'
       WHERE sim IN (${sims}) AND state IN ('queued','running')`, ids,
    );
    await q.rows(
      `UPDATE sim_investigations SET paused=1,reason='storage' WHERE run IN (${slots}) AND paused=0`, ids,
    );
    await q.rows(
      `UPDATE profile_requests SET state='failed',token=NULL,wake=0
       WHERE run IN (${slots}) AND state IN ('queued','running')`, ids,
    );
  }
}

// Keep the number of statements independent of the number of layers in a typical project.
function* batches(runs: string[]) {
  for (let i = 0; i < runs.length; i += 256) {
    const ids = runs.slice(i, i + 256);
    yield { ids, slots: ids.map((_, n) => '$' + (n + 1)).join(',') };
  }
}

function unavailable(status: StorageStatus) {
  const { storageIssue: issue, storageScope: scope } = status;
  if (issue === 'inventory' || issue === 'probe') return storageError(storageAdvice(issue, scope), 503);
  return storageError(issue === 'quota' || issue === 'reserve' ? storageAdvice(issue, scope) : refusedWrite);
}

/** The trigger rolled the transaction back. A failed batch need not imply
 * that the committed usage is at the limit. */
export async function recordRefusal(q: Conn, target: string) {
  await pauseCapacity(q, target);
  const row = await storageRow(q, target);
  return row ? unavailable(readStorageStatus(row)) : storageError(refusedWrite);
}

async function capacityRow(q: Conn, id: string) {
  let row = await storageRow(q, id);
  if (!row || row.blocked === 'deleting') throw storageError('Dossier introuvable.', 404);
  if (q.refreshStorageProbe && row.probe_required && (row.db_free == null || Date.now() - row.measured > 10_000 ||
    readStorageStatus(row).storageIssue === 'reserve')) {
    await q.refreshStorageProbe(q);
    row = await storageRow(q, id);
    if (!row) throw storageError('Dossier introuvable.', 404);
  }
  return row;
}

// Only a requested start, verification or quota change can release a marker.
// The paused state, manual limits, cursor, simulations and replay holds survive.
function collectReleases(row: Row, releases: Set<string>, strict: boolean) {
  const status = readStorageStatus(row);
  if (status.storageIssue && status.storageIssue !== 'review') {
    if (strict) throw unavailable(status);
    return;
  }
  if (row.project_blocked === 'capacity') releases.add(row.budget_id);
  if (row.atlas_blocked === 'capacity') releases.add(row.atlas_id);
  if (row.blocked === 'capacity') releases.add(row.id);
}

async function release(q: Conn, releases: Set<string>) {
  for (const { ids, slots } of batches([...releases])) {
    await q.rows(
      `UPDATE storage_cases SET blocked='' WHERE run IN (${slots}) AND blocked='capacity'`, ids,
    );
    const storageReason = `reason IN ($${ids.length+1},$${ids.length+2})`;
    await q.rows(
      `UPDATE runs SET reason=CASE WHEN ${storageReason} THEN '' ELSE reason END,
        status=CASE WHEN role IN ('atlas','folder') AND status='paused' AND ${storageReason}
          THEN 'waiting' ELSE status END,
        revision=revision+1 WHERE id IN (${slots}) AND status<>'deleting'`,
      [...ids, capacityMessage, refusedWrite],
    );
  }
}

export async function ensureAvailable(q: Conn, run: string) {
  const releases = new Set<string>();
  collectReleases(await capacityRow(q, run), releases, true);
  await release(q, releases);
}

/** On the project screen, repair only eligible members. A full sibling
 * remains paused and visible with its own limit. */
export async function verifyCapacity(q: Conn, run: string, change?: 'project' | 'case') {
  const row = await capacityRow(q, run);
  const releases = new Set<string>();
  collectReleases(row, releases, !change);
  if (row.storage_role === 'atlas' || change === 'project') {
    const members = await q.rows(
      `SELECT r.id,${storageFields} FROM runs r ${storageJoins}
        WHERE r.project=$1 AND r.id<>$2 AND r.status<>'deleting' AND c.blocked='capacity'`,
      [row.project, run],
    );
    for (const member of members) collectReleases(member, releases, false);
  }
  await release(q, releases);
}

export const scenarioCapacityMessage =
  'Plafond de stockage des scénarios atteint. Libérez un calcul ou augmentez le quota du dossier.';
export async function ensureScenarioAvailable(q: Conn, run: string) {
  await ensureAvailable(q, run);
  if (
    (
      await q.rows(
        'SELECT 1 FROM storage_cases c JOIN storage_policy p ON p.id=1 WHERE c.run=$1 AND c.scenario_used>=COALESCE(c.cap,p.case_cap)/2',
        [run],
      )
    ).length
  )
    throw storageError(scenarioCapacityMessage);
}
export async function pauseScenario(q: Conn, sim: string) {
  await q.rows(
    "UPDATE simulations SET status='paused',error=$2 WHERE id=$1 AND status IN ('queued','running')",
    [sim, scenarioCapacityMessage],
  );
  await q.rows('UPDATE sim_work SET wake=0,token=NULL WHERE sim=$1 AND token IS NOT NULL', [sim]);
  await q.rows(
    "UPDATE sim_enrichments SET state='paused',token=NULL,wake=0,message=$2 WHERE sim=$1 AND state IN ('queued','running')",
    [sim, scenarioCapacityMessage],
  );
  await q.rows(
    "UPDATE sim_investigations SET paused=1,reason='storage' WHERE (run,id) IN (SELECT run,investigation FROM sim_tracks WHERE latest=$1) AND reason<>'local'",
    [sim],
  );
}

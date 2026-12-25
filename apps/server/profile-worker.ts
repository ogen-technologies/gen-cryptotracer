import { randomUUID } from 'node:crypto';
import {
  canInspectAccount,
  coverageState,
  profileFreshness,
  nameVersionFor,
  type ProfilePart,
  type ProfileSnapshot,
} from '../../packages/core/account-profile.ts';
import type { Asset, Chain, Vertex } from '../../packages/core/model.ts';
import { AccountReading } from './adapters/account-reading.ts';
import { SourceError, type Adapter } from './adapters/base.ts';
import { readScope } from './reads.ts';
import { jsonText, type Store } from './sql.ts';
import { leaseMs, type Capacity } from './jobs.ts';
import { writeAccountSnapshot } from './profile-snapshots.ts';
import { retainUnverifiedFacts } from './profile-names.ts';

const error = (statusCode: number, message: string) =>
  Object.assign(Error(message), { statusCode });
export async function requestAccount(
  db: Store,
  run: string,
  node: string,
  part: ProfilePart,
  refresh: boolean,
  project = false,
) {
  return db.atomic(async (q) => {
    if (project) {
      // Serialize choice of a collection owner across tabs while the shared identity is refreshed.
      const [entity] = await q.rows('SELECT id FROM project_entities WHERE project=$1 AND id=$2'+
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''),[run,node]);
      if (!entity) throw error(404,'Nœud absent du projet.');
      const [owner]=await q.rows(`SELECT n.run FROM nodes n JOIN runs r ON r.id=n.run
        LEFT JOIN profile_requests j ON j.run=n.run AND j.node=n.id AND j.part=$3
        LEFT JOIN profile_snapshots s ON s.run=n.run AND s.node=n.id AND s.part=$3
        WHERE n.project=$1 AND n.id=$2 AND r.status<>'deleting'
        ORDER BY CASE WHEN r.role='atlas' THEN 0 ELSE 1 END,CASE WHEN j.state IN ('queued','running') THEN 0 ELSE 1 END,COALESCE(s.observed,0) DESC,r.created,r.id LIMIT 1`,[run,node,part]);
      if (!owner) throw error(404,'Nœud absent du projet.');
      run=owner.run;
    }
    const [n] = await q.rows(
      'SELECT n.type,r.example FROM nodes n JOIN runs r ON r.id=n.run WHERE n.run=$1 AND n.id=$2' +
        (db.dialect === 'pg' ? ' FOR KEY SHARE OF n' : ''),
      [run, node],
    );
    if (!n) throw error(404, 'Nœud absent de ce dossier.');
    if (n.example || !canInspectAccount({ type: n.type }))
      throw error(400, 'Consultation réseau indisponible pour ce nœud.');
    const now = Date.now(),
      key = [run, node, part];
    const [snap] = await q.rows(
      'SELECT observed' + (part === 'identity' ? ',data' : '') + ' FROM profile_snapshots WHERE run=$1 AND node=$2 AND part=$3',
      key,
    );
    const [last] = await q.rows(
      'SELECT issues FROM profile_requests WHERE run=$1 AND node=$2 AND part=$3',
      key,
    );
    const upgrade = part === 'identity' && snap && (JSON.parse(snap.data).nameLookupVersion ?? 0) < nameVersionFor(node);
    if (
      !refresh && !upgrade &&
      snap &&
      (!last || last.issues === '[]') &&
      snap.observed > now - profileFreshness[part]
    )
      return;
    await q.rows(
      "INSERT INTO profile_requests(run,node,part,requested,state) VALUES($1,$2,$3,$4,'queued') " +
        "ON CONFLICT(run,node,part) DO UPDATE SET requested=excluded.requested,state='queued',token=NULL,wake=0 " +
        "WHERE profile_requests.state='failed' OR profile_requests.state='done' AND profile_requests.retry_at<=$4 AND (profile_requests.finished<$5 OR profile_requests.issues<>'[]')",
      [...key, now, refresh || upgrade ? now + 1 : now - profileFreshness[part]],
    );
  });
}
export interface ProfileTicket {
  run: string;
  node: Vertex;
  part: ProfilePart;
  token: string;
}
export async function claimAccount(
  db: Store,
  capacity: Capacity,
): Promise<ProfileTicket | undefined> {
  const chains = Object.keys(capacity).filter((k) => capacity[k as Chain] > 0);
  if (!chains.length) return;
  return db.atomic(async (q) => {
    const now = Date.now();
    const [r] = await q.rows(
      'SELECT p.run,p.part,n.id,n.chain,n.type,n.value FROM profile_requests p JOIN nodes n ON (n.run,n.id)=(p.run,p.node) ' +
        "WHERE NOT EXISTS(SELECT 1 FROM storage_scan) AND NOT EXISTS(SELECT 1 FROM storage_cases c WHERE c.run=p.run AND c.blocked<>'') AND (p.state='queued' OR (p.state='running' AND p.wake<=$1)) AND n.chain IN (" +
        chains.map((_, i) => '$' + (i + 2)).join(',') +
        ') ORDER BY p.requested LIMIT 1' +
        (db.dialect === 'pg' ? ' FOR UPDATE OF p SKIP LOCKED' : ''),
      [now, ...chains],
    );
    if (!r) return;
    const token = randomUUID();
    await q.rows(
      "UPDATE profile_requests SET state='running',token=$4,wake=$5 WHERE run=$1 AND node=$2 AND part=$3",
      [r.run, r.id, r.part, token, now + leaseMs],
    );
    return {
      run: r.run,
      node: { id: r.id, value: r.value, type: r.type, chain: r.chain },
      part: r.part,
      token,
    };
  });
}
export async function collectAccount(
  db: Store,
  adapter: Adapter,
  ticket: ProfileTicket,
  stop?: AbortSignal,
) {
  const { run, node, part, token } = ticket;
  const key = [run, node.id, part],
    owned = "run=$1 AND node=$2 AND part=$3 AND token=$4 AND state='running' AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=$1)";
  const controller = new AbortController();
  const signal = stop ? AbortSignal.any([controller.signal, stop]) : controller.signal;
  let expires = Date.now() + leaseMs,
    checking = false;
  const timer = setInterval(async () => {
    if (Date.now() >= expires) controller.abort();
    if (checking) return;
    checking = true;
    try {
      const now = Date.now(),
        renew = expires - now < leaseMs / 2;
      const row = renew
        ? await db.rows(
            'UPDATE profile_requests SET wake=$5 WHERE ' + owned + ' AND wake>$6 RETURNING token',
            [...key, token, now + leaseMs, now],
          )
        : await db.rows('SELECT token FROM profile_requests WHERE ' + owned, [...key, token]);
      if (!row.length) controller.abort();
      else if (renew) expires = now + leaseMs;
    } catch {
      /* Retry until the lease expires. */
    } finally {
      checking = false;
    }
  }, 600);
  const known = async (): Promise<Asset[]> => {
    const meta =
      db.dialect === 'pg' ? "(payload::jsonb->'asset')::text" : "json_extract(payload,'$.asset')";
    const rows = await db.rows(
      'SELECT DISTINCT ' +
        meta +
        ` AS meta FROM events WHERE run IN (
          SELECT id FROM runs WHERE id=$1 OR (project=(SELECT project FROM runs WHERE id=$1) AND status<>'deleting')
        ) AND (a=$2 OR b=$2) ` +
        "AND kind='transfer' AND asset IS NOT NULL AND " +
        jsonText(db.dialect, 'payload', 'asset', 'id') +
        ' IS NOT NULL',
      [run, node.id],
    );
    return rows.map((r) => JSON.parse(r.meta));
  };
  try {
    const reading = new AccountReading();
    try {
      if (!adapter.inspect) throw new SourceError('Lecture de compte indisponible sur ce réseau.');
      await readScope.run(signal, () => adapter.inspect!(node, part, reading, known));
    } catch (e) {
      signal.throwIfAborted();
      const detail = e instanceof SourceError ? e.message : 'Lecture du compte indisponible.';
      reading.issues.push(detail);
      reading.snapshot.coverage.push({
        label: 'Lecture du compte',
        source: adapter.chain,
        state: 'unavailable',
        detail,
      });
    }
    signal.throwIfAborted();
    await db.atomic(async (q) => {
      const [job] = await q.rows(
        'SELECT token FROM profile_requests WHERE ' +
          owned +
          ' AND wake>$5' +
          (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
        [...key, token, Date.now()],
      );
      if (!job) return;
      const now = Date.now(),
        issues = reading.issues;
      const [old] = await q.rows(
        'SELECT data FROM profile_snapshots WHERE run=$1 AND node=$2 AND part=$3',
        key,
      );
      const previous: ProfileSnapshot | null = old ? JSON.parse(old.data) : null;
      const quality = coverageState(reading.snapshot.coverage);
      const usable = part === 'identity' ? quality !== 'unavailable' : !issues.length;
      // Assets require a complete replacement. An identity can refresh independent sources.
      if (
        usable || !previous || coverageState(previous.coverage) === 'unavailable'
      ) {
        if (part === 'identity' && quality === 'partial' && previous)
          retainUnverifiedFacts(reading.snapshot, previous);
        await writeAccountSnapshot(q, run, node.id, part, reading, previous);
      }
      await q.rows(
        "UPDATE profile_requests SET state='done',token=NULL,wake=0,finished=$5,issues=$6,retry_at=$7 WHERE " +
          owned,
        [
          ...key,
          token,
          now,
          JSON.stringify(issues),
          issues.length ? Math.max(now + 15_000, reading.retryAt) : 0,
        ],
      );
    });
  } catch (e) {
    if (!signal.aborted) throw e;
  } finally {
    clearInterval(timer);
    controller.abort();
    await db.rows("UPDATE profile_requests SET state='queued',token=NULL,wake=0 WHERE " + owned, [
      ...key,
      token,
    ]);
  }
}

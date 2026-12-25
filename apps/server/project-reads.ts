import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { config, evmRpc } from './adapters/base.ts';
import { readScope } from './reads.ts';
import { internEvidence } from './project-storage.ts';
import type { Run } from '../../packages/core/model.ts';
import type { Store } from './sql.ts';

const sourceVersion = createHash('sha256')
  .update(JSON.stringify([config, evmRpc, process.env.SOL_OWNER_HISTORY, 3]))
  .digest('hex');
export function readKey(parts: unknown[]) {
  return createHash('sha256')
    .update(JSON.stringify([sourceVersion, ...parts]))
    .digest('hex');
}

/** A renewable database lease coalesces immutable reads across collector processes. */
export async function projectRead<T>(
  db: Store,
  run: Run,
  key: string,
  fetch: () => Promise<T>,
  complete: (v: T) => boolean,
  document = false,
): Promise<T> {
  const project = run.project;
  if (!project) return fetch();
  const token = randomUUID(),
    signal = readScope.getStore(),
    lifetime = 60_000;
  for (;;) {
    signal?.throwIfAborted();
    const [cached] = await db.rows(
      `SELECT COALESCE(d.data,h.data) AS data FROM project_history h LEFT JOIN project_documents d ON d.id=h.fact
      WHERE h.project=$1 AND h.key=$2`,
      [project, key],
    );
    if (cached) return JSON.parse(cached.data);
    const now = Date.now();
    const owned = await db.rows(
      `INSERT INTO project_fetches(project,key,token,expires) VALUES($1,$2,$3,$4)
      ON CONFLICT(project,key) DO UPDATE SET token=excluded.token,expires=excluded.expires
      WHERE project_fetches.expires<=$5 RETURNING token`,
      [project, key, token, now + lifetime, now],
    );
    if (owned.length) break;
    await delay(120, undefined, { signal });
  }
  const heartbeat = setInterval(() => {
    void db
      .rows('UPDATE project_fetches SET expires=$4 WHERE project=$1 AND key=$2 AND token=$3', [
        project,
        key,
        token,
        Date.now() + lifetime,
      ])
      .catch(() => {});
  }, lifetime / 3);
  heartbeat.unref();
  try {
    // The previous writer can publish between the initial read and lease acquisition.
    const [prior] = await db.rows(
      'SELECT COALESCE(d.data,h.data) AS data FROM project_history h LEFT JOIN project_documents d ON d.id=h.fact WHERE h.project=$1 AND h.key=$2',
      [project, key],
    );
    if (prior) return JSON.parse(prior.data);
    const value = await fetch();
    signal?.throwIfAborted();
    if (complete(value))
      await db.atomic(async (q) => {
        const lock = db.dialect === 'pg' ? ' FOR UPDATE' : '';
        if (
          !(await q.rows("SELECT id FROM runs WHERE id=$1 AND status<>'deleting'" + lock, [run.id]))
            .length ||
          !(
            await q.rows(
              'SELECT token FROM project_fetches WHERE project=$1 AND key=$2 AND token=$3' + lock,
              [project, key, token],
            )
          ).length
        )
          return;
        const data = JSON.stringify(value);
        const fact = document ? await internEvidence(q, project, data) : null;
        await q.rows(
          'INSERT INTO project_history(run,project,key,data,fact) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project,key) DO NOTHING',
          [run.id, project, key, fact ? '' : data, fact],
        );
      });
    return value;
  } finally {
    clearInterval(heartbeat);
    await db.rows('DELETE FROM project_fetches WHERE project=$1 AND key=$2 AND token=$3', [
      project,
      key,
      token,
    ]);
  }
}

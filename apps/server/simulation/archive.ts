import { collectScope, saveScope } from './capture.ts';
import { pauseScenario } from '../storage/capacity.ts';
import type { Conn } from '../db.ts';

const incomplete =
  'La version historique a dépassé le plafond avant la modification des preuves. Relancez une reconstitution sur les preuves disponibles.';

export async function freezeWhole(q: Conn, run: string, version: string) {
  await q.rows(
    "INSERT INTO sim_events(version,id,payload) SELECT $2,id,payload FROM event_records WHERE run=$1 AND kind IN ('transfer','bridge')",
    [run, version],
  );
  await q.rows(
    'INSERT INTO sim_receipts(version,chain,tx,data) SELECT $2,chain,tx,data FROM receipt_records WHERE run=$1',
    [run, version],
  );
  await q.rows(
    "INSERT INTO sim_gaps(version,node,reason) SELECT $2,node,reason FROM gaps WHERE run=$1 UNION SELECT $2,node,reason FROM jobs WHERE run=$1 AND state='limited'",
    [run, version],
  );
  await q.rows('UPDATE sim_versions SET frozen=1 WHERE id=$1', [version]);
}

// Legacy whole-case versions must be sealed before resuming collection. Scoped versions can
// capture concurrently while evidence grows, but must be sealed before a destructive change.
export async function freezePending(q: Conn, run: string, replacingEvidence = true) {
  for (const v of await q.rows(
    'SELECT id,frozen,coverage FROM sim_versions WHERE run=$1 AND frozen ' +
      (replacingEvidence ? 'IN (0,2)' : '=0'),
    [run],
  )) {
    await q.rows('SAVEPOINT seal_version');
    try {
      if (v.frozen === 2)
        await saveScope(q, v.id, await collectScope(q, run, v.id, JSON.parse(v.coverage)));
      else await freezeWhole(q, run, v.id);
      await q.rows('RELEASE SAVEPOINT seal_version');
    } catch (e) {
      if (!/storage\/(scenario|capacity)\//.test((e as Error).message)) throw e;
      await q.rows('ROLLBACK TO SAVEPOINT seal_version');
      await q.rows('RELEASE SAVEPOINT seal_version');
      for (const s of await q.rows('SELECT id FROM simulations WHERE version=$1', [v.id]))
        await pauseScenario(q, s.id);
      await q.rows('UPDATE sim_versions SET frozen=3 WHERE id=$1', [v.id]);
      await q.rows("UPDATE simulations SET error=$2 WHERE version=$1 AND status='paused'", [
        v.id,
        incomplete,
      ]);
    }
  }
}

export function requireCaptured(state: number) {
  if (state === 3) throw Object.assign(Error(incomplete), { statusCode: 409 });
}

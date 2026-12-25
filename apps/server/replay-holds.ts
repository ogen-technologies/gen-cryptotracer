import { settleManual } from './exploration.ts';
import type { FastifyInstance } from 'fastify';
import { replayPauseReason } from '../../packages/core/supervision.ts';
import { getRun, pauseRun, setStatus } from './store.ts';
import { ensureAvailable } from './storage/capacity.ts';
import { checkActiveLeases } from './job-leases.ts';
import type { Conn, Store } from './sql.ts';

const holdMs = 180_000;
type Action = 'acquire' | 'renew' | 'release' | 'expire';

/** Row locks serialize the first pause and last release across clients and console processes. */
export async function replayHold(
  db: Store,
  id: string,
  owner: string,
  action: Action,
  now = Date.now(),
) {
  let paused = false;
  async function transition(q: Conn) {
    const [run] = await q.rows(
      'SELECT status,reason,example FROM runs WHERE id=$1' +
        (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
      [id],
    );
    if (!run || run.example || run.status === 'deleting') return false;
    const automatic = run.status === 'paused' && run.reason === replayPauseReason;
    if (action === 'acquire') {
      if (!automatic && run.status !== 'running') return false;
      if (!automatic) {
        await q.rows('DELETE FROM replay_holds WHERE run=$1', [id]);
        await pauseRun(q, id, true);
        paused = true;
      }
      await q.rows(
        'INSERT INTO replay_holds(run,owner,expires) VALUES($1,$2,$3) ON CONFLICT(run,owner) DO UPDATE SET expires=excluded.expires',
        [id, owner, now + holdMs],
      );
      return true;
    }
    if (action === 'renew') {
      if (!automatic) return false;
      return (
        (
          await q.rows(
            'UPDATE replay_holds SET expires=$3 WHERE run=$1 AND owner=$2 RETURNING owner',
            [id, owner, now + holdMs],
          )
        ).length > 0
      );
    }
    const removed = await q.rows(
      action === 'expire'
        ? 'DELETE FROM replay_holds WHERE run=$1 AND expires<=$2 RETURNING owner'
        : 'DELETE FROM replay_holds WHERE run=$1 AND owner=$2 RETURNING owner',
      [id, action === 'expire' ? now : owner],
    );
    if (
      !removed.length ||
      !automatic ||
      (await q.rows('SELECT 1 FROM replay_holds WHERE run=$1 LIMIT 1', [id])).length
    )
      return false;
    try {
      await ensureAvailable(q, id);
    } catch (e) {
      // Quotas and maintenance still apply after the temporary pause.
      if (!(e as { statusCode?: number }).statusCode) throw e;
      await setStatus(q, id, 'paused', (e as Error).message);
      return false;
    }
    // A replay suspends the current queue. Preserve completed work, gap retries and manual grants.
    await q.rows(
      "UPDATE runs SET status='running',reason='',active_since=$2,last_activity=$2,revision=revision+1 WHERE id=$1",
      [id, now],
    );
    const current = await getRun(q, id, false);
    if (current?.options.explorationMode === 'manual') await settleManual(q, id);
    return false;
  }
  const result = await db.atomic(async (q) => {
    const held = await transition(q);
    // The calling tab can acknowledge the exact same revision as the worker and the case stream.
    if (action === 'acquire' || action === 'release') return { held, run: await getRun(q, id) };
    return { held };
  });
  if (paused) checkActiveLeases(db);
  return result;
}

export function replayHoldRoutes(api: FastifyInstance, db: Store, route: string) {
  api.post<{ Params: { id: string; owner: string; action: string } }>(
    route + '/replay-holds/:owner/:action',
    async (req, reply) => {
      const { id, owner, action } = req.params;
      if (
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(owner) ||
        !['acquire', 'renew', 'release'].includes(action)
      )
        return reply.code(400).send({ error: 'Commande de relecture invalide.' });
      return replayHold(db, id, owner, action as Action);
    },
  );
  let checking: Promise<void> | undefined;
  const sweep = () => {
    checking ??= db
      .rows('SELECT DISTINCT run FROM replay_holds WHERE expires<=$1', [Date.now()])
      .then(async (rows) => {
        for (const { run } of rows) await replayHold(db, run, '', 'expire');
      })
      .catch((e) => api.log.error(e))
      .finally(() => {
        checking = undefined;
      });
  };
  const timer = setInterval(sweep, 25_000);
  timer.unref();
  api.addHook('onReady', async () => {
    sweep();
    await checking;
  });
  api.addHook('onClose', async () => {
    clearInterval(timer);
    await checking;
  });
}

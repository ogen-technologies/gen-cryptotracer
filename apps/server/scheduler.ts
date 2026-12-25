import { dispatchWatch } from './branch-updates.ts';
import { allChains } from '../../packages/core/model.ts';
import type { Store } from './db.ts';
import { executeJob, type Adapters } from './engine.ts';
import { capacities, claimJobs, releaseClaims, type BlockedTasks } from './jobs.ts';
import { PendingReads } from './reads.ts';
import { integerSetting } from './adapters/transport.ts';
import { claimEnrichment } from './simulation/enrichment-store.ts';
import { collectEnrichment } from './simulation/enrich.ts';
import { claimAccount, collectAccount } from './profile-worker.ts';

interface SchedulerOptions {
  concurrency?: number;
  perChain?: number;
  pollMs?: number;
  signal?: AbortSignal;
  untilIdle?: boolean;
  onError?: (error: unknown) => void;
}

/** Refill on every completion. Network waits run outside the transactions that publish graph changes. */
export async function explore(db: Store, adapters: Adapters, options: SchedulerOptions = {}) {
  const concurrency = options.concurrency ?? integerSetting('TRACER_CONCURRENCY', 12, 1, 128);
  const perChain = options.perChain ?? integerSetting('TRACER_CHAIN_CONCURRENCY', 6, 1, 128);
  const {
    signal,
    untilIdle = false,
    pollMs = 650,
    onError = (e) => console.error('Erreur de collecte.', (e as Error).message),
  } = options;
  if (![concurrency, perChain, pollMs].every((n) => Number.isSafeInteger(n) && n >= 1))
    throw Error('Paramètres de collecte invalides.');
  const busy = capacities(0),
    cooldown = new Map<string, number>(),
    active = new Set<Promise<void>>(),
    reads = new PendingReads();
  const enrichmentProviders = Object.fromEntries(
    allChains.map((chain) => {
      const providers = adapters[chain]?.providers;
      const hosts = [
        ...new Set(
          ['history', 'detail', 'index', 'transaction', 'verify']
            .map((k) => providers?.[k])
            .filter((p): p is string => !!p),
        ),
      ];
      return [chain, hosts.length ? hosts : [chain]];
    }),
  );
  let wake: (() => void) | undefined,
    lastRun = '',
    revision = 0;
  let preferEnrichment = true;
  let preferProfile = true, profileActive = false;
  let nextWatchCheck = 0;
  function notify() {
    revision++;
    wake?.();
  }
  function wait(ms: number) {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });
  }
  function defer(origin: string, ms: number) {
    cooldown.set(origin, Math.max(cooldown.get(origin) || 0, Date.now() + ms));
  }
  signal?.addEventListener('abort', notify);
  try {
    while (!signal?.aborted) {
      const observed = revision,
        slots = capacities(0),
        now = Date.now(),
        blocked: BlockedTasks = {};
      for (const [origin, until] of cooldown) if (until <= now) cooldown.delete(origin);
      for (const chain of allChains) {
        slots[chain] = perChain - busy[chain];
        if (cooldown.size)
          blocked[chain] = Object.entries(adapters[chain].providers || {})
            .filter(([, origin]) => cooldown.has(origin))
            .map(([task]) => task);
      }
      let jobs;
      let claimedEnrichment = false;
      let claimedProfile = false;
      const takeProfile = async () => {
        if (profileActive || active.size >= concurrency) return;
        const ticket = await claimAccount(db, slots);
        if (!ticket) return;
        const chain = ticket.node.chain;
        claimedProfile = profileActive = true;
        busy[chain]++;
        slots[chain]--;
        const work = collectAccount(db, adapters[chain], ticket, signal)
          .catch(e => { if (!signal?.aborted) onError(e); })
          .finally(() => {
            active.delete(work);
            busy[chain]--;
            profileActive = false;
            notify();
          });
        active.add(work);
      };
      const takeEnrichment = async () => {
        const available = { ...slots };
        for (const chain of allChains)
          if (
            blocked[chain]?.some((t) => ['history', 'detail', 'index', 'transaction'].includes(t))
          )
            available[chain] = 0;
        const ticket = await claimEnrichment(
          db,
          available,
          concurrency - active.size,
          enrichmentProviders,
        );
        if (!ticket) return;
        const { chain, width } = ticket;
        // Each in-flight receipt occupies a real slot in both the process and per-chain budgets.
        busy[chain] += width;
        slots[chain] -= width;
        claimedEnrichment = true;
        const work = collectEnrichment(db, adapters[chain], ticket, reads, signal, defer).catch(
          onError,
        );
        for (let i = 0; i < width; i++) {
          const slot = work.finally(() => {
            active.delete(slot);
            busy[chain]--;
            notify();
          });
          active.add(slot);
        }
      };
      try {
        if (now >= nextWatchCheck) {
          nextWatchCheck = now + 5000;
          await dispatchWatch(db,now);
        }
        if (preferProfile) await takeProfile();
        if (preferEnrichment) await takeEnrichment();
        jobs = await claimJobs(db, concurrency - active.size, slots, lastRun, blocked);
        if (!preferEnrichment && !jobs.length) await takeEnrichment();
        if (!preferProfile && !jobs.length) await takeProfile();
        if (claimedProfile) preferProfile = false;
        else if (jobs.length || claimedEnrichment) preferProfile = true;
        if (claimedEnrichment) preferEnrichment = false;
        else if (jobs.length) preferEnrichment = true;
      } catch (e) {
        if (untilIdle) throw e;
        onError(e);
        if (!signal?.aborted) await wait(1500);
        continue;
      }
      if (signal?.aborted) {
        if (jobs.length) await releaseClaims(db, jobs[0].token);
        break;
      }
      for (const job of jobs) {
        lastRun = job.run;
        busy[job.chain]++;
        const work = executeJob(db, adapters, job, reads, defer, signal)
          .then(() => {}, onError)
          .finally(() => {
            busy[job.chain]--;
            active.delete(work);
            notify();
          });
        active.add(work);
      }
      if (signal?.aborted) break;
      if (jobs.length || claimedEnrichment || claimedProfile || observed !== revision) continue;
      if (untilIdle && !active.size) break;
      const nextQuota = Math.min(...cooldown.values()) - now;
      await wait(Math.max(1, Math.min(pollMs, nextQuota)));
    }
  } finally {
    signal?.removeEventListener('abort', notify);
    await Promise.all(active);
  }
}

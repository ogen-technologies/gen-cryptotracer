import type { Store } from './db.ts';
import { leaseMs, type Job } from './jobs.ts';

type Lease = { job: Job; controller: AbortController; expires: number };
const monitors = new WeakMap<Store, LeaseMonitor>();

// Workers and the API may use separate connections or processes. The committed lease
// is authoritative even when a pause and resume happen between consecutive checks.
class LeaseMonitor {
  leases = new Set<Lease>();
  private checking = false;
  private readonly timer: NodeJS.Timeout;
  private nextRenewal = Date.now() + leaseMs / 3;
  private readonly db: Store;

  constructor(db: Store) {
    this.db = db;
    this.timer = setInterval(() => void this.check(), 400);
  }
  remove(lease: Lease) {
    this.leases.delete(lease);
    if (!this.leases.size) {
      clearInterval(this.timer);
      monitors.delete(this.db);
    }
  }
  async check() {
    const now = Date.now();
    // Even a connection which never answers cannot extend a worker's ownership.
    for (const lease of this.leases) if (now >= lease.expires) lease.controller.abort();
    if (this.checking || !this.leases.size) return;
    this.checking = true;
    const batch = [...this.leases];
    const renew = now >= this.nextRenewal;
    const args: (string | number)[] = [];
    const values = batch.map(({ job }) => {
      const n = args.push(job.run, job.id, job.token);
      return '($' + (n - 2) + ',$' + (n - 1) + ',$' + n + ')';
    });
    const nowParameter = '$' + args.push(now);
    const wanted = `WITH wanted(run,id,token) AS (VALUES ${values.join(',')}), owned AS (
      SELECT j.run,j.id,j.token FROM wanted w
      JOIN jobs j ON (j.run,j.id,j.token)=(w.run,w.id,w.token)
      JOIN runs r ON r.id=j.run
      WHERE r.status='running' AND j.state='leased' AND j.wake>${nowParameter}) `;
    try {
      const rows = await this.db.rows(
        wanted +
          (renew
            ? 'UPDATE jobs SET wake=$' +
              args.push(now + leaseMs) +
              ' WHERE (run,id,token) IN (SELECT run,id,token FROM owned) RETURNING run,id,token'
            : 'SELECT run,id,token FROM owned'),
        args,
      );
      const owned = new Set(rows.map((r) => JSON.stringify([r.run, r.id, r.token])));
      for (const lease of batch) {
        const { job } = lease;
        if (!owned.has(JSON.stringify([job.run, job.id, job.token]))) lease.controller.abort();
        else if (renew) lease.expires = now + leaseMs;
      }
      if (renew) this.nextRenewal = now + leaseMs / 3;
    } catch {
      // Retry at the next check while the last confirmed lease is still valid.
    } finally {
      this.checking = false;
    }
  }
}

export function watchLease(db: Store, job: Job, shutdown?: AbortSignal) {
  let monitor = monitors.get(db);
  if (!monitor) {
    monitor = new LeaseMonitor(db);
    monitors.set(db, monitor);
  }
  const lease = { job, controller: new AbortController(), expires: job.wake };
  monitor.leases.add(lease);
  return {
    signal: shutdown
      ? AbortSignal.any([shutdown, lease.controller.signal])
      : lease.controller.signal,
    close: () => {
      monitor.remove(lease);
      lease.controller.abort();
    },
  };
}

// Wake a co-located worker after commit. Other processes observe the same change on their next check.
export function checkActiveLeases(db: Store) {
  void monitors.get(db)?.check();
}

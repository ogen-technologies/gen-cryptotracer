import { setTimeout as delay } from 'node:timers/promises';
import type { Conn } from '../sql.ts';
import type { Chain } from '../../../packages/core/model.ts';
import { SourceError } from './transport.ts';

export type Capability = 'blocks' | 'receipts' | 'history';

/** Shared across all roles using this database. Keys never include provider paths or API tokens. */
export class ProviderState {
  private readonly observed = new Map<string, number>();
  private readonly db: Conn;
  constructor(db: Conn) {
    this.db = db;
  }

  async before(origin: string, interval: number, signal?: AbortSignal) {
    for (;;) {
      signal?.throwIfAborted();
      const now = Date.now();
      if (interval) {
        const reserved = await this.db.rows(
          `INSERT INTO provider_limits(origin,next_start) VALUES($1,$2)
          ON CONFLICT(origin) DO UPDATE SET next_start=excluded.next_start
          WHERE provider_limits.next_start<=$3 AND provider_limits.retry_at<=$3 RETURNING origin`,
          [origin, now + interval, now],
        );
        if (reserved.length) return;
      }
      const [gate] = await this.db.rows(
        'SELECT retry_at,next_start FROM provider_limits WHERE origin=$1',
        [origin],
      );
      const retry = Number(gate?.retry_at ?? 0) - Date.now();
      if (retry > 0)
        throw new SourceError('Source en temporisation · ' + new URL(origin).host, retry, origin);
      if (!interval) return;
      await delay(Math.max(1, Number(gate?.next_start ?? 0) - Date.now()), undefined, { signal });
    }
  }
  async defer(origin: string, until: number) {
    await this.db.rows(
      `INSERT INTO provider_limits(origin,retry_at) VALUES($1,$2)
      ON CONFLICT(origin) DO UPDATE SET retry_at=excluded.retry_at WHERE provider_limits.retry_at<excluded.retry_at`,
      [origin, until],
    );
  }
  async success(chain: Chain, capability: Capability, origin: string) {
    const key = chain + '/' + capability + '/' + origin;
    const now = Date.now();
    if (now - (this.observed.get(key) ?? 0) < 15_000) return;
    this.observed.set(key, now);
    try {
      await this.db.rows(
        `INSERT INTO provider_observations(chain,capability,origin,success) VALUES($1,$2,$3,$4)
        ON CONFLICT(chain,capability,origin) DO UPDATE SET success=excluded.success
        WHERE provider_observations.success<excluded.success`,
        [chain, capability, origin, now],
      );
    } catch {
      this.observed.delete(key);
    } // Telemetry must not invalidate a verified receipt.
  }
}

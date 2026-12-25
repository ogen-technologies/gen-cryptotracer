import type { ProviderState } from './provider-state.ts';
import { tronscanTag } from '../../../packages/core/account-profile.ts';
export class SourceError extends Error {
  rpcCode?: number;
  status?: number;
  readonly retry: number;
  readonly origin?: string;
  constructor(message: string, retry = 0, origin?: string) {
    super(message);
    this.retry = retry;
    this.origin = origin;
  }
}

export function integerSetting(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(name + ' doit être compris entre ' + min + ' et ' + max + '.');
  return value;
}

interface Host {
  origin: string;
  active: number;
  ceiling: number;
  window: number;
  wins: number;
  failures: number;
  until: number;
  nextStart: number;
  interval: number;
}
interface Waiting {
  host: Host;
  start: () => void;
  reject: (reason: Error) => void;
}

/** Separate HTTP sockets from exploration slots. A limited origin never occupies an idle socket. */
export class ProviderPool {
  shared?: ProviderState;
  private readonly hosts = new Map<string, Host>();
  private readonly waiting: Waiting[] = [];
  private active = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly total: number;
  private readonly perHost: number;
  private readonly tronInterval: number;
  constructor(
    total = integerSetting('TRACER_HTTP_CONCURRENCY', 12, 1, 128),
    perHost = integerSetting('TRACER_HOST_CONCURRENCY', 4, 1, 64),
    tronInterval = integerSetting(
      'TRON_REQUEST_INTERVAL_MS',
      process.env.TRONGRID_API_KEY ? 80 : 1000,
      0,
      60000,
    ),
  ) {
    this.total = total;
    this.perHost = perHost;
    this.tronInterval = tronInterval;
  }
  private host(url: string) {
    const { origin, hostname } = new URL(url);
    let host = this.hosts.get(origin);
    if (!host) {
      const tron = hostname === 'api.trongrid.io';
      const scan = hostname === tronscanTag.source;
      const limited = (tron && !process.env.TRONGRID_API_KEY) || (scan && !process.env.TRONSCAN_API_KEY);
      const ceiling = limited ? 1 : this.perHost;
      host = {
        origin,
        active: 0,
        ceiling,
        window: ceiling,
        wins: 0,
        failures: 0,
        until: 0,
        nextStart: 0,
        interval: tron ? this.tronInterval : scan ? (limited ? 1000 : 80) : 0,
      };
      this.hosts.set(origin, host);
    }
    return host;
  }
  defer(url: string, message: string, delay: number) {
    if (!delay) return new SourceError(message);
    const host = this.host(url),
      now = Date.now();
    if (host.until <= now) {
      host.window = Math.max(1, Math.floor(host.window / 2));
      host.wins = 0;
      host.failures = Math.min(6, host.failures + 1);
    }
    host.until = Math.max(
      host.until,
      now + Math.max(delay, Math.min(120000, 5000 * 2 ** (host.failures - 1))),
    );
    this.pump();
    return new SourceError(message, host.until - now, host.origin);
  }
  run<T>(url: string, read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const host = this.host(url);
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.waiting.indexOf(item);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(signal!.reason);
        this.pump();
      };
      const detach = () => signal?.removeEventListener('abort', abort);
      const item: Waiting = {
        host,
        reject: (error) => {
          detach();
          reject(error);
        },
        start: () => {
          detach();
          this.active++;
          host.active++;
          host.nextStart = Date.now() + host.interval;
          Promise.resolve()
            .then(async () => {
              await this.shared?.before(host.origin, host.interval, signal);
              signal?.throwIfAborted();
              try { return await read(); }
              catch (e) {
                if (e instanceof SourceError && e.retry && e.origin === host.origin)
                  await this.shared?.defer(host.origin, host.until);
                throw e;
              }
            })
            .then((value) => {
              if (host.until <= Date.now() && ++host.wins >= host.window) {
                host.window = Math.min(host.ceiling, host.window + 1);
                host.wins = 0;
                host.failures = 0;
              }
              resolve(value);
            }, reject)
            .finally(() => {
              host.active--;
              this.active--;
              this.pump();
            });
        },
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.waiting.push(item);
      this.pump();
    });
  }
  private pump() {
    clearTimeout(this.timer);
    const now = Date.now();
    let next = Infinity;
    for (let i = 0; i < this.waiting.length;) {
      const item = this.waiting[i],
        host = item.host;
      if (host.until > now) {
        this.waiting.splice(i, 1);
        item.reject(
          new SourceError(
            'Source en temporisation · ' + new URL(host.origin).host,
            host.until - now,
            host.origin,
          ),
        );
        continue;
      }
      if (this.active >= this.total || host.active >= host.window) {
        i++;
        continue;
      }
      if (host.nextStart > now) {
        next = Math.min(next, host.nextStart);
        i++;
        continue;
      }
      this.waiting.splice(i, 1);
      item.start();
    }
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.pump(), Math.max(1, next - now));
  }
}

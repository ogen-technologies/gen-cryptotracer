import { AsyncLocalStorage } from 'node:async_hooks';

// All adapter requests, including nested RPCs, inherit the cancellation of their owner.
export const readScope = new AsyncLocalStorage<AbortSignal>();
export function waitForRead<T>(
  result: Promise<T>,
  signal = readScope.getStore(),
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      onAbort?.();
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    result.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Share only concurrent reads. Their transport survives as long as a caller needs the result. */
export class PendingReads {
  private readonly pending = new Map<
    string,
    { result: Promise<unknown>; callers: number; owner: AbortController }
  >();

  async get<T>(key: string, fetch: () => Promise<T>): Promise<T> {
    const read = this.acquire(key, fetch);
    return read.result.finally(read.release);
  }
  /** A receipt stays shared until its database transaction has published it. */
  acquire<T>(key: string, fetch: () => Promise<T>) {
    const caller = readScope.getStore();
    caller?.throwIfAborted();
    let entry = this.pending.get(key);
    if (!entry) {
      const owner = new AbortController();
      const result = readScope.run(owner.signal, () =>
        Promise.resolve().then(() => {
          owner.signal.throwIfAborted();
          return fetch();
        }),
      );
      entry = { result, callers: 0, owner };
      this.pending.set(key, entry);
    }
    entry.callers++;
    const shared = entry;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--shared.callers === 0) {
        this.pending.delete(key);
        shared.owner.abort();
      }
    };
    return { result: waitForRead(shared.result as Promise<T>, caller, release), release };
  }
}

/** Reuse compact, verified artifacts addressed by block hash. Height lookups remain live. */
export class ImmutableBlockReads<T> {
  private readonly pending = new PendingReads();
  private readonly entries = new Map<string,{ value:T; units:number }>();
  private readonly size: (value:T) => number;
  private units = 0;
  constructor(size: (value:T) => number = () => 1) { this.size = size; }

  forget(hash: string) {
    const entry = this.entries.get(hash);
    if (entry) {
      this.entries.delete(hash);
      this.units -= entry.units;
    }
  }
  async get(hash: string, fetch: () => Promise<T>) {
    readScope.getStore()?.throwIfAborted();
    const hit = this.entries.get(hash);
    if (hit) {
      this.entries.delete(hash);
      this.entries.set(hash,hit);
      return hit.value;
    }
    return this.pending.get(hash, async () => {
      const value = await fetch();
      readScope.getStore()?.throwIfAborted();
      const units = Math.max(1,this.size(value));
      if (units > 65_536) return value;
      while (this.entries.size >= 128 || this.units + units > 65_536) {
        this.forget(this.entries.keys().next().value!);
      }
      this.entries.set(hash,{value,units});
      this.units += units;
      return value;
    });
  }
}

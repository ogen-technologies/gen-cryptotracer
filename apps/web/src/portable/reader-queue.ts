// A file has one synchronous SQLite connection. Drop obsolete reads before they reach it.
export function createReaderQueue(send: (message: object) => void) {
  type Entry = { message: object; finish: (error?: Error, value?: unknown) => void };
  const pending = new Map<number, Entry>();
  let sequence = 0, running: number | undefined, closed = false;
  function dispatch() {
    if (closed || running !== undefined) return;
    const next = pending.entries().next().value;
    if (!next) return;
    const [id, entry] = next;
    running = id;
    try { send({ ...entry.message, id }); }
    catch (error) { complete(id, error as Error); }
  }
  function complete(id: number, error?: Error, value?: unknown) {
    if (running !== id) return;
    running = undefined;
    pending.get(id)?.finish(error, value);
    dispatch();
  }
  function read<T>(message: object, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      if (closed || signal?.aborted) { reject(new DOMException('Lecture annulée', 'AbortError')); return; }
      const id = ++sequence;
      const abort = () => finish(new DOMException('Lecture annulée', 'AbortError'));
      const finish = (error?: Error, value?: unknown) => {
        pending.delete(id);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value as T);
      };
      pending.set(id, { message, finish });
      signal?.addEventListener('abort', abort, { once: true });
      dispatch();
    });
  }
  return { read, complete, close(reason: string) {
    closed = true;
    for (const entry of pending.values()) entry.finish(Error(reason));
  } };
}

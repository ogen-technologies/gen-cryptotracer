import type { FlowMoment, ReplayChunk } from '../../../../../packages/core/flow-time.ts';
import type { ResourceReader } from './actions/observe.action.ts';

export async function receiveReplay(
  path: string,
  signal: AbortSignal,
  receive: (part: ReplayChunk) => void,
  offline?: ResourceReader,
) {
  if (offline) {
    const [base, search] = path.split('?'),
      params = new URLSearchParams(search);
    let next: [number, string] | undefined,
      first = true;
    do {
      signal.throwIfAborted();
      if (next) params.set('cursor', JSON.stringify(next));
      const data = await offline<{
        revision: number;
        moments: FlowMoment[];
        next?: [number, string];
      }>(base.replace(/\/replay$/, '/timeline') + '?' + params, signal);
      signal.throwIfAborted();
      if (first) {
        receive({ revision: data.revision });
        first = false;
      }
      receive({ moments: data.moments });
      next = data.next;
    } while (next);
    receive({ done: true });
    return;
  }
  return receiveStream(path, signal, receive);
}

export async function receiveStream<T extends object>(path: string, signal: AbortSignal, receive: (part: T) => void) {
  const response = await fetch('/api/v1' + path, { signal });
  if (!response.ok || !response.body) throw Error('Lecture de la carte interrompue.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '',
    done = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const part = JSON.parse(buffer.slice(0, end)) as T;
        buffer = buffer.slice(end + 1);
        receive(part);
        if ('done' in part) done = true;
      }
    }
    if (!done || buffer) throw Error('Lecture de la carte interrompue.');
  } finally {
    reader.releaseLock();
  }
}

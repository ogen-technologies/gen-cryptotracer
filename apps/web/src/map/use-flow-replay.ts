import { onScopeDispose, proxyRefs, shallowRef, watch } from 'vue';
import type { createReplayHold } from './replay-hold.ts';
import type { ReplayChunk, ReplayHeader, ReplayLeg, ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import type { FlowPeriod } from '../../../../packages/core/flows.ts';
import {
  translateClock,
  momentTypes,
  upperBound,
  type ReplayIndex,
  type ReplayLink,
  type MomentInfo,
} from './replay-index.ts';

interface Options {
  hold?: ReturnType<typeof createReplayHold>;
  worker: () => Worker;
  read: (path: string, signal: AbortSignal, receive: (part: ReplayChunk) => void) => Promise<void>;
  header: (value: ReplayHeader) => void;
  scope: (
    signal: AbortSignal,
  ) => Promise<{ links: ReplayLink[]; nodes: number; transactionNodes: [string, number][] }>;
  release: () => void;
  onProof: (id: string, leg: ReplayLeg) => void;
}
export function useFlowReplay(options: Options) {
  const phase = shallowRef<'idle' | 'loading' | 'ready'>('idle'),
    index = shallowRef<ReplayIndex>();
  const playing = shallowRef(false),
    compact = shallowRef(false),
    speed = shallowRef(1);
  const at = shallowRef(0),
    count = shallowRef(0),
    error = shallowRef(''),
    generation = shallowRef(0);
  const detail = shallowRef<MomentInfo>();
  const origin = shallowRef<ReplayOrigin>();
  watch(count, (n) => {
    detail.value = undefined;
    if (n > 0) worker?.postMessage({ replay: 'detail', at: n - 1 });
  });
  let worker: Worker | undefined, controller: AbortController | undefined;
  let frame = 0,
    last = 0,
    elapsed = 0;
  let playAttempt = 0;
  function pause() {
    playAttempt++;
    playing.value = false;
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function clearSession() {
    pause();
    controller?.abort();
    controller = undefined;
    worker?.terminate();
    worker = undefined;
    index.value = undefined;
    phase.value = 'idle';
    count.value = 0;
    origin.value = undefined;
    detail.value = undefined;
    error.value = '';
  }
  function stop() {
    clearSession();
    options.hold?.release();
    options.release();
  }
  function fail(e: Error) {
    stop();
    error.value = e.message || 'Lecture de la carte interrompue.';
  }
  function position(time: number) {
    const data = index.value;
    if (!data) return;
    at.value = Math.max(data.from, Math.min(data.to, time));
    count.value = upperBound(data.times, at.value);
  }
  function afterScrub(atEnd: boolean) {
    generation.value++;
    if (atEnd) {
      options.hold?.release();
    } else {
      const attempt = playAttempt;
      void options.hold?.acquire().catch((e: Error) => {
        if (attempt === playAttempt) fail(e);
      });
    }
  }
  function seek(time: number) {
    pause();
    position(time);
    if (origin.value && index.value && time <= index.value.from) count.value = 1;
    if (index.value) afterScrub(count.value === index.value.times.length && at.value >= index.value.to);
  }
  function step(direction: number) {
    const data = index.value;
    if (!data?.times.length) return;
    pause();
    count.value = Math.max(origin.value ? 1 : 0, Math.min(data.times.length, count.value + direction));
    at.value = count.value ? data.times[count.value - 1] : data.from;
    afterScrub(count.value === data.times.length);
  }
  function clock(now: number) {
    const data = index.value;
    if (!playing.value || !data) return;
    if (now < last) {
      frame = requestAnimationFrame(clock);
      return;
    }
    elapsed += (now - last) * speed.value * data.rate;
    last = now;
    if (elapsed >= data.rate * 64 || now - lastPaint >= 80) {
      const current = at.value;
      const next = compact.value
        ? translateClock(data, translateClock(data, current, true) + elapsed, false)
        : current + elapsed;
      position(next);
      elapsed = 0;
      lastPaint = now;
      if (at.value >= data.to) {
        pause();
        options.hold?.release();
        return;
      }
    }
    frame = requestAnimationFrame(clock);
  }
  let lastPaint = 0;
  async function play() {
    const data = index.value;
    if (!data?.times.length) return;
    if (playing.value) return pause();
    const attempt = ++playAttempt;
    try {
      await options.hold?.acquire();
    } catch (e) {
      if (attempt === playAttempt) fail(e as Error);
      return;
    }
    if (attempt !== playAttempt || data !== index.value) return;
    if (at.value >= data.to && count.value === data.times.length) {
      at.value = data.from;
      count.value = origin.value ? 1 : 0;
      generation.value++;
    }
    if (origin.value && data.times.length === 1 && data.from === data.to) {
      count.value = 1;
      options.hold?.release();
      return;
    }
    // Let the selected movement register visually, including when its neighbours share its timestamp.
    last = lastPaint = performance.now() + (origin.value && count.value === 1 && at.value === data.from ? 700 : 0);
    elapsed = 0;
    playing.value = true;
    frame = requestAnimationFrame(clock);
  }
  async function start(path: string, period?: FlowPeriod, anchor?: ReplayOrigin) {
    clearSession();
    generation.value++;
    origin.value = anchor;
    phase.value = 'loading';
    const current = new AbortController();
    controller = current;
    try {
      await options.hold?.acquire();
      current.signal.throwIfAborted();
      const w = options.worker();
      worker = w;
      w.onerror = () => {
        if (!current.signal.aborted) fail(Error('Lecture de la carte interrompue.'));
      };
      w.onmessage = ({
        data,
      }: MessageEvent<{
        index?: ReplayIndex;
        proof?: string;
        detail?: MomentInfo;
        at?: number;
      }>) => {
        if (current.signal.aborted) return;
        if (data.detail) {
          if (data.at === count.value - 1) detail.value = data.detail;
          return;
        }
        if (data.proof) {
          const type = index.value?.types[data.at ?? -1];
          options.onProof(data.proof, type !== undefined && momentTypes[type] === 'arrival' ? 'arrival' : 'source');
          return;
        }
        if (!data.index) return;
        if (anchor && !data.index.times.length)
          return fail(Error('Aucun mouvement daté de cette sélection dans la vue. Vérifiez la période, le spectre et les filtres de flux.'));
        index.value = data.index;
        count.value = anchor ? 1 : 0;
        at.value = data.index.from;
        phase.value = 'ready';
        if (data.index.times.length) void play();
        else options.hold?.release();
      };
      await options.read(path, current.signal, (part) => {
        current.signal.throwIfAborted();
        if ('revision' in part) options.header(part);
        if ('moments' in part) w.postMessage({ replay: 'append', moments: part.moments });
      });
      const scope = await options.scope(current.signal);
      current.signal.throwIfAborted();
      w.postMessage({ replay: 'build', ...scope, period, origin: anchor });
    } catch (e) {
      if (!current.signal.aborted) fail(e as Error);
    }
  }
  function proof(i = count.value - 1) {
    if (i < 0 || !index.value || i >= index.value.times.length) return;
    pause();
    worker?.postMessage({ replay: 'proof', at: i });
  }
  const visibility = () => {
    if (document.hidden) pause();
    else options.hold?.verify();
  };
  const exitPage = () => {
    options.hold?.release(true);
    stop();
  };
  window.addEventListener('pagehide', exitPage);
  document.addEventListener('visibilitychange', visibility);
  onScopeDispose(() => {
    stop();
    window.removeEventListener('pagehide', exitPage);
    document.removeEventListener('visibilitychange', visibility);
  });
  return proxyRefs({
    collectionPaused: options.hold?.held,
    phase,
    index,
    origin,
    detail,
    at,
    count,
    playing,
    speed,
    compact,
    error,
    generation,
    start,
    stop,
    pause,
    play,
    step,
    seek,
    proof,
  });
}

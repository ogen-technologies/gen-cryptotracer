import { shallowRef } from 'vue';

type Command = (
  token: string,
  action: 'acquire' | 'renew' | 'release',
) => Promise<{ held: boolean }>;

function playerToken() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** Ownership follows a player instance. Late replies can only release their own reservation. */
export function createReplayHold(command: Command, onPageExit: (token: string) => void) {
  const held = shallowRef(false);
  type Session = { token: string; checked: number; held?: boolean; pending?: Promise<void> };
  let current: Session | undefined;
  let heartbeat: ReturnType<typeof setTimeout>;
  function confirm(session: Session) {
    if (session.pending) return session.pending;
    clearTimeout(heartbeat);
    session.pending = (async () => {
      let state = await command(session.token, session.held ? 'renew' : 'acquire');
      if (current !== session) return;
      // The server can reclaim a sleeping tab. Recover the pause if collection actually resumed.
      if (session.held && !state.held) state = await command(session.token, 'acquire');
      if (current !== session) return;
      held.value = session.held = state.held;
      session.checked = Date.now();
    })().finally(() => {
      session.pending = undefined;
      if (current === session && session.held) heartbeat = setTimeout(verify, 25_000);
    });
    return session.pending;
  }
  function verify() {
    if (current?.held)
      return confirm(current).catch(() => {
        /* The next heartbeat will retry. */
      });
  }
  function acquire() {
    current ??= { token: playerToken(), checked: 0 };
    if (current.pending) return current.pending;
    if (current.held === false || Date.now() - current.checked < 60_000) return Promise.resolve();
    return confirm(current);
  }
  function release(leaving = false) {
    const session = current;
    if (!session) return;
    if (leaving) {
      try {
        onPageExit(session.token);
      } catch {
        /* The lease also expires on the server. */
      }
    }
    current = undefined;
    clearTimeout(heartbeat);
    held.value = false;
    // Do not race a release ahead of an acquire that is already on its way to the server.
    return (session.pending ?? Promise.resolve())
      .catch(() => {})
      .then(() => command(session.token, 'release'))
      .catch(() => {
        // The server also releases abandoned owners after their last heartbeat.
      });
  }
  return { held, acquire, release, verify };
}

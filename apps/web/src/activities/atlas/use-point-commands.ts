import { onScopeDispose, shallowReactive, watch } from 'vue';
import type { ExplorationMode, Options, Run } from '../../../../../packages/core/model.ts';
import type { useDossiers } from './composables.ts';

type Service = Pick<ReturnType<typeof useDossiers>, 'control' | 'setMode' | 'load'>;
type Action = Parameters<Service['control']>[1];
type Request =
  { action: 'mode'; mode: ExplorationMode } | { action: Action; options?: Partial<Options> };
export type PointFeedback = {
  pending: boolean;
  message: string;
  error?: boolean;
  mode?: ExplorationMode;
};
export type PointCommands = ReadonlyMap<string, PointFeedback>;

const saving = {
  pause: 'Mise en pause…',
  resume: 'Reprise en cours…',
  recheck: 'Revérification en cours…',
  limits: 'Enregistrement des limites…',
  mode: 'Enregistrement du mode…',
};

const unknownResult = 'Confirmation impossible. Vérifiez la connexion puis réessayez.';
const currentMode = (run: Run) => run.options.explorationMode ?? 'auto';

// Each request owns its cancellation signal and feedback. Keep only the
// in-flight operations and short-lived confirmations for this project.
export function usePointCommands(
  service: Service,
  points: () => Run[],
  publish: (result: Run) => void,
  deadlines = { write: 8000, read: 3000 },
) {
  const commands = shallowReactive(new Map<string, PointFeedback>());
  const pending = new Map<
    string,
    { controller: AbortController; revision: number; mode?: ExplorationMode }
  >();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function clear(id: string) {
    const operation = pending.get(id);
    pending.delete(id);
    operation?.controller.abort();
    clearTimeout(timers.get(id));
    timers.delete(id);
    commands.delete(id);
  }
  function confirmed(id: string, mode?: ExplorationMode) {
    clear(id);
    if (!mode) return;
    commands.set(id, { pending: false, mode, message: 'Mode enregistré' });
    timers.set(
      id,
      setTimeout(() => clear(id), 3500),
    );
  }
  watch(points, (next) => {
    if (!commands.size) return;
    const visible = new Map(next.map((point) => [point.id, point]));
    for (const [id, state] of commands) {
      const point = visible.get(id);
      if (!point) {
        clear(id);
        continue;
      }
      const operation = pending.get(id);
      if (
        operation?.mode &&
        point.revision > operation.revision &&
        currentMode(point) === operation.mode
      )
        confirmed(id, operation.mode);
      else if (!operation && state.mode) {
        const applied = currentMode(point) === state.mode;
        if (state.error ? applied : !applied) clear(id);
      }
    }
  });
  onScopeDispose(() => {
    for (const id of commands.keys()) clear(id);
  });

  async function send(point: Run, request: Request) {
    const id = point.id,
      path = '/runs/' + id;
    const mode = request.action === 'mode' ? request.mode : undefined;
    if (pending.has(id) || mode === currentMode(point)) return false;
    clear(id);
    const controller = new AbortController();
    const operation = { controller, revision: point.revision, mode };
    const owns = () => pending.get(id) === operation;
    pending.set(id, operation);
    commands.set(id, { pending: true, mode, message: saving[request.action] });

    async function bounded(ms: number, work: (signal: AbortSignal) => Promise<Run>) {
      const timeout = new AbortController();
      const signal = AbortSignal.any([controller.signal, timeout.signal]);
      const timer = setTimeout(() => timeout.abort(), ms);
      try {
        const result = await Promise.race([
          work(signal),
          new Promise<never>((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          ),
        ]);
        if (
          result.id !== id ||
          result.project !== point.project ||
          result.revision < point.revision
        )
          throw Error('Dossier illisible.');
        return result;
      } finally {
        clearTimeout(timer);
      }
    }

    try {
      let result: Run;
      try {
        result = await bounded(deadlines.write, (signal) =>
          request.action === 'mode'
            ? service.setMode(path, request.mode, currentMode(point), signal)
            : service.control(path, request.action, request.options, signal),
        );
      } catch (error) {
        if (!owns()) return false;
        const status = (error as { status?: number }).status;
        if (status && status < 500 && status !== 409) throw error;
        // A timeout does not imply a rollback. A read or a newer live event
        // can confirm the write. Never replay a POST in the background.
        commands.set(id, { pending: true, mode, message: 'Vérification de la commande…' });
        try {
          result = await bounded(deadlines.read, (signal) => service.load(path, signal));
        } catch {
          throw status ? error : Error(unknownResult);
        }
        if (!owns()) return false;
        const applied = mode
          ? currentMode(result) === mode
          : request.action === 'pause'
            ? result.status === 'paused'
            : request.action === 'resume' && !request.options && result.status === 'running';
        if (!applied) {
          publish(result);
          throw status ? error : Error(unknownResult);
        }
      }
      if (!owns()) return false;
      publish(result);
      const latest = points().find((p) => p.id === id);
      if (
        mode &&
        currentMode(latest && latest.revision >= result.revision ? latest : result) !== mode
      )
        throw Error('Le mode a changé. Vérifiez la commande.');
      confirmed(id, mode);
      return true;
    } catch (error) {
      if (!owns()) return false;
      pending.delete(id);
      commands.set(id, {
        pending: false,
        mode,
        error: true,
        message: (error as Error).message || unknownResult,
      });
      if (request.action !== 'mode' && request.options) throw error;
      return false;
    }
  }
  return { commands, send, clear };
}

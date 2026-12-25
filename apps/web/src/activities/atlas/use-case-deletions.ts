import { shallowRef, watch, type Ref } from 'vue';
import type { CaseDeletion } from '../../../../../packages/core/case-deletion.ts';
import { useDossiers } from './composables.ts';

type Target = Pick<CaseDeletion, 'id' | 'name' | 'example' | 'project'>;
type Entry = Target & {
  phase: CaseDeletion['phase'] | 'sending' | 'unconfirmed' | 'done';
  removed: number;
  section?: CaseDeletion['section'];
  tablePercent?: number;
};
export type DeletionEntry = Entry;
export const deletionLabels: Record<Entry['phase'] | NonNullable<Entry['section']>, string> = {
  sending: 'Envoi de la demande…',
  unconfirmed: 'Demande non confirmée. Vérifiez la connexion et réessayez.',
  queued: 'Suppression programmée',
  data: 'Suppression des données…',
  evidence: 'Suppression des relations et des reçus…',
  jobs: 'Suppression des tâches de collecte…',
  scenarios: 'Suppression des scénarios…',
  results: 'Suppression des résultats de scénarios…',
  examples: 'Suppression des exemples de scénarios…',
  map: 'Nettoyage des index de la carte…',
  nodes: 'Suppression des nœuds…',
  files: 'Nettoyage des exports…',
  retrying: 'Nouvelle tentative automatique…',
  failed: 'Nettoyage interrompu. Réessayez la suppression.',
  done: 'Dossier supprimé.',
};

export function useCaseDeletions(visible: Readonly<Ref<boolean>>, refreshCases: () => void) {
  const dossiers = useDossiers();
  const entries = shallowRef<Entry[]>([]);
  const revision = shallowRef(0);
  const unavailable = shallowRef(false);
  function put(entry: Entry) {
    entries.value = [entry, ...entries.value.filter(other => other.id !== entry.id)];
  }
  function dismiss(id: string) {
    entries.value = entries.value.filter(entry => entry.id !== id);
  }
  async function submit(target: Target) {
    const previous = entries.value.find(e => e.id === target.id);
    if (previous?.phase === 'sending') return false;
    const row = { project:target.project, id: target.id, name: target.name, example: target.example, removed: previous?.removed ?? 0 };
    put({ ...row, phase: 'sending' });
    revision.value++;
    try {
      await dossiers.remove(target.id);
      put({ ...row, phase: 'queued' });
      return true;
    } catch {
      put({ ...row, phase: 'unconfirmed' });
      return false;
    } finally {
      revision.value++;
      refreshCases();
    }
  }
  watch([visible, revision], ([open], _, onCleanup) => {
    if (!open) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    onCleanup(() => { stop.abort(); clearTimeout(timer); });
    async function read() {
      try {
        const jobs = await dossiers.deletions(stop.signal);
        if (stop.signal.aborted) return;
        const server = new Map(jobs.map(job => [job.id, job]));
        let finished = false;
        const local = entries.value.filter(entry => !server.has(entry.id)).map(entry => {
          if (['sending', 'unconfirmed', 'done'].includes(entry.phase)) return entry;
          finished = true;
          return { ...entry, phase: 'done' as const };
        });
        entries.value = [...jobs, ...local];
        unavailable.value = false;
        if (finished) refreshCases();
        if (!jobs.some(job => job.phase !== 'failed') && !local.some(entry => entry.phase === 'sending')) return;
      } catch {
        if (stop.signal.aborted) return;
        unavailable.value = true;
      }
      timer = setTimeout(read, unavailable.value ? 3000 : 800);
    }
    void read();
  }, { immediate: true });
  return { entries, unavailable, submit, dismiss };
}

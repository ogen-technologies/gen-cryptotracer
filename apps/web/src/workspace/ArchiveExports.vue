<script setup lang="ts">
import { computed, shallowRef, watch, onMounted } from 'vue';
import { api, number } from '../api.ts';

import { type ArchiveKind, type ExportJob } from '../../../../packages/core/archive.ts';
import { useTransmissions, useAtlasServices } from '../providers/composables.ts';
const { readCaseView } = useAtlasServices().views;
const transmissions = useTransmissions();
const { id, project, points, privateData, selection } = defineProps<{
  id: string;
  project?: string;
  points?: string[];
  selection?: {folders?:string[]; wholeMap:boolean};
  privateData?: boolean;
}>();
const path = computed(() => selection ? '/projects/'+project+'/exports' : '/runs/' + id + '/exports');
const kind = shallowRef<ArchiveKind>('transmission');
const notes = shallowRef(false);
const jobs = shallowRef<ExportJob[]>([]);
const busy = shallowRef(false);
const error = shallowRef('');
const revision = shallowRef(0);
const checking = shallowRef(false);
const listError = shallowRef('');

onMounted(() => {
  watch(
    [() => path.value, () => revision.value],
    (_next, _previous, onCleanup) => {
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      listError.value = '';
      async function load() {
        try {
          const records = await transmissions.list(path.value, abort.signal);
          if (abort.signal.aborted) return;
          jobs.value = records;
          checking.value = false;
          listError.value = '';
          if (records.some((j) => j.state === 'preparing')) timer = setTimeout(load, 750);
        } catch (e) {
          if (!abort.signal.aborted) listError.value = (e as Error).message;
        }
      }
      void load();
      onCleanup(() => {
        abort.abort();
        clearTimeout(timer);
      });
    },
    { immediate: true, flush: 'post' },
  );
});

async function act(job?: ExportJob) {
  if (busy.value || checking.value) return;
  const owner = path.value;
  busy.value = true;
  error.value = '';
  try {
    if (job) await transmissions.remove(path.value, job.id);
    else
      await transmissions.create(
        path.value,
        kind.value,
        points || selection ? !!privateData : notes.value,
        readCaseView(project ?? id),
        points, selection,
      );
    if (path.value === owner) revision.value++;
  } catch (e) {
    if (path.value !== owner) return;
    error.value = (e as Error).message;
    const reason = e as { kind?: string; status?: number };
    if (['transport', 'timeout', 'response-validation', 'response-adapter'].includes(reason.kind ?? '') || (reason.status ?? 0) >= 500) {
      checking.value = true;
      revision.value++;
    }
  } finally {
    busy.value = false;
  }
}
const steps: Record<string, string> = {
  runs: 'Réglages du dossier',
  nodes: 'Nœuds',
  events: 'Relations',
  notes: 'Notes',
  highlights: 'Repères',
  node_tags: 'Étiquettes du calque',
  receipts: 'Reçus',
  jobs: 'Frontière de collecte',
  gaps: 'Lacunes',
  sim_versions: 'Versions des simulations',
  sim_events: 'Preuves archivées',
  sim_receipts: 'Reçus archivés',
  sim_gaps: 'Couverture archivée',
  simulations: 'Simulations',
  sim_work: 'Points de reprise',
  sim_results: 'Résultats',
  sim_examples: 'Répartitions',
  sim_ranges: 'Destinations',
};
</script>

<template>
  <section class="archive-export">
    <label>
      {{ $t('Usage du fichier') }}
      <select
        :value="kind"
        @change="(e) => (kind = (e.target as HTMLSelectElement).value as ArchiveKind)"
      >
        <option value="transmission">{{ $t('Transmettre aux enquêteurs') }}</option>
        <option value="backup">{{ $t('Sauvegarder le travail') }}</option>
      </select>
    </label>
    <template v-if="kind === 'transmission'">
      <p>
        {{ $t('Le destinataire ouvre l’Atlas et les preuves hors ligne. Au-delà de 64 Mio de données, il extrait le ZIP et ouvre Ouvrir.html.') }}
      </p>
      <label v-if="!points && !selection">
        <input
          type="checkbox"
          :checked="notes"
          @change="(e) => (notes = (e.target as HTMLInputElement).checked)"
        />
        {{ $t('Inclure mes notes privées, repères et étiquettes') }}
      </label>
    </template>
    <p v-else>
      {{ $t(selection ? 'La sauvegarde restaure la carte, les dossiers sélectionnés et leurs calculs. Les collectes reprennent sur demande.' : points ? 'La sauvegarde restaure les points et leurs files de collecte en pause.' : 'La sauvegarde inclut les notes, les repères, les étiquettes et les points de reprise. Elle se restaure dans un nouveau dossier en pause.') }}
    </p>
    <button class="primary primary-button" :disabled="busy || checking || points?.length===0 || (selection && !selection.wholeMap && !selection.folders?.length)" @click="void act()">
      {{ $t('Préparer') }} {{ kind === 'transmission' ? $t('la transmission') : $t('la sauvegarde') }}
    </button>
    <p v-if="checking && !listError" role="status">{{ $t('Vérification des préparations en cours…') }}</p>
    <p v-if="listError" role="alert">{{ $message(listError) }} <button class="secondary small-button" @click="revision++">{{ $t('Actualiser') }}</button></p>
    <p v-if="error" role="alert">{{ $message(error) }}</p>
    <section v-for="j in jobs" :key="j.id" class="archive-job">
      <strong>{{ j.kind === 'backup' ? $t('Sauvegarde') : $t('Transmission') }}</strong>
      <template v-if="j.state === 'preparing'">
        <span role="status">
          {{ $message(steps[j.phase] ?? j.phase) }} · {{ number(j.rows) }} {{ $t('lignes ·') }}
          {{ number(j.bytes) }} {{ $t('octets') }}
        </span>
        <button class="secondary small-button" :disabled="busy" @click="void act(j)">
          {{ $t('Annuler') }}
        </button>
      </template>
      <template v-else>
        <template v-if="j.state === 'ready'">
          <a class="secondary small-button" :href="api + path + '/' + j.id + '/download'" download>
            {{ $t('Télécharger') }} {{ j.name?.split('.').pop()?.toUpperCase() }} · {{ number(j.bytes) }} {{ $t('octets') }}
          </a>
          <details>
            <summary>{{ $t('Empreinte SHA-256 du fichier') }}</summary>
            <code>{{ j.sha256 }}</code>
            <a class="secondary small-button" :href="api + path + '/' + j.id + '/sha256'" download>
              {{ $t('Télécharger l’empreinte') }}
            </a>
          </details>
        </template>
        <span v-else role="status">{{ $message(j.error) }}</span>
      </template>
    </section>
  </section>
</template>

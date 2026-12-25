<script setup lang="ts">
import { shallowRef, onMounted } from 'vue';
import type { BranchImpact } from '../../../../packages/core/storage.ts';
import { useAtlasServices } from '../providers/composables.ts';
import Modal from '../ui/Modal.vue';
import { number } from '../api.ts';
const props = defineProps<{
  base: string;
  selection: string[];
  close: () => void;
  done: () => void;
}>();
const { call } = useAtlasServices(),
  impact = shallowRef<BranchImpact>(),
  error = shallowRef(''),
  busy = shallowRef(false),
  projectStorage = props.base.startsWith('/projects/'),
  mode = shallowRef(projectStorage ? 'purge' : 'exclude');
async function preview() {
  impact.value = undefined;
  busy.value = true;
  try {
    impact.value = await call(props.base + '/storage/branches/preview', 'POST', {
      selection: props.selection,
    });
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
onMounted(preview);
async function apply() {
  if (!impact.value || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await call(props.base + '/storage/branches', 'POST', {
      selection: props.selection,
      mode: mode.value,
      digest: impact.value.digest,
    });
    props.done();
    props.close();
  } catch (e) {
    error.value = (e as Error).message;
    if ((e as { status?: number }).status === 409) await preview();
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal
    title="Retirer une branche"
    :close="
      () => {
        if (!busy) close();
      }
    "
  >
    <p v-if="error" class="error" role="alert">{{ $message(error) }}</p>
    <p v-if="!impact && busy" role="status">{{ $t('Calcul du périmètre…') }}</p>
    <template v-if="impact">
      <p class="storage-lead">
        <strong
          >{{ number(impact.count) }}
          {{ $t(impact.count === 1 ? 'nœud concerné' : 'nœuds concernés') }}</strong
        >
        · {{ number(impact.events) }} {{ $t(impact.events === 1 ? 'relation' : 'relations') }}
      </p>
      <p>
        {{
          $t(
            'Toutes les sorties sont suivies. Une branche entrante est incluse si elle perd son dernier rattachement.',
          )
        }}
      </p>
      <dl class="storage-metrics">
        <dt>{{ $t('Départs protégés') }}</dt>
        <dd>{{ number(impact.protected.length) }}</dd>
        <dt>{{ $t('Notes concernées') }}</dt>
        <dd>{{ number(impact.notes) }}</dd>
        <template v-if="impact.tags">
          <dt>{{ $t('Étiquettes concernées') }}</dt><dd>{{ number(impact.tags) }}</dd>
        </template>
        <dt>{{ $t('Reçus partagés conservés') }}</dt>
        <dd>{{ number(impact.shared) }}</dd>
        <dt>{{ $t('Versions de preuves conservées') }}</dt>
        <dd>{{ number(impact.versions) }}</dd>
      </dl>
      <details>
        <summary>
          {{ $t('Voir les identifiants concernés') }} ({{ impact.sample.length }}/{{
            impact.count
          }})
        </summary>
        <ul class="storage-ids">
          <li v-for="id in impact.sample" :key="id">
            <code>{{ id }}</code>
          </li>
        </ul>
      </details>
      <p v-if="projectStorage">{{ $t('Les données sélectionnées seront retirées de la carte. Les scénarios conservés garderont leur version des preuves.') }}</p>
      <fieldset v-else class="storage-choice">
        <legend>{{ $t('Action sur les données') }}</legend>
        <label
          ><input type="radio" v-model="mode" value="exclude" /> {{ $t('Exclure de l’enquête')
          }}<small>{{
            $t('Les données sont conservées pour pouvoir réintégrer la branche.')
          }}</small></label
        >
        <label
          ><input type="radio" v-model="mode" value="purge" /> {{ $t('Purger les données propres')
          }}<small>{{
            $t(
              'Les notes et les données propres sont supprimées. Les nœuds restent exclus de la collecte.',
            )
          }}</small></label
        >
      </fieldset>
      <footer class="dialog-actions">
        <button class="secondary" :disabled="busy" @click="close">{{ $t('Annuler') }}</button
        ><button
          :class="mode === 'purge' ? 'danger-action' : 'primary'"
          :disabled="busy"
          @click="apply"
        >
          {{ $t(mode === 'purge' ? 'Confirmer la purge' : 'Confirmer l’exclusion') }}
        </button>
      </footer>
    </template>
  </Modal>
</template>

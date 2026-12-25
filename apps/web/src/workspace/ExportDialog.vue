<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useAtlasServices } from '../providers/composables.ts';
import { caseTitle } from './cases.ts';
import ArchiveExports from './ArchiveExports.vue';
import { type Run } from '../../../../packages/core/model.ts';
import { api, date } from '../api.ts';
import Icon from '../ui/Icon.vue';
import Modal from '../ui/Modal.vue';
const {
  run,
  points = [], folders, destination,
  close,
} = defineProps<{ run: Run; points?: Run[]; folders?:import('../../../../packages/core/projects.ts').InvestigationFolder[]; destination?:string; close: () => void }>();
const privateData = shallowRef(false);
const choice = shallowRef<'point' | 'project' | 'custom'>(run.project ? 'project' : 'point'),
  custom = shallowRef([run.id]);
const ids = computed(() =>
  choice.value === 'point' ? [run.id] : choice.value === 'project' ? points.map(point => point.id) : custom.value,
);
const selected = computed(() => (run.project ? ids.value : undefined));
const { useLoad } = useAtlasServices();
const chosenFolders=shallowRef<string[]>(destination?[destination]:[]);
const wholeMap=shallowRef(false);
const selection=computed(()=>folders ? {folders:chosenFolders.value,wholeMap:wholeMap.value} : undefined);
const selectQuery=computed(()=>new URLSearchParams({folders:chosenFolders.value.join(','),wholeMap:wholeMap.value?'1':'0',notes:privateData.value?'1':'0'}).toString());
const counts=useLoad<Record<string,number>>(()=>folders && (wholeMap.value || chosenFolders.value.length) ? '/projects/'+run.project+'/exports/selection?'+selectQuery.value : null,()=>0);
const preview = useLoad<{ id: string; title: string; missing: string[] }[]>(
  () =>
    !folders && selected.value?.length
      ? '/runs/' +
        run.id +
        '/exports/selection?points=' +
        encodeURIComponent(selected.value.join(','))
      : null,
  () => 0,
);
function addMissing() {
  const available = new Set(points.map((p) => p.id));
  custom.value = Array.from(
    new Set([
      ...ids.value,
      ...(preview.data ?? []).flatMap((s) => s.missing.filter((id) => available.has(id))),
    ]),
  );
  choice.value = 'custom';
}

</script>

<template>
  <Modal :title="$t(run.project ? 'Exporter le projet' : 'Exporter le dossier')" :close="close">
    <p class="muted">{{ caseTitle(run) }} · {{ date(run.created) }}</p>
    <fieldset v-if="folders" class="export-layers">
      <legend>{{ $t('Périmètre de l’export') }}</legend>
      <label v-for="f in folders" :key="f.id"><input v-model="chosenFolders" type="checkbox" :value="f.id" /> {{ f.name }}</label>
      <label><input v-model="wholeMap" type="checkbox" /> {{ $t('Carte entière') }}</label>
      <label><input v-model="privateData" type="checkbox" /> {{ $t('Inclure mes notes privées, repères et étiquettes') }}</label>
      <p v-if="counts.data">{{ counts.data.folders }} {{ $t('dossiers') }} · {{ counts.data.nodes }} {{ $t('nœuds') }} · {{ counts.data.events }} {{ $t('relations') }} · {{ counts.data.receipts }} {{ $t('reçus') }} · {{ counts.data.scenarios }} {{ $t('scénarios') }}</p>
      <p v-if="counts.error" role="alert">{{ $message(counts.error) }}</p>
    </fieldset>
    <fieldset v-else-if="run.project" class="export-layers">
      <legend>{{ $t('Points à exporter') }}</legend>
      <label><input v-model="choice" type="radio" value="point" />{{ caseTitle(run) }}</label>
      <label><input v-model="choice" type="radio" value="project" />{{ $t('Projet entier') }} ({{ points.length }})</label>
      <label><input v-model="choice" type="radio" value="custom" />{{ $t('Choisir les nœuds principaux') }}</label>
      <div v-if="choice==='custom'"><label v-for="point in points" :key="point.id"><input v-model="custom" type="checkbox" :value="point.id" />{{ point.name }}</label></div>
      <p v-if="preview.data?.length">{{ $t('Scénarios exclus de cette sélection') }} · {{ preview.data.map(s=>s.title).join(', ') }}
        <button type="button" class="secondary small-button" @click="addMissing">{{ $t('Ajouter les points requis') }}</button></p>
      <label><input v-model="privateData" type="checkbox" />{{ $t('Inclure mes notes privées, repères et étiquettes') }}</label>
      <p v-if="preview.error" role="alert">{{ $message(preview.error) }}</p>
    </fieldset>
    <ArchiveExports :id="run.id" :project="run.project" :points="folders ? undefined : selected" :selection="selection" :private-data="privateData" />
    <a
      v-for="[format, title, desc] in [
        ['json', 'Graphe et preuves', run.project ? 'Nœuds, preuves et réglages des points sélectionnés.' : 'Dossier complet avec réglages, notes privées, repères et étiquettes.'],
        ['csv', 'Table des événements', 'Une ligne par relation avec les unités entières.'],
      ]"
      :key="format"
      class="export-option"
      :href="folders ? (wholeMap || chosenFolders.length ? api+'/projects/'+run.project+'/exports/table/'+format+'?'+selectQuery : undefined) : ids.length ? api + '/runs/' + run.id + '/export/' + format + (selected ? '?points='+encodeURIComponent(selected.join(','))+'&notes='+Number(privateData) : '') : undefined" :aria-disabled="folders ? !wholeMap && !chosenFolders.length : !ids.length"
      download
    >
      <span class="icon-tile">
        <Icon :name="format === 'json' ? 'network' : 'table'" />
      </span>
      <span>
        <strong>{{ $t(title) }}</strong>
        <small>{{ $t(desc) }}</small>
      </span>
      <b>{{ format.toUpperCase() }}</b>
      <Icon name="download" :size="16" />
    </a>
  </Modal>
</template>
